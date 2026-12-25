import { shopPrefix } from '../shared/brand.js';
import { integer, reject, text } from './validation.js';
import { priceDelivery, sameDelivery, shippingSettings, unpackDelivery } from './shipping.js';
export { integer, reject, text } from './validation.js';
import { randomBytes } from 'node:crypto';
import { categories } from '../shared/catalog.js';
import { db, transaction } from './db.js';
import { enabled as flowEnabled, environment } from './flow.js';
import { liveMerchant, liveRequested, productionConfigured, sumupLive } from './sumup-config.js';
import { conditionsText, storeInfo } from './store-info.js';
import { mailHistory, mailStatus, omitDecline, queueMail } from './mail.js';

const currency = process.env.CURRENCY || 'MXN';
const preview = process.env.STORE_PREVIEW === '1' || (liveRequested && !sumupLive);
const maxAmount = 100_000_000;
new Intl.NumberFormat('es', { style: 'currency', currency }).format(1);

function amount(value, label, min = 1) {
  integer(value, label, min, maxAmount);
  if (currency === 'CLP' && value % 100 !== 0) reject('Ingresa un monto en pesos chilenos enteros.');
  return value;
}

function dates(body) {
  function parse(value) {
    if (!value) return null;
    const date = new Date(value);
    if (typeof value !== 'string' || Number.isNaN(date.getTime())) reject('Revisa las fechas de vigencia.');
    return date.toISOString();
  }
  const starts = parse(body.starts);
  const ends = parse(body.ends);
  if (starts && ends && starts >= ends) reject('El fin debe ser posterior al inicio.');
  return [starts, ends];
}

export function isLive(row, now = new Date().toISOString()) {
  return !!row?.active && (!row.starts || row.starts <= now) && (!row.ends || row.ends > now);
}

const listProducts = db.prepare(`
  SELECT p.id, p.sku, p.name, p.category, p.description, p.price, p.stock, p.image, p.published,
         o.price AS offer_price, o.active, o.starts, o.ends
  FROM products p LEFT JOIN offers o ON o.product_id = p.id WHERE p.deleted = 0
  ORDER BY p.id
`);

export function purchaseInfo(shipping = shippingSettings()) {
  const info = storeInfo(process.env, shipping);
  return { ...info, preview: preview || (sumupLive && !info.ready) };
}

export function catalog() {
  const shipping = shippingSettings();
  const info = purchaseInfo(shipping);
  return {
    currency,
    preview: info.preview,
    sumupLive: sumupLive && !info.preview,
    shipping,
    termsVersion: info.version,
    flowEnabled: flowEnabled && !info.preview,
    products: listProducts.all().filter(p => p.published).map(p => {
      const { offer_price, active, starts, ends, published, ...product } = p;
      return { ...product, salePrice: isLive({ active, starts, ends }) && offer_price < p.price ? offer_price : null };
    })
  };
}

export function adminData() {
  const shipping = shippingSettings();
  const info = purchaseInfo(shipping);
  return {
    currency,
    mailStatus,
    preview: info.preview,
    productionConfigured,
    sumupLive: sumupLive && !info.preview,
    shipping,
    flowEnabled,
    products: listProducts.all(),
    offers: db.prepare('SELECT * FROM offers ORDER BY id DESC').all().map(row => ({ ...row, live: isLive(row) })),
    coupons: db.prepare('SELECT * FROM coupons ORDER BY id DESC').all().map(row => ({ ...row, live: isLive(row) })),
    orders: db.prepare(`
      SELECT o.*, COALESCE(s.state, f.state) AS payment_state, f.flow_order, f.environment,
        s.order_id IS NOT NULL AS sumup_payment, s.transaction_code AS sumup_code,
        s.declined, s.refunded
      FROM orders o LEFT JOIN flow_payments f ON f.order_id = o.id
      LEFT JOIN sumup_payments s ON s.order_id = o.id ORDER BY o.id DESC
    `).all().map(({ token, lines, ...row }) => ({ ...row, ...unpackDelivery(row), lines: JSON.parse(lines),
      mail: row.sumup_payment ? mailHistory(row.id) : [],
      returns: row.sumup_payment ? db.prepare('SELECT * FROM order_returns WHERE order_id=? ORDER BY created DESC').all(row.id) : [] }))
  };
}

