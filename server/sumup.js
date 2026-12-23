import { randomBytes } from 'node:crypto';
import { db, transaction } from './db.js';
import { quote, reject } from './commerce.js';
import { sameDelivery, unpackDelivery } from './shipping.js';

import {
  admin, canReserve, changePayment, decideReturn, details, log, markSending, now, read,
  recordSubmission, requestReturn, ship, editDispatch, total, uuid
} from './sandbox-ledger.js';
export { sandboxOrders } from './sandbox-ledger.js';

const { SUMUP_API_KEY: key, SUMUP_MERCHANT_CODE: merchant, PUBLIC_ORIGIN: origin } = process.env;
const validOrigin = URL.canParse(origin) && new URL(origin).origin === origin && origin.startsWith('https://');
export const sandboxEnabled = Boolean(
  key && merchant && /^[A-Z0-9]{5,16}$/.test(merchant) && validOrigin &&
  process.env.SUMUP_ENV === 'sandbox' && process.env.SUMUP_SANDBOX_ENABLED === '1' &&
  process.env.CURRENCY === 'CLP' && process.env.STORE_PREVIEW === '1' && process.env.FLOW_ENABLED === '0'
);

const states = ['PENDING', 'PAID', 'FAILED', 'EXPIRED'];
export class SumUpError extends Error {}

function available() {
  if (!sandboxEnabled) reject('Las pruebas de SumUp están desactivadas.', 403);
}

