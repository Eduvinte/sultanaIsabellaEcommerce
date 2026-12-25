import { db, transaction } from './db.js';
import { queueMail } from './mail.js';
import { reject, integer, text } from './validation.js';
import { initialRates, deliveryPrice } from '../shared/shipping.js';
import { regions, communes } from '../shared/chile.js';

const key = 'shipping_clp';
const clp = process.env.CURRENCY === 'CLP';

export function shippingSettings() {
  if (!clp) return null;
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? JSON.parse(row.value) : initialRates();
}

function rates(input, all, required) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (required && Object.keys(input).length !== Object.keys(all).length)) reject('Revisa el listado de tarifas.');
  const clean = {};
  for (const [id, value] of Object.entries(input)) {
    if (!Object.hasOwn(all, id)) reject('El destino no existe.');
    clean[id] = value === null && !required ? null : integer(value, 'Tarifa en pesos', 0, 1000000);
  }
  return clean;
}

export function saveShippingSettings(input) {
  if (!clp) reject('La configuración de despachos requiere CLP.', 409);
  return transaction(() => {
    const current = shippingSettings();
    if (input.version !== current.version) reject('Las tarifas cambiaron en otra sesión. Recarga para revisar los valores.', 409);
    if (typeof input.pickup !== 'boolean' || typeof input.collect !== 'boolean') reject('Revisa los métodos de entrega.');
    const settings = {
      version: current.version + 1,
      rates: rates(input.rates, regions, true),
      exceptions: rates(input.exceptions, communes, false),
      pickup: input.pickup, collect: input.collect,
      freeFrom: input.freeFrom === null ? null : integer(input.freeFrom, 'Mínimo de envío gratis', 1, 100000000)
    };
    db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)').run(key, JSON.stringify(settings));
    return settings;
  });
}

export function priceDelivery(input, goods, checkout) {
  if (!clp || (!input && !checkout)) return null;
  const choice = deliveryPrice(shippingSettings(), input?.method, input?.commune, goods);
  if (!choice) reject('Elige una modalidad y un destino disponibles.', 409);
  if (!checkout || choice.method === 'pickup') return choice;
  const address = text(input.address, 'Calle y número', 240);
  const recipient = text(input.recipient, 'Nombre de quien recibe', 120);
  const phone = text(input.phone, 'Teléfono de contacto', 32);
  if (!/^[+0-9 ()-]+$/.test(phone) || !/^[0-9]{8,15}$/.test(phone.replace(/\D/g, ''))) reject('Revisa el teléfono de contacto.');
  return { ...choice, address, recipient, phone };
}

export function unpackDelivery(row) {
  const delivery = row.delivery ? { ...JSON.parse(row.delivery), fee: row.shipping_fee } : null;
  return { delivery, dispatch: row.dispatch ? JSON.parse(row.dispatch) : null };
}

export function sameDelivery(row, input) {
  const { delivery } = unpackDelivery(row);
  if (!delivery) return !input;
  if (delivery.method !== input?.method) return false;
  return delivery.method === 'pickup' || ['commune','address','recipient','phone'].every(k =>
    typeof input[k] === 'string' && delivery[k] === input[k].trim());
}

export function dispatchInfo(input) {
  const carrier = text(input.carrier, 'Transportista', 80);
  const tracking = text(input.tracking, 'Número de seguimiento', 100, false);
  const cost = input.cost == null ? null : integer(input.cost, 'Costo en sucursal', 0, 1000000);
  return { carrier, tracking, cost, updated: new Date().toISOString() };
}

export function saveOrderDispatch(id, input) {
  const order = db.prepare(`SELECT o.*, s.refunded FROM orders o LEFT JOIN sumup_payments s ON o.id=s.order_id
    WHERE o.id=?`).get(id);
  if (!order || !['Confirmado','Entregado'].includes(order.status) || !order.delivery ||
      (order.refunded > 0 && order.refunded >= order.subtotal - order.discount + order.shipping_fee) ||
      unpackDelivery(order).delivery.method === 'pickup') reject('Este pedido no admite despacho.', 409);
  const dispatch = dispatchInfo(input);
  transaction(() => {
    db.prepare('UPDATE orders SET dispatch=? WHERE id=?').run(JSON.stringify(dispatch), id);
    if (dispatch.tracking) queueMail(id, 'dispatched');
  });
  return dispatch;
}
