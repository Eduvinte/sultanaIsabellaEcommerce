import { shopName } from '../shared/brand.js';
import { db, transaction } from './db.js';
import { settleSumup } from './commerce.js';
import { integer, reject, text } from './validation.js';
import { omitDecline, queueMail } from './mail.js';
import { declinedCheckout, hostedUrl, refundSummary, sumupRequest, SumUpError, unpaidCheckout, uuid } from './sumup-client.js';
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
  return { state, reference, currency, total, receipt, refunded: row.refunded, declined: !!row.declined,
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

async function transactionFor(row, code, txId) {
  const tx = await sumupRequest(key, '/v2.1/merchants/' + merchant + '/transactions?transaction_code=' + encodeURIComponent(code));
  check(uuid.test(tx.id) && (!txId || txId === tx.id) && tx.transaction_code === code &&
    tx.merchant_code === merchant && tx.currency === 'CLP' && row.currency === 'CLP' && tx.amount === row.total / 100);
  return { ...refundSummary(tx, row.total, row.refunded), id: tx.id };
}

async function verifyRefund(row) {
  const { order_id: id, transaction_code: code } = row;
  check(code);
  const payment = await transactionFor(row, code, row.tx_id);
  check(['PAID','PARTIAL','REFUNDED','REFUND_PENDING'].includes(payment.state));
  transaction(() => {
    const current = read.get(id);
    check(current.state === 'Pagado' && current.transaction_code === code && current.refunded <= payment.refunded);
    db.prepare('UPDATE sumup_payments SET tx_id=?, refunded=? WHERE order_id=?').run(payment.id, payment.refunded, id);
    const amount = payment.refunded - current.refunded;
    if (!amount) return;
    db.prepare(`UPDATE order_returns SET resolution='Reembolsada',closed=?
      WHERE order_id=? AND closed IS NULL AND baseline+amount=?`).run(Date.now(), id, payment.refunded);
    queueMail(id, 'refund', amount);
  });
}

async function verify(row) {
  db.prepare('UPDATE sumup_payments SET checked_at=? WHERE order_id=?').run(Date.now(), row.order_id);
  if (row.state === 'Pagado') return verifyRefund(row);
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
    const payment = await transactionFor(row, code, success?.id);
    check(payment.state === 'PAID');
    settleSumup(row.order_id, 'Pagado', code, payment.id);
  } else if (data.status === 'EXPIRED') {
    check(unpaidCheckout(data));
    settleSumup(row.order_id, 'Vencido');
  } else {
    // Un rechazo no libera la reserva. Puede quedar tiempo para pagar con el mismo enlace.
    const declined = declinedCheckout(data) && unpaidCheckout(data);
    transaction(() => {
      db.prepare("UPDATE sumup_payments SET declined=? WHERE order_id=? AND state='Pendiente'")
        .run(Number(declined), row.order_id);
      if (declined) queueMail(row.order_id, 'declined');
      else omitDecline(row.order_id);
    });
  }
  return data;
}

async function run(id, action, includePaid = false) {
  available();
  const row = read.get(id);
  if (!row || row.merchant !== merchant) reject('Pago no encontrado.', 404);
  if (row.state === 'Pendiente' || (includePaid && row.state === 'Pagado')) {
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

export const refreshLive = id => run(id, verify, true);

export async function cancelLive(id, reference) {
  available();
  const row = read.get(id);
  if (!row || row.merchant !== merchant || row.reference !== reference || row.state !== 'Pendiente' ||
      !row.checkout_id || running.has(id)) reject('Verifica el pedido antes de cancelarlo.', 409);
  const cancel = async () => {
    const current = await verify(row);
    if (current.status === 'EXPIRED' || current.status === 'PAID') return;
    if (!unpaidCheckout(current)) reject('Hay un intento de pago en curso.', 409);
    const result = await sumupRequest(key, path + '/' + row.checkout_id, null, 'DELETE');
    validate(row, result);
    if (result.status === 'PAID') return verify(row);
    check(unpaidCheckout(result));
    settleSumup(id, 'Cancelado');
  };
  await run(id, cancel);
  return summary(read.get(id));
}

// La tienda registra la solicitud. Solo SumUp puede confirmar el dinero devuelto.
export function recordLiveReturn(id, body) {
  available();
  return transaction(() => {
    const row = read.get(id);
    if (!row || row.merchant !== merchant || row.state !== 'Pagado' || !row.transaction_code || row.currency !== 'CLP') {
      reject('Se necesita un pago verificado en SumUp.', 409);
    }
    if (typeof body.id !== 'string' || !uuid.test(body.id)) reject('Solicitud inválida.');
    if (body.action === 'close') {
      const closed = db.prepare(`UPDATE order_returns SET closed=?,resolution='Cerrada por la tienda'
        WHERE order_id=? AND id=? AND closed IS NULL`).run(Date.now(), id, body.id);
      if (!closed.changes) reject('No hay una solicitud abierta con ese identificador.', 409);
      return;
    }
    if (body.action !== 'request') reject('Acción desconocida.');
    const amount = integer(body.amount, 'Monto solicitado', 100, row.total - row.refunded);
    if (amount % 100 !== 0 || body.baseline !== row.refunded) reject('Verifica el saldo y el monto en pesos enteros.', 409);
    const reason = text(body.reason, 'Motivo de la devolución', 300);
    const saved = db.prepare(`INSERT INTO order_returns(id,order_id,amount,baseline,reason,created)
      VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(body.id, id, amount, row.refunded, reason, Date.now());
    if (!saved.changes) reject('Ya existe una solicitud en curso o registrada.', 409);
    queueMail(id, 'returned', amount, body.id);
  });
}

export async function liveReceipt(receipt) {
  available();
  if (typeof receipt !== 'string' || !/^sumup-[a-f0-9]{48}$/.test(receipt)) reject('Comprobante inválido.');
  const row = db.prepare('SELECT order_id, checked_at FROM sumup_payments WHERE receipt=? AND merchant=?').get(receipt, merchant);
  if (!row) reject('Pago no encontrado.', 404);
  if (row.checked_at > Date.now() - 5000) return summary(read.get(row.order_id));
  return run(row.order_id, verify);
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
  const paid = db.prepare(`SELECT s.order_id FROM sumup_payments s JOIN orders o ON s.order_id=o.id
    LEFT JOIN order_returns r ON s.order_id=r.order_id AND r.closed IS NULL
    WHERE s.state='Pagado' AND s.merchant=? AND s.refunded < o.subtotal-o.discount+o.shipping_fee
    AND ((r.id IS NOT NULL AND s.checked_at < ?) OR (o.created >= ? AND s.checked_at < ?))
    ORDER BY s.checked_at LIMIT 10`).all(merchant, Date.now() - 300000,
      new Date(Date.now() - 90 * 86400000).toISOString(), Date.now() - 6 * 3600000);
  for (const { order_id: id } of paid) {
    try { await refreshLive(id); }
    catch { console.warn('Reembolso de SumUp por verificar', id); }
  }
}