function requireRow(table, id) {
  const filter = table === 'products' ? 'AND deleted = 0' : '';
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? ${filter}`).get(id);
  if (!row) reject('Este registro ya no está disponible.', 404);
  return row;
}

export function saveProduct(id, body) {
  const name = text(body.name, 'Nombre', 120);
  const sku = text(body.sku, 'SKU', 40).toUpperCase();
  const category = body.category;
  if (!categories.includes(category)) reject('Selecciona una categoría.');
  const description = text(body.description, 'Descripción', 1500);
  const price = amount(body.price, 'Precio');
  const image = text(body.image, 'Imagen', 140);
  const asset = /^\/images\/(aretes|collar|anillo|pulsera)\.webp$/.test(image);
  const upload = /^\/media\/([a-f0-9]{32})\.webp$/.exec(image);
  if (!asset && (!upload || !db.prepare('SELECT 1 FROM images WHERE id = ?').get(upload[1]))) reject('Sube una imagen del producto.');
  const published = Number(body.published === true);
  return transaction(() => {
    if (db.prepare('SELECT 1 FROM products WHERE sku = ? AND id != ?').get(sku, id || 0)) reject('Ese SKU ya está en uso.', 409);
    if (id) {
      requireRow('products', id);
      db.prepare('UPDATE products SET sku=?, name=?, category=?, description=?, price=?, image=?, published=? WHERE id=?')
        .run(sku, name, category, description, price, image, published, id);
      db.prepare('UPDATE offers SET active = 0 WHERE product_id = ? AND price >= ?').run(id, price);
      return id;
    }
    const stock = integer(body.stock, 'Inventario', 0, 999999);
    return Number(db.prepare('INSERT INTO products (sku, name, category, description, price, stock, image, published) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sku, name, category, description, price, stock, image, published).lastInsertRowid);
  });
}

export function updateStock(id, body) {
  const change = integer(body.change, 'Ajuste', -999999, 999999);
  return transaction(() => {
    const product = requireRow('products', id);
    const stock = integer(product.stock + change, 'Inventario resultante', 0, 999999);
    db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(stock, id);
    return stock;
  });
}

export function deleteProduct(id) {
  transaction(() => {
    requireRow('products', id);
    db.prepare('DELETE FROM offers WHERE product_id = ?').run(id);
    db.prepare('UPDATE products SET deleted = 1, published = 0 WHERE id = ?').run(id);
  });
}

export function saveOffer(id, body) {
  const productId = integer(body.productId, 'Producto', 1, Number.MAX_SAFE_INTEGER);
  const price = amount(body.price, 'Precio de oferta');
  const [starts, ends] = dates(body);
  return transaction(() => {
    const product = requireRow('products', productId);
    if (price >= product.price) reject('El precio de oferta debe ser menor que el precio habitual.');
    if (db.prepare('SELECT 1 FROM offers WHERE product_id = ? AND id != ?').get(productId, id || 0)) reject('Este producto ya tiene una oferta. Edítala para actualizarla.', 409);
    if (id) {
      requireRow('offers', id);
      db.prepare('UPDATE offers SET product_id=?, price=?, starts=?, ends=?, active=? WHERE id=?').run(productId, price, starts, ends, Number(body.active === true), id);
      return id;
    }
    return Number(db.prepare('INSERT INTO offers (product_id, price, starts, ends, active) VALUES (?, ?, ?, ?, ?)')
      .run(productId, price, starts, ends, Number(body.active === true)).lastInsertRowid);
  });
}

export function saveCoupon(id, body) {
  const code = text(body.code, 'Código', 32).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) reject('Usa entre 3 y 32 letras sin tildes, números, guiones o guiones bajos.');
  const kind = body.kind;
  if (!['percent', 'fixed'].includes(kind)) reject('Selecciona un tipo de descuento.');
  const value = kind === 'percent' ? integer(body.value, 'Descuento', 1, 100) : amount(body.value, 'Descuento');
  const minimum = amount(body.minimum, 'Compra mínima', 0);
  const maxUses = body.maxUses == null ? null : integer(body.maxUses, 'Límite de usos', 1, 999999);
  const [starts, ends] = dates(body);
  const values = [code, kind, value, minimum, maxUses, starts, ends, Number(body.active === true)];
  return transaction(() => {
    if (db.prepare('SELECT 1 FROM coupons WHERE code = ? AND id != ?').get(code, id || 0)) reject('Ese código ya existe.', 409);
    if (id) {
      requireRow('coupons', id);
      db.prepare('UPDATE coupons SET code=?, kind=?, value=?, minimum=?, max_uses=?, starts=?, ends=?, active=? WHERE id=?').run(...values, id);
      return id;
    }
    return Number(db.prepare('INSERT INTO coupons (code, kind, value, minimum, max_uses, starts, ends, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(...values).lastInsertRowid);
  });
}

export function removePromotion(table, id) {
  if (!db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes) reject('Este registro ya no está disponible.', 404);
}

export function quote(body, checkout = false) {
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) reject('Agrega productos a tu bolsa.');
  const now = new Date().toISOString();
  const available = new Map(catalog().products.map(p => [p.id, p]));
  const seen = new Set();
  const lines = body.items.map(item => {
    const product = available.get(item?.id);
    if (!product || seen.has(item.id)) reject('Un producto de tu bolsa ya no está disponible.', 409);
    seen.add(item.id);
    const quantity = integer(item.quantity, 'Cantidad', 1, 999999);
    if (quantity > product.stock) reject(`Quedan ${product.stock} unidades de ${product.name}.`, 409);
    return { id: product.id, name: product.name, sku: product.sku, quantity, price: product.salePrice ?? product.price };
  });
  const subtotal = lines.reduce((total, row) => total + row.price * row.quantity, 0);
  const code = text(body.code, 'Código', 32, false).toUpperCase();
  const coupon = code ? db.prepare('SELECT * FROM coupons WHERE code = ?').get(code) : null;
  let discount = 0;
  if (code) {
    if (!isLive(coupon, now) || (coupon.max_uses !== null && coupon.uses >= coupon.max_uses)) reject('El código no está disponible.');
    if (subtotal < coupon.minimum) reject('Tu bolsa no alcanza la compra mínima del código.');
    const unit = currency === 'CLP' ? 100 : 1;
    discount = coupon.kind === 'percent'
      ? Math.round(subtotal / unit * coupon.value / 100) * unit
      : Math.min(subtotal, coupon.value);
  }
  const delivery = priceDelivery(body.delivery, subtotal - discount, checkout);
  const total = subtotal - discount + (delivery?.fee ?? 0);
  return { lines, subtotal, discount, delivery, total, currency, couponId: coupon?.id ?? null, code: code || null };
}

export function order(body) {
  const info = purchaseInfo();
  if (info.preview) reject('La tienda está en vista previa. Aún no recibimos pedidos.', 403);
  if (sumupLive ? body.paymentMethod !== 'sumup' : body.paymentMethod && !['manual', 'flow'].includes(body.paymentMethod)) {
    reject('Medio de pago inválido.');
  }
  const token = text(body.token, 'Identificador', 100);
  if (!/^[a-f0-9-]{36}$/i.test(token)) reject('Vuelve a abrir la bolsa para continuar.');
  const name = text(body.name, 'Nombre', 120);
  const email = text(body.email, 'Correo', 150);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reject('Escribe un correo válido.');
  const phone = text(body.phone, 'Teléfono', 40, false);
  const notes = text(body.notes, 'Notas', 500, false);
  return transaction(() => {
    const existing = db.prepare('SELECT * FROM orders WHERE token = ?').get(token);
    if (existing) {
      if (!sameDelivery(existing, body.delivery)) reject('La entrega cambió. Revisa el pedido anterior.', 409);
      const live = db.prepare('SELECT merchant FROM sumup_payments WHERE order_id=?').get(existing.id);
      if (live || sumupLive) {
        const lines = JSON.parse(existing.lines);
        if (!sumupLive || live?.merchant !== liveMerchant || existing.email !== email || existing.name !== name ||
          existing.phone !== phone || existing.notes !== notes || (existing.coupon_code || '') !== text(body.code, 'Código', 32, false).toUpperCase() ||
          body.expectedTotal !== existing.subtotal - existing.discount + existing.shipping_fee ||
          !Array.isArray(body.items) || lines.length !== body.items.length ||
          lines.some(({ id, quantity }, i) => id !== body.items[i]?.id || quantity !== body.items[i]?.quantity)) {
          reject('Este identificador corresponde a otro pedido.', 409);
        }
        return { id: existing.id, startSumup: false };
      }
      return { id: existing.id, reference: existing.reference, currency: existing.currency,
        total: existing.subtotal - existing.discount + existing.shipping_fee };
    }
    const priced = quote(body, true);
    if (sumupLive && body.acceptedTerms !== info.version) {
      reject('Revisa y acepta las condiciones vigentes antes de continuar.', 409);
    }
    if (body.expectedTotal !== priced.total) reject('El total cambió. Revisa la bolsa y vuelve a confirmar.', 409);
    if (sumupLive && (priced.total <= 0 || !Number.isSafeInteger(priced.total / 100))) reject('El total debe ser mayor a cero en pesos enteros.');
    const reference = shopPrefix + '-' + randomBytes(6).toString('hex').toUpperCase();
    for (const row of priced.lines) {
      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(row.quantity, row.id);
    }
    if (priced.couponId) db.prepare('UPDATE coupons SET uses = uses + 1 WHERE id = ?').run(priced.couponId);
    const result = db.prepare(`
      INSERT INTO orders (token, reference, name, email, phone, notes, lines, subtotal, discount, currency, coupon_id, coupon_code, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(token, reference, name, email, phone, notes, JSON.stringify(priced.lines), priced.subtotal, priced.discount,
      priced.currency, priced.couponId, priced.code, new Date().toISOString());
    const id = Number(result.lastInsertRowid);
    if (priced.delivery) db.prepare('UPDATE orders SET delivery=?, shipping_fee=? WHERE id=?')
      .run(JSON.stringify(priced.delivery), priced.delivery.fee, id);
    if (sumupLive) {
      db.prepare('INSERT INTO order_conditions(order_id,version,terms,accepted_at) VALUES(?,?,?,?)')
        .run(id, info.version, conditionsText(info), new Date().toISOString());
      const deadline = new Date(Date.now() + 30 * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      db.prepare('INSERT INTO sumup_payments (order_id, merchant, receipt, deadline, checked_at) VALUES (?,?,?,?,?)')
        .run(id, liveMerchant, 'sumup-' + randomBytes(24).toString('hex'), deadline, Date.now());
      return { id, startSumup: true };
    }
    const startFlow = body.paymentMethod === 'flow';
    if (startFlow) reservePayment(id);
    return { id, reference, total: priced.total, currency: priced.currency, startFlow };
  });
}

