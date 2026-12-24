import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'cj-mail-'));
Object.assign(process.env, {
  DATA_DIR: dir, DEMO_CATALOG: '1', RAILWAY_SERVICE_ID: '', CURRENCY: 'CLP', FLOW_ENABLED: '0',
  PUBLIC_ORIGIN: 'https://celisajoyas.com', STORE_PREVIEW: '0', SUMUP_ENV: 'production',
  SUMUP_LIVE_ENABLED: '1', SUMUP_LIVE_API_KEY: 'mock', SUMUP_LIVE_MERCHANT_CODE: 'MSTORE01',
  SUMUP_API_KEY: 'other', SUMUP_MERCHANT_CODE: 'MSTORE02', SUMUP_SANDBOX_ENABLED: '0',
  RESEND_API_KEY: 'test-only', RESEND_FROM: 'pedidos@celisajoyas.com', ORDER_EMAILS_ENABLED: '1', SALES_NOTIFY_TO: ''
});
const { db } = await import('../server/db.js');
const { deliverNext, mailStatus, mailHistory } = await import('../server/mail.js');
const { order, settleSumup, setOrderStatus } = await import('../server/commerce.js');
const { saveOrderDispatch } = await import('../server/shipping.js');
test.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const basket = () => ({ name: 'Prueba', email: 'test@example.test', token: randomUUID(), paymentMethod: 'sumup',
  items: [{ id: 1, quantity: 1 }], code: 'CELISA10', expectedTotal: 446100,
  delivery: { method: 'home', commune: '13101', address: 'Calle de Prueba', recipient: 'Prueba', phone: '+56 9 1234 5678' } });

test('solo se notifican pedidos pagados, con datos mínimos y reintentos sin duplicar', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options });
    if (calls.length === 1) throw new Error('sin conexión');
    return Response.json({id:randomUUID()});
  });
  assert.equal(mailStatus.enabled, true);
  const { id } = order(basket());
  await deliverNext();
  assert.equal(calls.length, 0);
  settleSumup(id, 'Pagado', 'TEST-CODE');
  settleSumup(id, 'Pagado', 'TEST-CODE');
  assert.equal(mailHistory(id).length, 1);
  await deliverNext();
  assert.equal(mailHistory(id)[0].state, 'Pendiente');
  saveOrderDispatch(id, { carrier: 'Transporte', tracking: '' });
  assert.equal(mailHistory(id).length, 1);
  saveOrderDispatch(id, { carrier: 'Transporte <prueba>', tracking: '1234' });
  saveOrderDispatch(id, { carrier: 'Transporte <prueba>', tracking: '1234' });
  setOrderStatus(id, 'Entregado');
  await deliverNext();
  assert.equal(calls.length, 1);
  db.prepare('UPDATE order_mail SET next_attempt=0 WHERE order_id=?').run(id);
  for (let i=0; i<5; i++) await deliverNext();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(new Set(calls.map(c=>c.headers['Idempotency-Key'])).size, 3);
  assert.ok(calls.every(c=>c.url==='https://api.resend.com/emails' && c.headers.Authorization==='Bearer test-only'));
  const receipt = JSON.parse(calls[0].body);
  assert.deepEqual(receipt.to, ['test@example.test']);
  assert.equal(receipt.from, 'Celisa Joyas <pedidos@celisajoyas.com>');
  assert.match(receipt.text, /4\.461 CLP/);
  assert.doesNotMatch(receipt.text, /Calle de Prueba|TEST-CODE|1234 5678/);
  assert.match(JSON.parse(calls[2].body).html,/Transporte &lt;prueba&gt;/);
  assert.match(JSON.parse(calls[3].body).subject,/Pedido entregado/);
  assert.deepEqual(mailHistory(id).map(m=>m.state),Array(3).fill('Aceptado por Resend'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_mail WHERE payload IS NOT NULL').get().n,0);
});

test('un rechazo definitivo o una clave de reintento vencida requieren revisión y no anulan el pago', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(null, { status: 403 }); });
  const a = order(basket()), b = order(basket()), c = order(basket());
  settleSumup(a.id,'Vencido');
  settleSumup(b.id,'Pagado','TEST-B');
  settleSumup(c.id,'Pagado','TEST-C');
  db.prepare('UPDATE order_mail SET created=0 WHERE order_id=?').run(c.id);
  for (let i = 0; i < 4; i++) await deliverNext();
  assert.equal(calls,1);
  assert.equal(mailHistory(a.id).length,0);
  for (const x of [b,c]) {
    assert.equal(mailHistory(x.id)[0].state,'Revisar');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(x.id).status,'Confirmado');
  }
});

test('una venta verificada avisa a la tienda sin compartir los datos de las partes ni bloquear sus correos', async t => {
  process.env.SALES_NOTIFY_TO = 'ventas@example.test';
  t.after(() => { process.env.SALES_NOTIFY_TO = ''; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body));
    if (calls.length < 3) return new Response(null, { status: 503 });
    return Response.json({ id: randomUUID() });
  });
  const { id } = order(basket());
  assert.equal(mailHistory(id).length, 0);
  settleSumup(id, 'Pagado', 'MOCK-SALE');
  settleSumup(id, 'Pagado', 'MOCK-SALE');
  await deliverNext(); // El comprador está pendiente de reintento.
  await deliverNext(); // El aviso interno sigue su propia cola.
  assert.equal(calls.length, 2);
  const [customer, sale] = calls;
  assert.deepEqual(customer.to, ['test@example.test']);
  assert.doesNotMatch(JSON.stringify(customer), /ventas@example|seccion=pedidos/);
  assert.deepEqual(sale.to, ['ventas@example.test']);
  assert.match(sale.subject, /Nueva venta · CJ-/);
  assert.match(sale.text, /4\.461 CLP/);
  assert.match(sale.text, /https:\/\/celisajoyas\.com\/admin\?seccion=pedidos/);
  assert.doesNotMatch(JSON.stringify(sale), /test@example|Prueba|1234 5678|MOCK-SALE|#pago=/);
  db.prepare("UPDATE order_mail SET next_attempt=0 WHERE order_id=? AND event='paid'").run(id);
  await deliverNext();
  saveOrderDispatch(id, { carrier: 'Transporte', tracking: '1234' });
  setOrderStatus(id, 'Entregado');
  await deliverNext();
  await deliverNext();
  assert.deepEqual(calls.slice(2).map(x => x.to[0]), Array(3).fill('test@example.test'));
  db.prepare("UPDATE order_mail SET next_attempt=0 WHERE order_id=? AND event='sale'").run(id);
  await deliverNext();
  assert.deepEqual(calls[5], sale);
  assert.deepEqual(mailHistory(id).map(m => m.state), Array(4).fill('Aceptado por Resend'));
});

test('cambiar el correo de ventas evita enviar avisos pendientes al destino antiguo o al nuevo', async t => {
  process.env.SALES_NOTIFY_TO = 'anterior@example.test';
  t.after(() => { process.env.SALES_NOTIFY_TO = ''; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(JSON.parse(options.body).to);
    return Response.json({ id: randomUUID() });
  });
  const { id } = order(basket());
  settleSumup(id, 'Pagado', 'MOCK-SALE-2');
  process.env.SALES_NOTIFY_TO = 'nuevo@example.test';
  await deliverNext();
  await deliverNext();
  assert.deepEqual(calls, [['test@example.test']]);
  assert.deepEqual(mailHistory(id)[1], { title: 'Aviso de venta a la tienda', state: 'Revisar' });
});
