import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

test('SumUp solo en vista previa, con sesión administrativa y comercio Sandbox verificado', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'celisa-sumup-'));
  const merchant = 'MTEST001';
  const origin = 'https://tienda.example.test';
  const email = 'admin@example.test', password = randomUUID();
  Object.assign(process.env, {
    DATA_DIR: dir, DEMO_CATALOG: '1', ADMIN_EMAIL: email, ADMIN_PASSWORD: password, ADMIN_PASSWORD_HASH: '',
    PUBLIC_ORIGIN: origin, CURRENCY: 'CLP', STORE_PREVIEW: '1', FLOW_ENABLED: '0', RAILWAY_SERVICE_ID: '',
    SUMUP_ENV: 'sandbox', SUMUP_SANDBOX_ENABLED: '1', SUMUP_API_KEY: 'test-only', SUMUP_MERCHANT_CODE: merchant
  });
  const { app } = await import('../server/index.js');
  const { db } = await import('../server/db.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const request = globalThis.fetch;
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  let cookie = '';
  const post = (path, body = {}, from = origin) => request(base + path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', cookie, origin: from }
  });
  const get = async path => (await request(base + path, { headers: { cookie } })).json();
  const account = { merchant_code: merchant, default_currency: 'CLP', sandbox: true };
  let profile, payment;
  const id = randomUUID();
  const txId = randomUUID();
  const url = 'https://checkout.sumup.com/pay/' + id;
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (href, options) => {
    const endpoint = 'https://api.sumup.com';
    if (options.headers.Authorization !== 'Bearer test-only' || options.redirect !== 'error') return new Response(null, { status: 401 });
    if (options.method === 'GET' && href === endpoint + '/v1/merchants/' + merchant) return Response.json(profile);
    if (options.method === 'POST' && href === endpoint + '/v0.1/checkouts') {
      const body = JSON.parse(options.body);
      posts.push(body);
      payment = { ...body, id, hosted_checkout_url: url, status: 'PENDING' };
      return Response.json(payment);
    }
    if (options.method === 'GET' && href === endpoint + '/v0.1/checkouts/' + id) return Response.json(payment);
    if (options.method === 'GET' && href === endpoint + '/v2.1/merchants/' + merchant + '/transactions?transaction_code=TESTCODE') {
      return Response.json({ merchant_code: merchant, transaction_code: 'TESTCODE', currency: 'CLP', amount: 1341, id: txId, status: 'SUCCESSFUL' });
    }
    return new Response(null, { status: 404 });
  });

  const path = '/admin/sumup/checkouts';
  const basket = { delivery: { method: 'pickup' }, items: [{ id: 2, quantity: 1 }], code: 'CELISA10', expectedTotal: 134100, token: randomUUID() };
  const hook = '/sumup/webhook';
  const event = { id, event_type: 'CHECKOUT_STATUS_CHANGED', status: 'PAID' };
  assert.equal((await get('/catalog')).sumupSandbox, false);
  assert.equal((await post(path, basket)).status, 401);
  for (const action of ['returns','cancel']) assert.equal((await post('/admin/orders/1/sumup/' + action)).status, 401);
  assert.equal((await post('/orders', basket)).status, 403);
  assert.equal((await post(hook, event)).status, 404);
  const login = await post('/login', { email, password });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await get('/catalog')).sumupSandbox, true);
  for (const action of ['returns','cancel']) assert.equal((await post('/admin/orders/1/sumup/' + action)).status, 403);
  const before = await get('/admin');
  assert.equal((await post(path, basket, 'https://external.example.test')).status, 403);
  assert.equal((await post(path, { ...basket, expectedTotal: 100 })).status, 409);
  for (const change of [{ sandbox: false }, { sandbox: undefined }, { default_currency: 'EUR' }, { merchant_code: 'OTHER' }]) {
    profile = { ...account, ...change };
    assert.equal((await post(path, { ...basket, token: randomUUID() })).status, 403);
  }
  assert.equal(posts.length, 0);

  profile = account;
  const created = await post(path, basket);
  assert.equal(created.status, 201);
  const order = await created.json();
  assert.match(order.reference, /^CJ-TEST-/);
  assert.match(posts[0].description, /Celisa Joyas/);
  assert.equal(order.checkoutUrl, url);
  assert.equal(order.state, 'PENDING');
  assert.equal((await (await post(path, basket)).json()).reference, order.reference);
  assert.equal((await post(path, { ...basket, code: '' })).status, 409);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].amount, 1341);
  assert.equal(posts[0].currency, 'CLP');
  assert.equal(posts[0].merchant_code, merchant);
  assert.equal(posts[0].return_url, origin + '/api/sumup/webhook');
  assert.equal(posts[0].redirect_url, origin + '/admin?sumup=' + order.reference);
  assert.equal(posts[0].hosted_checkout.enabled, true);

  const refresh = path + '/' + order.reference + '/refresh';
  assert.equal((await post(hook, { id })).status, 400);
  assert.equal((await post(hook, event, 'https://sumup.com')).status, 200);
  assert.equal((await (await post(refresh)).json()).state, 'PENDING');
  const paid = { ...payment, status: 'PAID', transactions: [{ status: 'SUCCESSFUL', transaction_code: 'TESTCODE' }] };
  for (const change of [{ amount: 1 }, { currency: 'USD' }, { id: randomUUID() }, { merchant_code: 'OTHER' }, { checkout_reference: 'OTHER' }]) {
    payment = { ...paid, ...change };
    assert.equal((await post(hook, event)).status, 502);
    assert.equal((await get('/admin')).sandboxOrders.find(o => o.reference === order.reference).state, 'PENDING');
  }
  payment = paid;
  assert.equal((await post(hook, event)).status, 200);
  assert.equal((await post(hook, event)).status, 200);
  const result = await (await post(refresh)).json();
  assert.equal(result.state, 'PAID');
  assert.equal(result.checkoutUrl, null);
  assert.equal(result.transactionCode, 'TESTCODE');
  assert.ok(result.notifiedAt && result.verifiedAt);
  const after = await get('/admin');
  for (const field of ['orders', 'products', 'coupons']) assert.deepEqual(after[field], before[field]);
  for (const [name, value] of Object.entries({
    STORE_PREVIEW: '0', FLOW_ENABLED: '1', SUMUP_ENV: 'production', SUMUP_SANDBOX_ENABLED: '0',
    PUBLIC_ORIGIN: 'http://unsafe.example.test', CURRENCY: 'USD', SUMUP_API_KEY: ''
  })) {
    const saved = process.env[name];
    process.env[name] = value;
    const isolated = await import('../server/sumup.js?disabled=' + name);
    assert.equal(isolated.sandboxEnabled, false);
    await assert.rejects(isolated.createSandboxOrder(basket), { status: 403 });
    process.env[name] = saved;
  }
  assert.equal(posts.length, 1);
});
