import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { quote, reject } from './commerce.js';

const { SUMUP_API_KEY: key, SUMUP_MERCHANT_CODE: merchant, PUBLIC_ORIGIN: origin } = process.env;
const validOrigin = URL.canParse(origin) && new URL(origin).origin === origin && origin.startsWith('https://');
export const sandboxEnabled = Boolean(
  key && merchant && /^[A-Z0-9]{5,16}$/.test(merchant) && validOrigin &&
  process.env.SUMUP_ENV === 'sandbox' && process.env.SUMUP_SANDBOX_ENABLED === '1' &&
  process.env.CURRENCY === 'CLP' && process.env.STORE_PREVIEW === '1' && process.env.FLOW_ENABLED === '0'
);

const findOrder = db.prepare('SELECT * FROM sumup_sandbox_orders WHERE reference = ?');
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const states = ['PENDING', 'PAID', 'FAILED', 'EXPIRED'];
export class SumUpError extends Error {}

function available() {
  if (!sandboxEnabled) reject('Las pruebas de SumUp están desactivadas.', 403);
}

async function sumup(path, body) {
  available();
  let response;
  try {
    response = await fetch('https://api.sumup.com' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000)
    });
    if (response.ok) return await response.json();
  } catch {
    // Los errores de red y las respuestas del proveedor no se exponen al navegador.
  }
  const status = response?.status;
  const message = status && status >= 400 ? 'SumUp rechazó la consulta (' + status + ').' : 'SumUp no respondió a tiempo.';
  throw new SumUpError(message);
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
      Number(result.amount) !== (row.subtotal - row.discount) / 100 ||
      !idPattern.test(result.id) || (row.checkout_id && row.checkout_id !== result.id) ||
      !states.includes(result.status)) {
    throw new SumUpError('El pago informado por SumUp no coincide con el pedido de prueba.');
  }
}

function details(row) {
  return {
    reference: row.reference, lines: JSON.parse(row.lines), code: row.coupon,
    subtotal: row.subtotal, discount: row.discount, total: row.subtotal - row.discount,
    state: row.state, created: row.created, verifiedAt: row.verified_at,
    notifiedAt: row.notified_at, transactionCode: row.transaction_code
  };
}

export function sandboxOrders() {
  return db.prepare('SELECT * FROM sumup_sandbox_orders ORDER BY created DESC LIMIT 20').all().map(details);
}

function checkout(row) {
  return { ...details(row), checkoutUrl: row.state === 'PENDING' ? row.checkout_url : null };
}

export async function createSandboxOrder(body) {
  available();
  if (typeof body.token !== 'string' || !idPattern.test(body.token)) reject('Identificador de prueba inválido.');
  const existing = db.prepare('SELECT * FROM sumup_sandbox_orders WHERE request_id = ?').get(body.token);
  if (existing) {
    if (existing.merchant !== merchant || existing.state === 'CREATING') reject('La prueba sigue en curso.', 409);
    const prior = details(existing);
    if (prior.total !== body.expectedTotal || prior.code !== (body.code || null) ||
        !Array.isArray(body.items) || body.items.length !== prior.lines.length ||
        prior.lines.some(({ id, quantity }, i) => id !== body.items[i]?.id || quantity !== body.items[i]?.quantity)) {
      reject('La bolsa cambió. Inicia otra prueba.', 409);
    }
    return checkout(existing);
  }
  const priced = quote(body);
  if (priced.total <= 0 || !Number.isSafeInteger(priced.total / 100) || priced.total !== body.expectedTotal) {
    reject('Revisa el total de la bolsa antes de iniciar la prueba.', 409);
  }
  const reference = 'SI-TEST-' + randomBytes(8).toString('hex').toUpperCase();
  // Una simulación conserva la cotización, sin reservar stock ni gastar cupones.
  db.prepare(
    'INSERT INTO sumup_sandbox_orders (reference, request_id, merchant, lines, subtotal, discount, coupon, created) ' +
    'VALUES (?,?,?,?,?,?,?,?)'
  ).run(reference, body.token, merchant, JSON.stringify(priced.lines), priced.subtotal,
    priced.discount, priced.code, new Date().toISOString());
  try {
    await verifyMerchant();
    const data = await sumup('/v0.1/checkouts', {
      merchant_code: merchant, checkout_reference: reference,
      amount: priced.total / 100, currency: 'CLP', description: 'PRUEBA Sultana Isabella ' + reference,
      hosted_checkout: { enabled: true }, return_url: origin + '/api/sumup/webhook',
      redirect_url: origin + '/admin?sumup=' + reference
    });
    verifyCheckout(findOrder.get(reference), data);
    const url = URL.canParse(data.hosted_checkout_url) && new URL(data.hosted_checkout_url);
    if (!url || url.origin !== 'https://checkout.sumup.com' || url.username || url.password || data.status !== 'PENDING') {
      throw new SumUpError('SumUp no devolvió un enlace de pago de prueba válido.');
    }
    db.prepare('UPDATE sumup_sandbox_orders SET checkout_id=?, checkout_url=?, state=? WHERE reference=?')
      .run(data.id, url.href, data.status, reference);
    return checkout(findOrder.get(reference));
  } catch (error) {
    db.prepare("UPDATE sumup_sandbox_orders SET state='ERROR' WHERE reference=? AND state='CREATING'").run(reference);
    throw error;
  }
}

const checking = new Map();
async function check(row) {
  const result = await sumup('/v0.1/checkouts/' + row.checkout_id);
  verifyCheckout(row, result);
  const successful = result.transactions?.find(tx => tx.status === 'SUCCESSFUL');
  const code = result.status === 'PAID' ? successful?.transaction_code || result.transaction_code || null : null;
  db.prepare(
    "UPDATE sumup_sandbox_orders SET state=?, verified_at=?, transaction_code=? WHERE reference=? AND state != 'PAID'"
  ).run(result.status, new Date().toISOString(), code, row.reference);
}

export async function refreshSandboxOrder(reference) {
  available();
  const row = findOrder.get(reference);
  if (!row?.checkout_id || row.merchant !== merchant) reject('No se encontró el pago de prueba.', 404);
  if (!['PAID', 'EXPIRED'].includes(row.state)) {
    if (!checking.has(reference)) checking.set(reference, check(row).finally(() => checking.delete(reference)));
    await checking.get(reference);
  }
  return checkout(findOrder.get(reference));
}

export async function sumupWebhook(body) {
  available();
  if (body?.event_type !== 'CHECKOUT_STATUS_CHANGED' || typeof body.id !== 'string' || !idPattern.test(body.id)) {
    reject('Aviso de SumUp inválido.');
  }
  const row = db.prepare('SELECT reference FROM sumup_sandbox_orders WHERE checkout_id=?').get(body.id);
  if (!row) reject('Pago de prueba desconocido.', 404);
  // El aviso solo identifica el checkout. Siempre usamos el estado obtenido de la API.
  await refreshSandboxOrder(row.reference);
  db.prepare('UPDATE sumup_sandbox_orders SET notified_at=COALESCE(notified_at, ?) WHERE reference=?')
    .run(new Date().toISOString(), row.reference);
}
