import { uuid } from './sumup-client.js';
import { shopName } from '../shared/brand.js';
import { db, transaction } from './db.js';
import { integer, reject, text } from './commerce.js';
import { lineRefund, openReturn, refundable, shipments, states } from '../shared/sandbox.js';
import { money } from '../shared/catalog.js';
import { dispatchInfo, unpackDelivery } from './shipping.js';
import { previewMail } from './mail.js';

// Las tablas de prueba no escriben en orders, products ni coupons.
db.exec(`
  CREATE TABLE IF NOT EXISTS sumup_operations (
    reference TEXT PRIMARY KEY REFERENCES sumup_sandbox_orders(reference),
    parent TEXT REFERENCES sumup_sandbox_orders(reference), tx_id TEXT UNIQUE,
    refunded INTEGER NOT NULL DEFAULT 0, min_refund INTEGER, max_refund INTEGER,
    shipping TEXT NOT NULL DEFAULT 'WAITING', tracking TEXT NOT NULL DEFAULT '',
    inventory TEXT NOT NULL DEFAULT 'LEGACY', deadline TEXT, next_check INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, attempts TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS sumup_due ON sumup_operations(next_check);
  INSERT OR IGNORE INTO sumup_operations(reference) SELECT reference FROM sumup_sandbox_orders;
  CREATE TABLE IF NOT EXISTS sumup_returns (
    id TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES sumup_sandbox_orders(reference),
    amount INTEGER NOT NULL CHECK (amount > 0), baseline INTEGER NOT NULL, reason TEXT NOT NULL,
    product INTEGER, quantity INTEGER, physical INTEGER NOT NULL, restock INTEGER DEFAULT 0,
    status TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, decision TEXT, actor TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS sumup_open_return ON sumup_returns(reference)
    WHERE status NOT IN ('CONFIRMED','DENIED','FAILED');
  CREATE TABLE IF NOT EXISTS sumup_activity (
    id INTEGER PRIMARY KEY, reference TEXT NOT NULL REFERENCES sumup_sandbox_orders(reference),
    kind TEXT NOT NULL, message TEXT NOT NULL, actor TEXT NOT NULL, created TEXT NOT NULL, mail TEXT
  );
  CREATE INDEX IF NOT EXISTS sumup_history ON sumup_activity(reference,id);
`);
if (!db.prepare('PRAGMA table_info(sumup_operations)').all().some(c => c.name === 'decline_preview')) {
  db.exec('ALTER TABLE sumup_operations ADD COLUMN decline_preview INTEGER NOT NULL DEFAULT 0');
}

export const now = () => new Date().toISOString();
export const admin = process.env.ADMIN_EMAIL || 'Administración';

const select = 'SELECT o.*,s.* FROM sumup_sandbox_orders o JOIN sumup_operations s USING(reference)';
export function read(ref) {
  const row = db.prepare(select + ' WHERE o.reference=? AND o.merchant=?').get(ref, process.env.SUMUP_MERCHANT_CODE);
  if (!row) reject('No se encontró la compra de prueba.', 404);
  return row;
}
export const total = row => row.subtotal - row.discount + row.shipping_fee;
const requests = ref => db.prepare('SELECT * FROM sumup_returns WHERE reference=? ORDER BY rowid DESC').all(ref);

export function log(ref, kind, message, actor = 'Sistema', preview = false) {
  const mail = typeof preview === 'string' ? preview : preview ? shopName + ' · Prueba ' + ref + '\n\n' + message +
    '\n\nSimulación de compra. No se movió dinero real.' : null;
  db.prepare('INSERT INTO sumup_activity(reference,kind,message,actor,created,mail) VALUES (?,?,?,?,?,?)')
    .run(ref, kind, message, actor, now(), mail);
}

function previewPayment(row, state, refunded) {
  const event = { FAILED: 'declined', CANCELLED: 'cancelled', EXPIRED: 'expired' }[state];
  if (event === 'declined') {
    if (!row.checkout_url || !(Date.parse(row.deadline) > Date.now()) || row.decline_preview) return false;
    db.prepare('UPDATE sumup_operations SET decline_preview=1 WHERE reference=?').run(row.reference);
  }
  if (event) return previewMail(row, event);
  if (['PARTIAL','REFUNDED'].includes(state) && refunded > row.refunded) {
    return previewMail({ ...row, refunded }, 'refund', refunded - row.refunded);
  }
  return state === 'PAID' && !row.tx_id;
}

