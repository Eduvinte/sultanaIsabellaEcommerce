import { db, transaction } from './db.js';
import { prepareLive } from './sumup-live.js';
import { order, reject, reservePayment, settlePayment } from './commerce.js';
import { configured, createPayment, enabled, environment, FlowError, paymentStatus } from './flow.js';

const read = db.prepare(
  'SELECT f.*, o.reference, o.email, o.currency, o.subtotal - o.discount + o.shipping_fee AS total ' +
  'FROM flow_payments f JOIN orders o ON o.id = f.order_id WHERE f.order_id = ?'
);
const inProgress = new Map();

function summary({ reference, total, currency, state }) {
  return { reference, total, currency, state };
}

function checkout(payment) {
  const canPay = payment.state === 'Pendiente' && enabled && environment === payment.environment;
  return { ...summary(payment), receipt: payment.receipt, checkoutUrl: canPay ? payment.checkout_url : null };
}

async function start(id, fromAdmin) {
  let result;
  try {
    result = await createPayment(read.get(id));
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    if ([400, 401, 403, 422].includes(error.http) && error.code) {
      // Flow denegó la creación. Un pedido manual preexistente conserva su reserva.
      if (fromAdmin) {
        db.prepare('DELETE FROM flow_payments WHERE order_id = ? AND flow_order IS NULL').run(id);
        reject('Flow no aceptó la solicitud. Revisa la configuración antes de reintentar.', 409);
      }
      settlePayment(id, 'No iniciado', null);
    }
    // Un corte de red no prueba que la orden no exista. Consultar por referencia.
    return;
  }
  db.prepare('UPDATE flow_payments SET token = ?, checkout_url = ?, flow_order = ? WHERE order_id = ?')
    .run(result.token, result.checkoutUrl, result.flowOrder, id);
}

async function prepare(id, create, fromAdmin = false) {
  if (create) inProgress.set(id, start(id, fromAdmin).finally(() => inProgress.delete(id)));
  await inProgress.get(id);
  return checkout(read.get(id));
}

export async function placeOrder(body) {
  const { id, startFlow, startSumup, ...result } = order(body);
  if (startSumup !== undefined) return prepareLive(id, startSumup);
  if (!read.get(id)) return result;
  return prepare(id, startFlow);
}

export async function adminLink(id) {
  const create = transaction(() => {
    if (read.get(id)) return false;
    reservePayment(id);
    return true;
  });
  return prepare(id, create, true);
}

const states = new Map([[1, 'Pendiente'], [2, 'Pagado'], [3, 'Rechazado'], [4, 'Anulado']]);

async function verify(payment) {
  if (payment.state !== 'Pendiente') return payment;
  if (!configured || environment !== payment.environment) throw new FlowError();
  const status = await paymentStatus(payment);
  const flowOrder = String(status.flowOrder);
  const state = states.get(Number(status.status));
  if (!state || !/^[1-9]\d*$/.test(flowOrder)
    || (payment.flow_order && payment.flow_order !== flowOrder)
    || status.commerceOrder !== payment.reference || status.currency !== payment.currency
    || Number(status.amount) !== payment.total / 100) throw new FlowError();
  settlePayment(payment.order_id, state, flowOrder);
  return read.get(payment.order_id);
}

export async function callback(token, returning) {
  if (typeof token !== 'string' || !token || token.length > 512) reject('Token de pago inválido.');
  const row = db.prepare('SELECT order_id FROM flow_payments WHERE token = ?').get(token);
  if (!row) reject('Pago no encontrado.', 404);
  const payment = read.get(row.order_id);
  try {
    await verify(payment);
  } catch (error) {
    // En el retorno del navegador se puede mostrar el estado pendiente y reintentar.
    if (!returning || !(error instanceof FlowError)) throw error;
  }
  return payment.receipt;
}

export function receipt(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key)) reject('Comprobante inválido.');
  const row = db.prepare('SELECT order_id FROM flow_payments WHERE receipt = ?').get(key);
  if (!row) reject('Pago no encontrado.', 404);
  return summary(read.get(row.order_id));
}

export async function refreshPayment(id) {
  const payment = read.get(id);
  if (!payment) reject('Pago no encontrado.', 404);
  return summary(await verify(payment));
}

// Recupera notificaciones perdidas y verifica vencimientos sin liberar stock por tiempo local.
export async function reconcile() {
  if (!configured) return;
  const now = Date.now();
  const due = db.prepare(
    "SELECT order_id FROM flow_payments WHERE state = 'Pendiente' AND environment = ? " +
    'AND checked_at < ? ORDER BY checked_at LIMIT 20'
  ).all(environment, now - 60_000);
  for (const { order_id: id } of due) {
    db.prepare('UPDATE flow_payments SET checked_at = ? WHERE order_id = ?').run(now, id);
    try {
      await refreshPayment(id);
    } catch {
      console.warn('No se pudo conciliar el pago del pedido local', id);
    }
  }
}
