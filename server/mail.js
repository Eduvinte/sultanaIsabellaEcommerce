import { db } from './db.js';
import { liveMerchant, sumupLive } from './sumup-config.js';
import { money } from '../shared/catalog.js';
import { shopName, instagramUrl } from '../shared/brand.js';
import { deliveryEstimate } from '../shared/shipping.js';

const { RESEND_API_KEY: key, RESEND_FROM: from, PUBLIC_ORIGIN: origin } = process.env;
const configured = Boolean(key?.trim() && /^[a-z0-9._+-]+@celisajoyas\.com$/i.test(from || ''));
const enabled = sumupLive && configured && process.env.ORDER_EMAILS_ENABLED === '1';
export const mailStatus = { configured, enabled };

function salesRecipient() {
  const address = process.env.SALES_NOTIFY_TO?.trim();
  return /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address || '') ? address : null;
}

const titles = {
  paid: 'Pago confirmado', dispatched: 'Pedido en camino', delivered: 'Pedido entregado',
  declined: 'Pago rechazado', cancelled: 'Pedido cancelado', expired: 'Pedido vencido',
  returned: 'Solicitud de devolución recibida', refund: 'Reembolso confirmado'
};
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function saleNotice(order, salesTo) {
  const total = money(order.subtotal - order.discount + order.shipping_fee, 'CLP');
  return {
    from: shopName + ' <' + from + '>', to: [salesTo],
    subject: 'Nueva venta · ' + order.reference,
    text: [shopName, 'SumUp confirmó el pago del pedido ' + order.reference + '.',
      'Total pagado · ' + total + ' CLP', '', 'Ver pedidos · ' + origin + '/admin?seccion=pedidos'].join('\n')
  };
}

function message(order, event, value) {
  const amount = n => money(n, 'CLP');
  const parts = ['Pedido ' + order.reference];
  const delivery = JSON.parse(order.delivery || 'null');
  const title = titles[event];
  let retry;
  if (event === 'paid') {
    parts.push('Gracias por tu compra. Recibimos tu pago con SumUp.', '');
    for (const item of JSON.parse(order.lines)) parts.push(item.quantity + ' × ' + item.name + ' · ' + amount(item.quantity * item.price));
    if (order.discount) parts.push('Descuento · −' + amount(order.discount));
    parts.push(delivery?.method === 'pickup' ? 'Retiro en Colina. Coordinaremos la entrega contigo.'
      : delivery?.method === 'collect' ? 'Despacho por pagar al recibir' : 'Despacho · ' + amount(order.shipping_fee));
    parts.push('Total pagado · ' + amount(order.subtotal - order.discount + order.shipping_fee) + ' CLP');
    const estimate = deliveryEstimate(delivery?.method, delivery?.commune);
    if (estimate) parts.push('Plazo estimado desde la confirmación del pago · ' + estimate);
    if (order.terms) parts.push('', 'Condiciones de tu compra', '', order.terms);
  } else if (event === 'dispatched') {
    const dispatch = JSON.parse(order.dispatch);
    parts.push('Transportista · ' + dispatch.carrier, 'Seguimiento · ' + dispatch.tracking);
  } else if (event === 'declined') {
    parts.push('SumUp rechazó el último intento de pago.',
      'Revisa el estado de tu pedido. Si aún está pendiente y el enlace sigue vigente, puedes reintentar el pago desde allí.');
    retry = order.receipt ? origin + '/#pago=' + order.receipt : '[enlace privado de prueba]';
  } else if (event === 'expired' || event === 'cancelled') {
    parts.push(event === 'expired' ? 'Venció el plazo de pago y liberamos tu reserva.' : 'Cancelamos tu pedido y liberamos tu reserva.',
      'Si todavía quieres las piezas, puedes volver a pedirlas en la tienda según disponibilidad.');
  } else if (event === 'returned') {
    parts.push('Recibimos tu solicitud de devolución por ' + amount(value) + ' CLP.',
      'La revisaremos y te contactaremos para coordinar los próximos pasos. El reembolso está sujeto a revisión.');
  } else if (event === 'refund') {
    parts.push('SumUp confirmó un reembolso de ' + amount(value) + ' CLP.',
      'Total reembolsado de este pedido · ' + amount(order.refunded) + ' CLP',
      'El plazo para ver el abono en tu medio de pago depende de tu banco.');
  } else if (event === 'delivered') {
    parts.push('Registramos la entrega de tu pedido. Gracias por elegir ' + shopName + '.');
  }
  return {
    from: shopName + ' <' + from + '>', to: [order.email], subject: title + ' · ' + order.reference,
    text: [shopName, title, ...parts, ...(retry ? ['Revisar pedido y reintentar · ' + retry] : []),
      '', 'Tienda · ' + origin, 'Consultas por Instagram · ' + instagramUrl].join('\n'),
    html: `<div lang="es" style="background:#f5f8f2;padding:32px 16px;color:#173f32;font:16px/1.65 Arial,sans-serif">
      <div style="max-width:510px;margin:auto;background:white;padding:28px;border-top:5px solid #166c47">
        <a style="color:#166c47;letter-spacing:3px;text-decoration:none" href="${escape(origin)}">${shopName.toUpperCase()}</a>
        <h1 style="font:30px Georgia,serif">${title}</h1>
        <p>${parts.map(escape).join('<br>').replaceAll('\n', '<br>')}</p>
        ${retry ? `<p><a style="color:#166c47" href="${escape(retry)}">Revisar pedido y reintentar</a></p>` : ''}
        <p style="border-top:1px solid #d6ead8;padding-top:16px">¿Tienes dudas? <a style="color:#166c47" href="${instagramUrl}">Escríbenos en Instagram</a>.</p>
      </div></div>`
  };
}