export function history(ref, before = Number.MAX_SAFE_INTEGER) {
  const limit = integer(Number(before), 'Cursor', 1, Number.MAX_SAFE_INTEGER);
  return ref
    ? db.prepare('SELECT * FROM sumup_activity WHERE reference=? AND id<? ORDER BY id DESC LIMIT 80').all(read(ref).reference, limit)
    : db.prepare(`SELECT a.* FROM sumup_activity a JOIN sumup_sandbox_orders o USING(reference)
        WHERE o.merchant=? AND a.id<? ORDER BY a.id DESC LIMIT 80`).all(process.env.SUMUP_MERCHANT_CODE, limit);
}

export function details(row, withLink = false) {
  const items = requests(row.reference);
  return {
    reference: row.reference, lines: JSON.parse(row.lines), code: row.coupon, ...unpackDelivery(row),
    subtotal: row.subtotal, discount: row.discount, total: total(row),
    state: row.state, created: row.created, verifiedAt: row.verified_at,
    notifiedAt: row.notified_at, transactionCode: row.transaction_code,
    parent: row.parent, shipping: row.shipping, tracking: row.tracking,
    inventory: row.inventory, deadline: row.deadline, lastError: row.last_error,
    minRefund: row.min_refund, maxRefund: row.max_refund, refunded: row.refunded,
    returns: items, attempts: JSON.parse(row.attempts),
    ...(withLink ? { checkoutUrl: row.state === 'PENDING' ? row.checkout_url : null } : {})
  };
}

export function sandboxOrders() {
  return db.prepare(select + ' WHERE o.merchant=? ORDER BY o.created DESC').all(process.env.SUMUP_MERCHANT_CODE)
    .map(row => details(row));
}

export function allocations(exclude = '') {
  const stock = new Map(), coupons = new Map();
  const rows = db.prepare(select + ` WHERE o.merchant=? AND o.reference<>? AND s.inventory IN ('SOLD','RESERVED')`)
    .all(process.env.SUMUP_MERCHANT_CODE, exclude);
  for (const row of rows) {
    const restored = requests(row.reference).filter(r => r.restock);
    for (const item of JSON.parse(row.lines)) {
      const units = restored.reduce((n, r) => n + (r.product === item.id ? r.quantity : 0), 0);
      stock.set(item.id, (stock.get(item.id) || 0) + item.quantity - units);
    }
    if (row.coupon) coupons.set(row.coupon, (coupons.get(row.coupon) || 0) + 1);
  }
  return { stock, coupons };
}

export function canReserve(lines, coupon, exclude) {
  const { stock, coupons } = allocations(exclude);
  if (coupon) {
    const row = db.prepare('SELECT max_uses,uses FROM coupons WHERE code=?').get(coupon);
    if (!row || (row.max_uses != null && row.uses + (coupons.get(coupon) || 0) >= row.max_uses)) return false;
  }
  return lines.every(item => {
    const product = db.prepare('SELECT stock FROM products WHERE id=? AND deleted=0').get(item.id);
    return product && product.stock >= (stock.get(item.id) || 0) + item.quantity;
  });
}