const transitions = {
  Pendiente: ['Confirmado', 'Cancelado'],
  Confirmado: ['Entregado', 'Cancelado'],
  Entregado: [],
  Cancelado: []
};

// Se ejecuta dentro de la misma transacción que reserva el inventario.
export function reservePayment(id) {
  const current = requireRow('orders', id);
  const total = current.subtotal - current.discount + current.shipping_fee;
  if (preview || !flowEnabled || db.prepare('SELECT 1 FROM sumup_payments WHERE order_id=?').get(id)
    || current.status !== 'Pendiente' || current.currency !== 'CLP'
    || total <= 0 || !Number.isSafeInteger(total / 100)) reject('Este pedido no está disponible para pago con Flow.', 409);
  db.prepare('INSERT INTO flow_payments (order_id, environment, receipt, checked_at) VALUES (?, ?, ?, ?)')
    .run(id, environment, randomBytes(24).toString('hex'), Date.now());
}

function changeStatus(id, status) {
  const current = requireRow('orders', id);
  if (current.status === status) return;
  if (!transitions[current.status].includes(status)) reject('Ese cambio de estado no está disponible.');
  if (status === 'Cancelado') {
    for (const row of JSON.parse(current.lines)) {
      db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(row.quantity, row.id);
    }
    if (current.coupon_id) db.prepare('UPDATE coupons SET uses = MAX(0, uses - 1) WHERE id = ?').run(current.coupon_id);
  }
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
  if (status === 'Entregado') queueMail(id, 'delivered');
}