async function sumup(path, body, method = body ? 'POST' : 'GET') {
  available();
  let response;
  try {
    response = await fetch('https://api.sumup.com' + path, {
      method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      if (method === 'POST' && path.endsWith('/refunds')) return;
      return await response.json();
    }
  } catch {
    // Los errores de red y las respuestas del proveedor no se exponen al navegador.
  }
  const status = response?.status;
  const message = status && status >= 400 ? 'SumUp rechazó la consulta (' + status + ').' : 'SumUp no respondió a tiempo.';
  throw Object.assign(new SumUpError(message), { http: status });
}

// SumUp comparte la URL de su API entre pruebas y producción.
// Se verifica el tipo real del comercio en cada alta antes de cualquier POST.
async function verifyMerchant() {
  const account = await sumup('/v1/merchants/' + merchant);
  if (account.sandbox !== true || account.merchant_code !== merchant || account.default_currency !== 'CLP') {
    reject('Operación bloqueada. SumUp debe confirmar el comercio de prueba en CLP.', 403);
  }
}

function verifyCheckout(row, result) {
  if (row.merchant !== merchant || result.merchant_code !== merchant ||
      result.checkout_reference !== row.reference || result.currency !== 'CLP' ||
      Number(result.amount) !== total(row) / 100 ||
      !uuid.test(result.id) || (row.checkout_id && row.checkout_id !== result.id) ||
      !states.includes(result.status)) {
    throw new SumUpError('El pago informado por SumUp no coincide con el pedido de prueba.');
  }
}

// Una operación a la vez por referencia. SQLite conserva la marca de envío aun tras reiniciar.
const operations = new Map();
function locked(ref, work) {
  const previous = operations.get(ref) || Promise.resolve();
  const next = previous.catch(() => {}).then(work).finally(() => {
    if (operations.get(ref) === next) operations.delete(ref);
  });
  operations.set(ref, next);
  return next;
}
const checkoutPath = '/v0.1/checkouts';
const closed = ['CANCELLED', 'ERROR', 'EXPIRED'];
const refusal = error => [400,401,403,404,422].includes(error.http);

function problem(ref, error, actor) {
  const message = error instanceof SumUpError || error.status === 403 ? error.message : 'No se pudo conciliar el pago.';
  if (read(ref).last_error !== message || actor !== 'Automático') log(ref, 'Error', message, actor);
  db.prepare('UPDATE sumup_operations SET next_check=?,last_error=? WHERE reference=?')
    .run(Date.now() + 120000, message, ref);
}

function hostedUrl(data) {
  const url = URL.canParse(data.hosted_checkout_url) && new URL(data.hosted_checkout_url);
  if (!url || url.origin !== 'https://checkout.sumup.com' || url.username || url.password || !url.pathname.startsWith('/pay/')) {
    throw new SumUpError('SumUp no devolvió un enlace de pago de prueba válido.');
  }
  return url.href;
}

function reserve(body, parent) {
  const scenario = body.testDecline === true;
  const priced = scenario ? {
    subtotal: 1100, discount: 0, total: 1100, code: null,
    lines: [{ id: 0, name: 'Prueba de autenticación', sku: 'TEST', quantity: 1, price: 1100 }]
  } : quote(body, true);
  if (priced.total <= 0 || !Number.isSafeInteger(priced.total / 100) || priced.total !== body.expectedTotal) {
    reject('Revisa el total de la bolsa antes de iniciar la prueba.', 409);
  }
  const ref = 'SI-TEST-' + randomBytes(8).toString('hex').toUpperCase();
  const deadline = new Date(Date.now() + 30 * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  transaction(() => {
    if (!scenario && !canReserve(priced.lines, priced.code)) reject('No hay suficientes unidades o usos del cupón disponibles en Sandbox.', 409);
    db.prepare(`INSERT INTO sumup_sandbox_orders (reference,request_id,merchant,lines,subtotal,discount,coupon,created)
      VALUES (?,?,?,?,?,?,?,?)`).run(ref, body.token, merchant, JSON.stringify(priced.lines),
      priced.subtotal, priced.discount, priced.code, now());
    if (priced.delivery) db.prepare('UPDATE sumup_sandbox_orders SET delivery=?, shipping_fee=? WHERE reference=?')
      .run(JSON.stringify(priced.delivery), priced.delivery.fee, ref);
    db.prepare('INSERT INTO sumup_operations(reference,parent,inventory,deadline,next_check) VALUES (?,?,?,?,?)')
      .run(ref, parent, scenario ? 'NONE' : 'RESERVED', deadline, Date.now() + 60000);
    log(ref, 'Pedido', (parent ? 'Reintento de ' + parent : 'Prueba iniciada') +
      (scenario ? ' · Escenario de rechazo' : ' · Reserva en Sandbox'), admin);
  });
  return read(ref);
}

export async function createSandboxOrder(body, parent = null) {
  available();
  if (typeof body.token !== 'string' || !uuid.test(body.token)) reject('Identificador de prueba inválido.');
  const existing = db.prepare('SELECT reference FROM sumup_sandbox_orders WHERE request_id=?').get(body.token);
  if (existing) {
    const old = read(existing.reference);
    const prior = details(old);
    if (old.state === 'CREATING' || old.state === 'UNKNOWN') reject('La prueba sigue en curso. Revísala en Pagos.', 409);
    if (prior.total !== body.expectedTotal || prior.code !== (body.code || null) || !sameDelivery(old, body.delivery) ||
      (body.testDecline === true ? old.inventory !== 'NONE' :
        !Array.isArray(body.items) || body.items.length !== prior.lines.length ||
        prior.lines.some(({ id, quantity }, i) => id !== body.items[i]?.id || quantity !== body.items[i]?.quantity))) {
      reject('La bolsa cambió. Inicia otra prueba.', 409);
    }
    return details(old, true);
  }
  const row = reserve(body, parent);
  const ref = row.reference;
  let sent = false;
  try {
    await verifyMerchant();
    sent = true;
    const data = await sumup(checkoutPath, {
      merchant_code: merchant, checkout_reference: ref, valid_until: row.deadline,
      amount: total(row) / 100, currency: 'CLP', description: 'PRUEBA Sultana Isabella ' + ref,
      hosted_checkout: { enabled: true }, return_url: origin + '/api/sumup/webhook',
      redirect_url: origin + '/admin?sumup=' + ref
    });
    verifyCheckout(row, data);
    if (data.status !== 'PENDING') throw new SumUpError('La prueba requiere conciliación.');
    const link = hostedUrl(data);
    transaction(() => {
      db.prepare("UPDATE sumup_sandbox_orders SET checkout_id=?, checkout_url=?, state='PENDING' WHERE reference=?")
        .run(data.id, link, ref);
      log(ref, 'Pago', 'SumUp recibió la solicitud de pago.', 'SumUp');
    });
    return details(read(ref), true);
  } catch (error) {
    transaction(() => {
      const uncertain = sent && !refusal(error);
      changePayment(ref, uncertain ? 'UNKNOWN' : 'ERROR', admin);
      problem(ref, error, admin);
    });
    throw error;
  }
}

// SumUp usa pesos enteros para CLP. Los movimientos se contrastan con el cobro original.
function interpret(row, tx, code) {
  if (!uuid.test(tx.id) || tx.merchant_code !== merchant || tx.transaction_code !== code ||
      tx.currency !== 'CLP' || tx.amount !== total(row) / 100 || (row.tx_id && tx.id !== row.tx_id)) {
    throw new SumUpError('La transacción de SumUp no coincide con el pago.');
  }
  const events = tx.events || [];
  const refunds = events.filter(e => e.type === 'REFUND');
  const completed = refunds.filter(e => ['REFUNDED','SUCCESSFUL','RECONCILED'].includes(e.status));
  const sum = completed.reduce((a, e) => a + e.amount, 0) * 100;
  const amount = sum || (Number.isSafeInteger(tx.refunded_amount) ? tx.refunded_amount * 100 : 0);
  if (completed.some(e => !Number.isSafeInteger(e.amount) || e.amount <= 0 || (e.transaction_id && e.transaction_id !== tx.id)) ||
      !Number.isSafeInteger(amount) || amount > total(row) || amount < row.refunded) {
    throw new SumUpError('Los movimientos de reembolso requieren revisión.');
  }
  const link = tx.links?.find(l => l.rel === 'refund');
  const min = link && Number.isSafeInteger(link.min_amount) ? Math.max(1, link.min_amount) * 100 : 100;
  const max = link && Number.isSafeInteger(link.max_amount) ? Math.min(total(row) - amount, link.max_amount * 100) : 0;
  const charge = tx.simple_status === 'CHARGEBACK' || events.some(e => e.type === 'CHARGE_BACK' && e.status !== 'FAILED') ||
    tx.transaction_events?.some(e => e.event_type === 'CHARGE_BACK' && e.status !== 'FAILED');
  const pending = refunds.some(e => e.status === 'PENDING');
  let state = 'PAID';
  if (charge) state = 'DISPUTED';
  else if (tx.status === 'CANCELLED' || tx.simple_status === 'CANCELLED') state = 'REVERSED';
  else if (pending) state = 'REFUND_PENDING';
  else if (amount === total(row)) state = 'REFUNDED';
  else if (amount) state = 'PARTIAL';
  else if (tx.status !== 'SUCCESSFUL' || ['REFUND_FAILED','REFUNDED','FAILED','NON_COLLECTION'].includes(tx.simple_status)) state = 'REVIEW';
  return { id: tx.id, code, state, refunded: amount, min, max };
}

async function fetchTransaction(row, code) {
  const tx = await sumup('/v2.1/merchants/' + merchant + '/transactions?transaction_code=' + encodeURIComponent(code));
  return interpret(row, tx, code);
}

function attemptsOf(result) {
  return (result.transactions || []).map(tx => ({
    code: tx.transaction_code || null, status: tx.status, date: tx.timestamp || null,
    reason: tx.status === 'FAILED' ? String(tx.return_code || tx.response_code || 'Rechazo del proveedor').slice(0,80) : null
  }));
}

async function check(ref, actor) {
  const row = read(ref);
  if (closed.includes(row.state)) return details(row, true);
  try {
    // Una transacción confirmada puede cambiar mucho después de caducar la página de pago.
    if (row.tx_id && row.transaction_code) {
      const payment = await fetchTransaction(row, row.transaction_code);
      transaction(() => {
        changePayment(ref, payment.state, actor, payment);
        if (actor !== 'Automático' || row.last_error) log(ref, 'Verificación', 'Transacción verificada con SumUp.', actor);
      });
      return details(read(ref), true);
    }
    let data;
    if (row.checkout_id) data = await sumup(checkoutPath + '/' + row.checkout_id);
    else {
      const matches = await sumup(checkoutPath + '?checkout_reference=' + ref);
      if (matches.length !== 1) throw new SumUpError('No se identificó una única solicitud. Pendiente de conciliación.');
      data = matches[0];
    }
    verifyCheckout(row, data);
    const attempts = attemptsOf(data);
    const success = data.transactions?.find(t => ['SUCCESSFUL','REFUNDED'].includes(t.status));
    const code = success?.transaction_code || data.transaction_code || row.transaction_code;
    if (row.transaction_code && row.transaction_code !== code) throw new SumUpError('Cambió el identificador de la transacción.');
    const paid = data.status === 'PAID' || row.tx_id || row.transaction_code;
    const payment = paid && code ? await fetchTransaction(row, code) : {};
    if (success?.id && payment.id && success.id !== payment.id) throw new SumUpError('El identificador no coincide con la compra.');
    const state = payment.state || (paid ? 'REVIEW' : data.status);
    transaction(() => {
      if (!row.checkout_id) {
        db.prepare('UPDATE sumup_sandbox_orders SET checkout_id=?,checkout_url=? WHERE reference=?')
          .run(data.id, data.hosted_checkout_url ? hostedUrl(data) : null, ref);
        log(ref, 'Conciliación', 'Solicitud recuperada por referencia.', actor);
      }
      changePayment(ref, state, actor, { ...payment, attempts });
      if (actor !== 'Automático' || row.last_error) log(ref, 'Verificación', 'Estado confirmado por SumUp.', actor);
    });
    return details(read(ref), true);
  } catch (error) {
    problem(ref, error, actor);
    throw error;
  }
}

export function refreshSandboxOrder(reference) {
  available();
  return locked(reference, () => check(reference, admin));
}

export async function sumupWebhook(body) {
  available();
  if (body?.event_type !== 'CHECKOUT_STATUS_CHANGED' || typeof body.id !== 'string' || !uuid.test(body.id)) {
    reject('Aviso de SumUp inválido.');
  }
  const row = db.prepare('SELECT reference FROM sumup_sandbox_orders WHERE checkout_id=? AND merchant=?').get(body.id, merchant);
  if (!row) reject('Pago de prueba desconocido.', 404);
  const ref = row.reference;
  await locked(ref, async () => {
    log(ref, 'Webhook', 'Aviso de cambio recibido. Se consultará la API.', 'SumUp');
    await check(ref, 'Webhook');
    db.prepare('UPDATE sumup_sandbox_orders SET notified_at=COALESCE(notified_at, ?) WHERE reference=?').run(now(), ref);
  });
}

async function refund(ref, body) {
  await verifyMerchant();
  const row = read(ref);
  const request = markSending(ref, body.id);
  let failure;
  try {
    const full = !row.refunded && request.amount === total(row);
    await sumup('/v1.0/merchants/' + merchant + '/payments/' + row.tx_id + '/refunds',
      full ? {} : { amount: request.amount / 100 });
  } catch (error) {
    failure = error;
  }
  recordSubmission(ref, request.id, failure);
  if (failure) throw failure;
  return check(ref, 'SumUp');
}

async function cancel(ref) {
  const row = read(ref);
  if (!['PENDING','FAILED'].includes(row.state) || row.tx_id) reject('El pago ya no se puede cancelar.', 409);
  await verifyMerchant();
  let result;
  try {
    result = await sumup(checkoutPath + '/' + row.checkout_id, null, 'DELETE');
    verifyCheckout(row, result);
    if (result.status === 'PAID' || result.transactions?.some(tx => tx.status === 'SUCCESSFUL')) {
      return check(ref, 'SumUp');
    }
  } catch (error) {
    problem(ref, error, admin);
    throw error;
  }
  transaction(() => changePayment(ref, 'CANCELLED', admin));
  return details(read(ref));
}

async function retry(ref, body) {
  const row = read(ref);
  const previous = db.prepare(`SELECT o.reference FROM sumup_operations s JOIN sumup_sandbox_orders o USING(reference)
    WHERE s.parent=? AND o.state<>'ERROR' ORDER BY o.created DESC LIMIT 1`).get(ref);
  if (previous) {
    const prior = await refreshSandboxOrder(previous.reference);
    if (prior.checkoutUrl) return prior;
    reject('Ya existe otro intento. Revisa ' + prior.reference + '.', 409);
  }
  if (!['PENDING','FAILED','EXPIRED','CANCELLED','ERROR'].includes(row.state)) reject('No se puede reintentar este pago.', 409);
  if (row.state === 'PENDING' || row.state === 'FAILED') {
    if (row.checkout_url && (!row.deadline || row.deadline > now())) {
      if (row.state === 'FAILED' && row.inventory === 'RELEASED') {
        if (!canReserve(JSON.parse(row.lines), row.coupon, ref)) reject('Revisa el stock de prueba.', 409);
        db.prepare("UPDATE sumup_operations SET inventory='RESERVED' WHERE reference=?").run(ref);
      }
      log(ref, 'Reintento', 'Se reabrió el mismo enlace de pago.', admin);
      return { ...details(read(ref)), checkoutUrl: row.checkout_url };
    }
    reject('Espera a que SumUp confirme el vencimiento o cancela la solicitud antes de reintentar.', 409);
  }
  if (!row.delivery && row.inventory !== 'NONE') {
    reject('Este pedido es anterior a las tarifas de despacho. Inicia una compra nueva y elige la entrega en la bolsa.', 409);
  }
  const next = await createSandboxOrder({
    items: JSON.parse(row.lines).map(({ id, quantity }) => ({ id, quantity })),
    code: row.coupon, token: body.token, expectedTotal: total(row), testDecline: row.inventory === 'NONE',
    delivery: unpackDelivery(row).delivery
  }, ref);
  log(ref, 'Reintento', 'Nueva referencia ' + next.reference, admin);
  return next;
}

export function sandboxAction(ref, body) {
  available();
  read(ref);
  return locked(ref, async () => {
    if (['deny','receive','approve'].includes(body.action)) return decideReturn(ref, body);
    if (body.action === 'dispatch') return editDispatch(ref, body);
    await check(ref, admin);
    switch (body.action) {
      case 'retry': return retry(ref, body);
      case 'cancel': return cancel(ref);
      case 'ship': return ship(ref, body);
      case 'request': return requestReturn(ref, body);
      case 'refund': return refund(ref, body);
      default: reject('Acción desconocida.');
    }
  });
}

export async function reconcileSandbox() {
  if (!sandboxEnabled) return;
  const due = db.prepare(`SELECT o.reference FROM sumup_sandbox_orders o JOIN sumup_operations s USING(reference)
    WHERE o.merchant=? AND s.next_check<=? AND o.state NOT IN ('ERROR','EXPIRED','CANCELLED')
    ORDER BY s.next_check LIMIT 15`).all(merchant, Date.now());
  for (const { reference } of due) {
    try {
      await locked(reference, () => check(reference, 'Automático'));
    } catch {
      // El fallo se registra sin credenciales y se volverá a consultar en el siguiente ciclo.
    }
  }
}