export function changePayment(ref, state, actor, payment = {}) {
  const row = read(ref);
  const refunded = payment.refunded ?? row.refunded;
  const sale = ['PAID','PARTIAL','REFUND_PENDING','REVIEW','DISPUTED','REFUNDED','REVERSED'].includes(state);
  const ended = ['REFUNDED','REVERSED','CANCELLED','EXPIRED','ERROR'].includes(state);
  const unshipped = ['WAITING','PREPARING','READY'].includes(row.shipping);
  const release = (ended && unshipped) || state === 'FAILED';
  let inventory = row.inventory;
  if (!['LEGACY','NONE'].includes(inventory)) {
    if (release) inventory = 'RELEASED';
    else if (sale && inventory !== 'SOLD') {
      inventory = canReserve(JSON.parse(row.lines), row.coupon, ref) ? 'SOLD' : 'CONFLICT';
    }
  }
  const shipping = ended && unshipped ? 'CANCELLED' : row.shipping;
  const active = requests(ref).find(openReturn);
  if (active && refunded > active.baseline) {
    const confirmed = refunded - active.baseline === active.amount && ['CHECK','SENDING'].includes(active.status);
    const status = confirmed ? 'CONFIRMED' : 'CHECK';
    const releasePieces = confirmed && unshipped && active.product != null && inventory === 'SOLD';
    db.prepare('UPDATE sumup_returns SET status=?,updated=?,restock=? WHERE id=?')
      .run(status, now(), releasePieces ? 1 : active.restock, active.id);
    if (releasePieces) log(ref, 'Inventario', 'Piezas sin enviar liberadas en Sandbox.');
    log(ref, 'Devolución', confirmed ? 'SumUp confirmó el reembolso de ' + money(active.amount, 'CLP') + '.'
      : 'El reembolso recibido requiere revisión. Se bloqueó un segundo envío.', actor);
  }
  const attempts = JSON.stringify(payment.attempts ?? JSON.parse(row.attempts));
  if (attempts !== row.attempts) {
    for (const attempt of payment.attempts) {
      if (!JSON.parse(row.attempts).some(a => a.code === attempt.code && a.status === attempt.status)) {
        log(ref, 'Intento', [attempt.code, attempt.status, attempt.reason].filter(Boolean).join(' · '), actor);
      }
    }
  }
  const fast = ['SENDING','CHECK'].includes(active?.status) || ['REFUND_PENDING','PENDING','UNKNOWN','REVIEW'].includes(state);
  const delay = fast ? 60000 : state === 'FAILED' ? 300000 : 6 * 3600000;
  const next = ['CANCELLED','EXPIRED','ERROR'].includes(state) ? Number.MAX_SAFE_INTEGER : Date.now() + delay;
  db.prepare(`UPDATE sumup_operations SET tx_id=COALESCE(?,tx_id), refunded=?, min_refund=?, max_refund=?,
    inventory=?,shipping=?,last_error=NULL,next_check=?,attempts=? WHERE reference=?`)
    .run(payment.id ?? null, refunded, payment.min ?? null, payment.max ?? null, inventory, shipping, next, attempts, ref);
  db.prepare(`UPDATE sumup_sandbox_orders SET state=?, verified_at=?, transaction_code=COALESCE(?,transaction_code)
    WHERE reference=?`).run(state, ['UNKNOWN','ERROR'].includes(state) ? null : now(), payment.code ?? null, ref);
  if (row.state !== state || refunded !== row.refunded) {
    const amount = refunded ? ' · Reembolsado ' + money(refunded, 'CLP') : ' · Total ' + money(total(row), 'CLP');
    log(ref, 'Pago', states[state] + amount, actor, previewPayment(row, state, refunded));
  }
  if (inventory !== row.inventory) log(ref, 'Inventario', {
    SOLD: 'Venta descontada del inventario de prueba.', RELEASED: 'Reserva o venta liberada en Sandbox.',
    CONFLICT: 'Pago tardío. Revisa el inventario antes de preparar el pedido.'
  }[inventory]);
}

function saveDispatch(ref, body) {
  const info = dispatchInfo(body);
  db.prepare('UPDATE sumup_sandbox_orders SET dispatch=? WHERE reference=?').run(JSON.stringify(info), ref);
  db.prepare('UPDATE sumup_operations SET tracking=? WHERE reference=?').run(info.tracking, ref);
  log(ref, 'Envío', [info.carrier, info.tracking, info.cost == null ? '' : 'Costo real ' + money(info.cost * 100, 'CLP')].filter(Boolean).join(' · '), admin);
  return info;
}

export function editDispatch(ref, body) {
  return transaction(() => {
    const row = read(ref);
    if (!['SENT','DELIVERED'].includes(row.shipping) || unpackDelivery(row).delivery?.method === 'pickup') {
      reject('Este pedido no tiene un envío registrado.', 409);
    }
    saveDispatch(ref, body);
    return details(read(ref));
  });
}

export function ship(ref, body) {
  return transaction(() => {
    const row = read(ref);
    if (!refundable(row.state) || ['CONFLICT','NONE'].includes(row.inventory) || requests(ref).some(openReturn)) {
      reject('Verifica el pago, el inventario y las devoluciones pendientes antes de despachar.', 409);
    }
    const { delivery } = unpackDelivery(row);
    const pickup = delivery?.method === 'pickup';
    const next = { WAITING: 'PREPARING', PREPARING: pickup ? 'READY' : 'SENT', READY: 'DELIVERED', SENT: 'DELIVERED' }[row.shipping];
    if (!next || body.status !== next) reject('El estado de envío cambió.', 409);
    const tracking = next === 'SENT' ? saveDispatch(ref, body).tracking : row.tracking;
    db.prepare('UPDATE sumup_operations SET shipping=?,tracking=? WHERE reference=?').run(next, tracking, ref);
    log(ref, 'Envío', shipments[next] + (tracking ? ' · ' + tracking : ''), admin, true);
    return details(read(ref));
  });
}

function validateBalance(row, amount) {
  if (!refundable(row.state) || !row.tx_id || !row.transaction_code) reject('Verifica la transacción antes de reembolsar.', 409);
  const remaining = total(row) - row.refunded;
  if (!Number.isSafeInteger(amount) || amount % 100 || amount < 100 || amount > remaining) {
    reject('El monto supera el saldo o no corresponde a pesos enteros.', 409);
  }
}

export function validateRefund(row, amount) {
  validateBalance(row, amount);
  if (!row.max_refund || amount < row.min_refund || amount > row.max_refund) {
    reject('El importe no está dentro de los límites de reembolso de SumUp.', 409);
  }
}