export function setOrderStatus(id, status) {
  transaction(() => {
    const live = db.prepare('SELECT state,refunded FROM sumup_payments WHERE order_id = ?').get(id);
    if (live && !(live.state === 'Pagado' && status === 'Entregado')) reject('El estado de pago se verifica con SumUp.', 409);
    if (live && live.refunded > 0) {
      const row = requireRow('orders', id);
      if (live.refunded >= row.subtotal - row.discount + row.shipping_fee) reject('El pago ya fue reembolsado.', 409);
    }
    const payment = db.prepare('SELECT state FROM flow_payments WHERE order_id = ?').get(id);
    if (payment && !(payment.state === 'Pagado' && status === 'Entregado')) {
      reject('El estado de pago se verifica con Flow.', 409);
    }
    changeStatus(id, status);
  });
}

export function settleSumup(id, state, code = null, txId = null) {
  transaction(() => {
    const updated = db.prepare(`UPDATE sumup_payments SET state=?, transaction_code=?, tx_id=?, declined=0, checked_at=?
      WHERE order_id=? AND state='Pendiente' AND merchant=?`).run(state, code, txId, Date.now(), id, liveMerchant);
    if (!updated.changes) return;
    changeStatus(id, state === 'Pagado' ? 'Confirmado' : 'Cancelado');
    omitDecline(id);
    const event = { Pagado: 'paid', Vencido: 'expired', Cancelado: 'cancelled' }[state];
    if (event) queueMail(id, event);
  });
}

export function settlePayment(id, state, flowOrder) {
  transaction(() => {
    const updated = db.prepare(`
      UPDATE flow_payments SET state = ?, flow_order = ?, checked_at = ?
      WHERE order_id = ? AND state = 'Pendiente' AND (flow_order IS NULL OR flow_order = ?)
    `).run(state, flowOrder, Date.now(), id, flowOrder);
    if (!updated.changes || state === 'Pendiente') return;
    changeStatus(id, state === 'Pagado' ? 'Confirmado' : 'Cancelado');
  });
}
