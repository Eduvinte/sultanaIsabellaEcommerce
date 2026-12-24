import { shopName } from '../shared/brand.js';
import { db } from './db.js';
import { settleSumup } from './commerce.js';
import { reject } from './validation.js';
import { hostedUrl, sumupRequest, SumUpError, uuid } from './sumup-client.js';
import { liveMerchant as merchant, sumupLive } from './sumup-config.js';

const { SUMUP_LIVE_API_KEY: key, PUBLIC_ORIGIN: origin } = process.env;
const path = '/v0.1/checkouts';
const read = db.prepare(`SELECT p.*, o.reference, o.currency, o.subtotal - o.discount + o.shipping_fee AS total
  FROM sumup_payments p JOIN orders o ON p.order_id=o.id WHERE p.order_id=?`);
const running = new Map();

function available() {
  if (!sumupLive) reject('Los pagos con SumUp están desactivados.', 403);
}

function check(valid) {
  if (!valid) throw new SumUpError('No se pudo verificar el pago con SumUp.');
}

function summary(row) {
  const { state, reference, currency, total, receipt } = row;
  return { state, reference, currency, total, receipt,
    checkoutUrl: state === 'Pendiente' && Date.parse(row.deadline) > Date.now() ? row.checkout_url : null };
}

function validate(row, data) {
  check(data && data.merchant_code === merchant && row.merchant === merchant &&
    data.checkout_reference === row.reference && data.currency === 'CLP' && row.currency === 'CLP' &&
    data.amount === row.total / 100 && uuid.test(data.id) && (!row.checkout_id || data.id === row.checkout_id) &&
    ['PAID','PENDING','FAILED','EXPIRED'].includes(data.status));
}

function remember(row, data) {
  const url = data.hosted_checkout_url ? hostedUrl(data) : null;
  db.prepare('UPDATE sumup_payments SET checkout_id=?, checkout_url=? WHERE order_id=? AND checkout_id IS NULL')
    .run(data.id, url, row.order_id);
}

async function create(row) {
  let sent = false;
  try {
    const account = await sumupRequest(key, '/v1/merchants/' + merchant);
    // El perfil real puede omitir sandbox. El código de comercio debe coincidir siempre.
    check(account.merchant_code === merchant && account.default_currency === 'CLP' && account.country === 'CL' &&
      (account.sandbox === false || account.sandbox === undefined));
    sent = true;
    const data = await sumupRequest(key, path, {
      merchant_code: merchant, checkout_reference: row.reference, valid_until: row.deadline,
      amount: row.total / 100, currency: 'CLP', description: shopName + ' ' + row.reference,
      hosted_checkout: { enabled: true }, return_url: origin + '/api/sumup/live/webhook',
      redirect_url: origin + '/#pago=' + row.receipt
    });
    validate(row, data);
    check(data.status === 'PENDING' && data.hosted_checkout_url);
    remember(row, data);
  } catch (error) {
    if (!sent || [400,401,403,404,422].includes(error.http)) settleSumup(row.order_id, 'No iniciado');
    // Si se perdió la respuesta, conservar la reserva y recuperar por referencia, sin otro POST.
    else console.warn('Solicitud de SumUp por conciliar', row.order_id);
  }
}

async function verify(row) {
  db.prepare('UPDATE sumup_payments SET checked_at=? WHERE order_id=?').run(Date.now(), row.order_id);
  let data;
  if (row.checkout_id) data = await sumupRequest(key, path + '/' + row.checkout_id);
  else {
    const matches = await sumupRequest(key, path + '?checkout_reference=' + encodeURIComponent(row.reference));
    check(Array.isArray(matches) && matches.length === 1);
    data = matches[0];
  }
  validate(row, data);
  if (!row.checkout_id) remember(row, data);
  const success = data.transactions?.find(tx => tx.status === 'SUCCESSFUL');
  if (data.status === 'PAID') {
    const code = success?.transaction_code || data.transaction_code;
    check(typeof code === 'string' && code && (!data.transaction_code || code === data.transaction_code));
    const tx = await sumupRequest(key, '/v2.1/merchants/' + merchant + '/transactions?transaction_code=' + encodeURIComponent(code));
    check(uuid.test(tx.id) && (!success?.id || success.id === tx.id) && tx.transaction_code === code &&
      tx.merchant_code === merchant && tx.currency === 'CLP' && tx.amount === row.total / 100 &&
      tx.status === 'SUCCESSFUL' && !tx.refunded_amount &&
      !['REFUNDED','CHARGEBACK','CANCELLED','NON_COLLECTION'].includes(tx.simple_status) &&
      !tx.events?.some(e => ['REFUND','CHARGE_BACK'].includes(e.type) && e.status !== 'FAILED'));
    settleSumup(row.order_id, 'Pagado', code);
  } else if (data.status === 'EXPIRED') {
    check(!success && !data.transactions?.some(tx => ['PENDING','REFUNDED'].includes(tx.status)));
    settleSumup(row.order_id, 'Vencido');
  }
  // FAILED puede corresponder al último intento. El mismo enlace todavía puede admitir un pago.
}

async function run(id, action) {
  available();
  const row = read.get(id);
  if (!row || row.merchant !== merchant) reject('Pago no encontrado.', 404);
  if (row.state === 'Pendiente') {
    if (!running.has(id)) running.set(id, action(row).finally(() => running.delete(id)));
    await running.get(id);
  }
  return summary(read.get(id));
}

export async function prepareLive(id, start) {
  if (start) return run(id, create);
  available();
  await running.get(id);
  return summary(read.get(id));
}

export const refreshLive = id => run(id, verify);

export async function liveReceipt(receipt) {
  available();
  if (typeof receipt !== 'string' || !/^sumup-[a-f0-9]{48}$/.test(receipt)) reject('Comprobante inválido.');
  const row = db.prepare('SELECT order_id, checked_at FROM sumup_payments WHERE receipt=? AND merchant=?').get(receipt, merchant);
  if (!row) reject('Pago no encontrado.', 404);
  if (row.checked_at > Date.now() - 5000) return summary(read.get(row.order_id));
  return refreshLive(row.order_id);
}

export async function liveWebhook(event) {
  available();
  if (event?.event_type !== 'CHECKOUT_STATUS_CHANGED' || typeof event.id !== 'string' || !uuid.test(event.id)) reject('Aviso inválido.');
  const row = db.prepare('SELECT order_id FROM sumup_payments WHERE checkout_id=? AND merchant=?').get(event.id, merchant);
  if (!row) reject('Pago no encontrado.', 404);
  await refreshLive(row.order_id);
}

export async function reconcileLive() {
  if (!sumupLive) return;
  const due = db.prepare(`SELECT order_id FROM sumup_payments WHERE state='Pendiente' AND merchant=?
    AND checked_at < ? ORDER BY checked_at LIMIT 20`).all(merchant, Date.now() - 60000);
  for (const { order_id: id } of due) {
    try { await refreshLive(id); }
    catch { console.warn('Pago de SumUp por verificar', id); }
  }
}