export function requestReturn(ref, body) {
  return transaction(() => {
    const row = read(ref);
    if (!uuid.test(body.id)) reject('Solicitud inválida.');
    if (requests(ref).some(openReturn) || db.prepare('SELECT 1 FROM sumup_returns WHERE id=?').get(body.id)) {
      reject('Ya hay una solicitud en curso o registrada.', 409);
    }
    const reason = text(body.reason, 'Motivo de la devolución', 300);
    const order = details(row);
    const physical = body.product != null && ['SENT','DELIVERED'].includes(row.shipping);
    let quantity = null;
    if (body.product != null) {
      const line = order.lines.find(l => l.id === body.product);
      if (!line) reject('La pieza no pertenece al pedido.');
      const previous = order.returns.filter(r => r.product === line.id && (r.status === 'CONFIRMED' || r.restock))
        .reduce((n, r) => n + r.quantity, 0);
      quantity = integer(body.quantity, 'Unidades', 1, line.quantity - previous);
      if (lineRefund(order, line.id, previous, quantity) !== body.amount) reject('Revisa el monto con descuento.', 409);
    }
    // Se puede recibir una pieza antes de que SumUp permita devolver su importe.
    // markSending siempre comprueba los límites del proveedor con la transacción actualizada.
    if (physical) validateBalance(row, body.amount);
    else validateRefund(row, body.amount);
    const stamp = now();
    db.prepare(`INSERT INTO sumup_returns(id,reference,amount,baseline,reason,product,quantity,physical,status,created,updated,actor)
      VALUES (?,?,?,?,?,?,?,?,'REQUESTED',?,?,?)`).run(body.id, ref, body.amount, row.refunded, reason,
      body.product ?? null, quantity, Number(physical), stamp, stamp, admin);
    log(ref, 'Devolución', 'Solicitud por ' + money(body.amount, 'CLP') + ' · ' + reason, admin,
      previewMail(row, 'returned', body.amount));
    return details(read(ref));
  });
}

export function decideReturn(ref, body) {
  return transaction(() => {
    const request = requests(ref).find(r => r.id === body.id);
    if (!request) reject('No se encontró la solicitud.', 404);
    const receive = body.action === 'receive' && request.status === 'APPROVED' && request.physical;
    const approve = body.action === 'approve' && request.status === 'REQUESTED';
    const deny = body.action === 'deny' && ['REQUESTED','APPROVED'].includes(request.status);
    if (!receive && !approve && !deny) reject('Revisa el estado actual de la devolución.', 409);
    const status = receive ? 'RECEIVED' : approve ? 'APPROVED' : 'DENIED';
    const restock = receive && body.restock === true;
    const note = deny ? text(body.note, 'Motivo del rechazo', 300) : null;
    db.prepare('UPDATE sumup_returns SET status=?,restock=?,decision=?,updated=?,actor=? WHERE id=?')
      .run(status, Number(restock), note, now(), admin, request.id);
    log(ref, 'Devolución', receive ? 'Pieza recibida' + (restock ? ' y repuesta en el inventario de prueba.' : ' sin reposición.')
      : approve ? 'Devolución aprobada. Falta tramitar el reembolso.' : 'Solicitud denegada · ' + note, admin, true);
    return details(read(ref));
  });
}

export function markSending(ref, id) {
  return transaction(() => {
    const row = read(ref);
    const request = requests(ref).find(r => r.id === id);
    if (!request || request.status !== (request.physical ? 'RECEIVED' : 'APPROVED') || request.baseline !== row.refunded) {
      reject('El reembolso no está listo o ya se envió. Verifica el estado antes de continuar.', 409);
    }
    validateRefund(row, request.amount);
    db.prepare("UPDATE sumup_returns SET status='SENDING',updated=?,actor=? WHERE id=?").run(now(), admin, id);
    db.prepare('UPDATE sumup_operations SET next_check=? WHERE reference=?').run(Date.now() + 60000, ref);
    log(ref, 'Devolución', 'Reembolso enviado a SumUp por ' + money(request.amount, 'CLP'), admin);
    return request;
  });
}

export function recordSubmission(ref, id, error) {
  transaction(() => {
    // Nunca repetir el POST si se perdió su respuesta. Conciliar mediante GET.
    const definitive = [400,401,403,404,422].includes(error?.http);
    db.prepare("UPDATE sumup_returns SET status=?,updated=? WHERE id=? AND status='SENDING'")
      .run(definitive ? 'FAILED' : 'CHECK', now(), id);
    log(ref, error ? 'Error' : 'Devolución', error?.message || 'Solicitud recibida. Verificando con SumUp.', 'SumUp');
  });
}
