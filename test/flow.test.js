import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const dir = mkdtempSync(join(tmpdir(), 'sultana-test-'));
delete process.env.RAILWAY_SERVICE_ID;
delete process.env.RAILWAY_VOLUME_MOUNT_PATH;
delete process.env.ADMIN_PASSWORD_HASH;
delete process.env.STORE_PREVIEW;
Object.assign(process.env, {
  DATA_DIR: dir, DEMO_CATALOG: '1', CURRENCY: 'CLP', FLOW_ENV: 'sandbox', FLOW_ENABLED: '1',
  FLOW_API_KEY: 'test-key', FLOW_SECRET_KEY: 'test-secret', PUBLIC_ORIGIN: 'https://tienda.example',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-only'
});
const { app } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const { adminData, quote, setOrderStatus, saveOffer } = await import('../server/commerce.js');
const { placeOrder, adminLink, refreshPayment, reconcile, receipt } = await import('../server/payments.js');
const { checkCredentials } = await import('../server/flow.js');

const originalFetch = globalThis.fetch;
const orders = new Map();
let createMode, lastForm, server, base;
const requests = [];
before(async () => {
  globalThis.fetch = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://sandbox.flow.cl');
    const params = Object.fromEntries(options.body || target.searchParams);
    const { s, ...fields } = params;
    const sorted = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1);
    const signature = createHmac('sha256', 'test-secret').update(sorted.flat().join('')).digest('hex');
    assert.equal(s, signature);
    assert.equal(fields.apiKey, 'test-key');
    requests.push(target.pathname);
    switch (target.pathname) {
      case '/api/payment/getTransactions':
        assert.equal(options.method, 'GET');
        return Response.json({ data: [] });
      case '/api/payment/create': {
        lastForm = fields;
        assert.equal(options.method, 'POST');
        assert.ok(options.body instanceof URLSearchParams);
        if (createMode === 'denied') return Response.json({ code: 114 }, { status: 401 });
        const flowOrder = orders.size + 1;
        const token = 'token-' + flowOrder;
        const { commerceOrder, amount, currency } = fields;
        orders.set(token, { commerceOrder, amount, currency, flowOrder, status: 1 });
        if (createMode === 'interrupted') throw new Error('conexión interrumpida');
        const url = createMode === 'unexpected' ? 'https://flow.cl.example.invalid/' : 'https://sandbox.flow.cl/pay';
        return Response.json({ flowOrder, token, url });
      }
      case '/api/payment/getStatus':
        return Response.json(orders.get(fields.token));
      case '/api/payment/getStatusByCommerceId':
        return Response.json([...orders.values()].find(o => o.commerceOrder === fields.commerceId));
      default:
        throw new Error('Ruta inesperada');
    }
  };
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(() => {
  server?.close();
  globalThis.fetch = originalFetch;
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function input() {
  return {
    name: 'Prueba', email: 'prueba@example.test', token: randomUUID(), delivery: { method: 'pickup' }, items: [{ id: 1, quantity: 1 }],
    code: 'ISABELLA10', expectedTotal: 134100, paymentMethod: 'flow'
  };
}
const stock = () => db.prepare('SELECT stock FROM products WHERE id = 1').get().stock;
const uses = () => db.prepare('SELECT uses FROM coupons WHERE id = 1').get().uses;
const latest = () => adminData().orders[0];
const tokenOf = order => new URL(order.checkoutUrl).searchParams.get('token');
const post = (path, body, headers = {}) => originalFetch(base + path, { method: 'POST', body, headers, redirect: 'manual' });
const notify = (token, page = 'confirm') => post('/flow/' + page, new URLSearchParams({ token, status: '2' }),
  { origin: 'https://sandbox.flow.cl', 'sec-fetch-site': 'cross-site' });

test('Flow requiere activación y origen HTTPS público, y la clave se valida con una lectura', async () => {
  for (const [key, value] of [['FLOW_ENABLED', '0'], ['CURRENCY', 'MXN'], ['PUBLIC_ORIGIN', 'https://127.0.0.1'],
    ['PUBLIC_ORIGIN', 'http://tienda.example'], ['FLOW_ENV', 'otro'], ['FLOW_SECRET_KEY', '']]) {
    const saved = process.env[key];
    process.env[key] = value;
    const flow = await import('../server/flow.js?' + randomUUID());
    process.env[key] = saved;
    assert.equal(flow.enabled, false);
  }
  await checkCredentials();
  assert.deepEqual(requests, ['/api/payment/getTransactions']);
});

test('CLP exige pesos enteros y el servidor comprueba el importe antes de reservar', async () => {
  const initial = stock();
  assert.throws(() => saveOffer(null, { productId: 1, price: 12345 }), /enteros/);
  db.prepare('UPDATE products SET price = 149500 WHERE id = 1').run();
  assert.equal(quote(input()).discount, 15000);
  db.prepare('UPDATE products SET price = 149000 WHERE id = 1').run();
  await assert.rejects(placeOrder({ ...input(), expectedTotal: 1 }), /total cambió/);
  assert.equal(stock(), initial);
  assert.equal(uses(), 0);
});

test('una solicitud repetida solo reserva y cobra una vez, el retorno pendiente no confirma por sí mismo', async () => {
  const body = input();
  const initial = stock();
  const submit = () => post('/orders', JSON.stringify(body), { 'content-type': 'application/json' }).then(r => r.json());
  const [first, retry] = await Promise.all([submit(), submit()]);
  assert.deepEqual(retry, first);
  assert.equal(orders.size, 1);
  assert.equal(first.total, 134100);
  assert.equal(lastForm.amount, '1341');
  assert.equal(lastForm.currency, 'CLP');
  assert.equal(lastForm.urlConfirmation, 'https://tienda.example/api/flow/confirm');
  assert.equal(lastForm.urlReturn, 'https://tienda.example/api/flow/return');
  assert.equal(stock(), initial - 1);
  assert.equal(uses(), 1);
  const token = tokenOf(first);
  const back = await notify(token, 'return');
  assert.equal(back.status, 303);
  assert.equal(back.headers.get('location'), '/#pago=' + first.receipt);
  assert.equal(latest().status, 'Pendiente');
  assert.throws(() => setOrderStatus(latest().id, 'Confirmado'), /Flow/);
  orders.get(token).status = 2;
  assert.equal((await notify(token)).status, 200);
  assert.equal((await notify(token)).status, 200);
  assert.equal(latest().status, 'Confirmado');
  const proof = await post('/flow/receipt', JSON.stringify({ receipt: first.receipt }), { 'content-type': 'application/json' });
  assert.deepEqual(await proof.json(), { reference: first.reference, total: 134100, currency: 'CLP', state: 'Pagado' });
  assert.equal(JSON.stringify(adminData()).includes(token), false);
  assert.equal(JSON.stringify(adminData()).includes(body.token), false);
  assert.throws(() => setOrderStatus(latest().id, 'Cancelado'), /Flow/);
  setOrderStatus(latest().id, 'Entregado');
  assert.equal(latest().status, 'Entregado');
});

test('una notificación inválida no cambia el pedido y los demás POST siguen protegidos', async () => {
  const result = await placeOrder(input());
  const token = tokenOf(result);
  assert.equal((await notify('desconocido')).status, 404);
  assert.equal((await post('/orders', '{}', { origin: 'https://sandbox.flow.cl' })).status, 403);
  assert.equal((await post('/admin/orders/1/flow')).status, 401);
  const record = orders.get(token);
  for (const invalid of [{ amount: 1 }, { currency: 'USD' }, { flowOrder: 100 }, { commerceOrder: 'otra' }, { status: 6 }]) {
    orders.set(token, { ...record, status: 2, ...invalid });
    assert.equal((await notify(token)).status, 502);
    assert.equal(receipt(result.receipt).state, 'Pendiente');
  }
  orders.set(token, { ...record, status: 4 });
  await refreshPayment(latest().id);
});

test('un rechazo o anulación libera las unidades y el cupón una sola vez', async () => {
  const initial = stock(), used = uses();
  for (const status of [3, 4]) {
    const result = await placeOrder(input());
    const token = tokenOf(result);
    orders.get(token).status = status;
    await Promise.all([notify(token), notify(token), notify(token, 'return')]);
    assert.equal(latest().status, 'Cancelado');
    assert.equal(stock(), initial);
    assert.equal(uses(), used);
  }
});

test('un 401 revierte la reserva del checkout y conserva un pedido manual', async () => {
  const initial = stock();
  createMode = 'denied';
  assert.equal((await placeOrder(input())).state, 'No iniciado');
  assert.equal(stock(), initial);
  await placeOrder({ ...input(), paymentMethod: 'manual' });
  const id = latest().id;
  await assert.rejects(adminLink(id), /Flow no aceptó/);
  assert.equal(latest().payment_state, null);
  assert.equal(stock(), initial - 1);
  createMode = null;
  const link = await adminLink(id);
  assert.equal((await adminLink(id)).checkoutUrl, link.checkoutUrl);
  assert.equal(stock(), initial - 1);
  orders.get(tokenOf(link)).status = 4;
  await refreshPayment(id);
  assert.equal(stock(), initial);
});

test('si se pierde la respuesta o la URL es ajena a Flow se concilia por referencia sin duplicar', async () => {
  for (const mode of ['interrupted', 'unexpected']) {
    createMode = mode;
    const body = input();
    const result = await placeOrder(body);
    assert.equal(result.checkoutUrl, null);
    assert.equal(result.state, 'Pendiente');
    assert.deepEqual(await placeOrder(body), result);
    const payment = [...orders.values()].find(o => o.commerceOrder === result.reference);
    payment.status = 2;
    db.prepare('UPDATE flow_payments SET checked_at = 0 WHERE order_id = ?').run(latest().id);
    await reconcile();
    assert.equal(receipt(result.receipt).state, 'Pagado');
  }
  createMode = null;
});