export function previewMail(order, event, value) {
  const { subject, text } = message(order, event, value);
  return subject + '\n\n' + text + '\n\nSandbox · Simulación sin envío ni dinero real.';
}

export function omitDecline(id) {
  db.prepare(`UPDATE order_mail SET state='Omitido',payload=NULL
    WHERE order_id=? AND event='declined' AND state='Pendiente'`).run(id);
}

// Se registra junto al cambio de pedido. Nunca se envía durante la transacción de SQLite.
export function queueMail(id, event, value, requestId) {
  if (!enabled) return;
  const order = db.prepare(`SELECT o.*,s.state,s.declined,s.receipt,s.deadline,s.checkout_url,s.refunded
    FROM orders o JOIN sumup_payments s ON o.id=s.order_id
    WHERE o.id=? AND s.merchant=? AND o.currency='CLP'`).get(id, liveMerchant);
  if (!order || !Object.hasOwn(titles, event)) return;
  if (event === 'paid') order.terms = db.prepare('SELECT terms FROM order_conditions WHERE order_id=?').get(id)?.terms;
  const expected = { declined: 'Pendiente', expired: 'Vencido', cancelled: 'Cancelado' }[event] || 'Pagado';
  if (order.state !== expected) return;
  if (event === 'declined' && (!order.declined || !order.checkout_url || !(Date.parse(order.deadline) > Date.now()))) return;
  if (event === 'returned' && !db.prepare('SELECT 1 FROM order_returns WHERE id=? AND order_id=? AND amount=? AND closed IS NULL')
    .get(requestId, id, value)) return;
  if (event === 'refund' && !(Number.isSafeInteger(value) && value > 0 && value <= order.refunded)) return;
  if (event === 'dispatched' && (order.status !== 'Confirmado' || !JSON.parse(order.dispatch || 'null')?.tracking)) return;
  const now = Date.now();
  const enqueue = db.prepare(`INSERT INTO order_mail(order_id,event,payload,created,next_attempt) VALUES (?,?,?,?,?)
    ON CONFLICT(order_id,event) DO NOTHING`);
  const name = event === 'returned' ? 'returned/' + requestId : event === 'refund' ? 'refund/' + order.refunded : event;
  enqueue.run(id, name, JSON.stringify(message(order, event, value)), now, now);
  const salesTo = salesRecipient();
  if (event === 'paid' && salesTo) {
    enqueue.run(id, 'sale', JSON.stringify(saleNotice(order, salesTo)), now, now);
  }
}

export function mailHistory(id) {
  return db.prepare('SELECT event,state FROM order_mail WHERE order_id=? ORDER BY id').all(id)
    .map(row => ({ title: row.event === 'sale' ? 'Aviso de venta a la tienda' : titles[row.event.split('/')[0]], state: row.state }));
}

export async function deliverNext() {
  if (!enabled) return;
  const now = Date.now();
  const item = db.prepare(`UPDATE order_mail SET attempts=attempts+1,next_attempt=?
    WHERE id=(SELECT m.id FROM order_mail m JOIN sumup_payments s ON s.order_id=m.order_id
      WHERE m.state='Pendiente' AND m.next_attempt<=? AND s.merchant=?
      AND (m.event='declined' OR s.state=CASE m.event
        WHEN 'expired' THEN 'Vencido' WHEN 'cancelled' THEN 'Cancelado' ELSE 'Pagado' END)
      AND NOT EXISTS (SELECT 1 FROM order_mail earlier WHERE earlier.order_id=m.order_id
        AND earlier.event!='sale' AND m.event!='sale' AND earlier.state='Pendiente' AND earlier.id<m.id)
      ORDER BY m.next_attempt,m.id LIMIT 1) RETURNING *`).get(now + 60_000, now, liveMerchant);
  if (!item) return;
  if (item.event === 'declined') {
    const row = db.prepare('SELECT state,declined,deadline FROM sumup_payments WHERE order_id=?').get(item.order_id);
    if (!row.declined || row.state !== 'Pendiente' || !(Date.parse(row.deadline) > now)) {
      omitDecline(item.order_id);
      return;
    }
  }
  // Un cambio de destinatario no debe reenviar avisos pendientes a la dirección anterior.
  if (item.event === 'sale' && JSON.parse(item.payload).to[0] !== salesRecipient()) {
    db.prepare("UPDATE order_mail SET state='Revisar',payload=NULL WHERE id=?").run(item.id);
    return;
  }
  // Resend conserva la clave de idempotencia durante 24 horas.
  let retry = now - item.created < 23 * 3600000;
  if (retry) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
          'Idempotency-Key': 'celisa/' + item.order_id + '/' + item.event + '/' + item.created },
        body: item.payload
      });
      if (response.ok) {
        const { id } = await response.json();
        if (typeof id === 'string' && id) {
          db.prepare("UPDATE order_mail SET state='Aceptado por Resend',provider_id=?,payload=NULL WHERE id=?").run(id, item.id);
          return;
        }
      } else retry = [408,429].includes(response.status) || response.status >= 500;
    } catch { /* Un reintento usa exactamente el mismo mensaje y la misma clave. */ }
  }
  if (!retry || item.attempts >= 8) {
    db.prepare("UPDATE order_mail SET state='Revisar',payload=NULL WHERE id=?").run(item.id);
    console.warn('Revisar el correo del pedido', item.order_id, item.event);
    return;
  }
  db.prepare('UPDATE order_mail SET next_attempt=? WHERE id=?').run(now + 60_000 * 2 ** (item.attempts - 1), item.id);
}
