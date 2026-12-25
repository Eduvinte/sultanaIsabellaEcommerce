import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'cj-checkout-'));
const merchant = 'MSTORE01', origin = 'https://tienda.example.test';
const config = {
  DATA_DIR: dir, DEMO_CATALOG: '1', RAILWAY_SERVICE_ID: '', PUBLIC_ORIGIN: origin, CURRENCY: 'CLP',
  STORE_PREVIEW: '0', FLOW_ENABLED: '0', SUMUP_ENV: 'production', SUMUP_SANDBOX_ENABLED: '0',
  SUMUP_LIVE_ENABLED: '1', SUMUP_LIVE_API_KEY: 'mock', SUMUP_LIVE_MERCHANT_CODE: merchant,
  SELLER_PUBLIC: '1', SELLER_NAME: 'Tienda de prueba', SELLER_RUT: 'RUT-DE-PRUEBA', SELLER_ADDRESS: 'Dirección ficticia',
  SUMUP_API_KEY: 'other-mock', SUMUP_MERCHANT_CODE: 'MTEST001'
};
Object.assign(process.env, config);
const { liveReady } = await import('../server/sumup-config.js');
const { db } = await import('../server/db.js');
const { adminData, setOrderStatus, catalog, purchaseInfo } = await import('../server/commerce.js');
const { placeOrder, adminLink } = await import('../server/payments.js');
const { liveWebhook, liveReceipt, reconcileLive, refreshLive } = await import('../server/sumup-live.js');
test.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

function basket() {
  return { name: 'Prueba', email: 'test@example.test', token: randomUUID(), paymentMethod: 'sumup',
    acceptedTerms: catalog().termsVersion,
    items: [{ id: 1, quantity: 1 }], code: 'CELISA10', expectedTotal: 446100,
    delivery: { method: 'home', commune: '13101', address: 'Test 123', recipient: 'Prueba', phone: '+56 9 1234 5678' } };
}
const stock = () => adminData().products[0].stock;
const uses = () => adminData().coupons[0].uses;
const latest = () => adminData().orders[0];
function mock(t) {
  const id = randomUUID(), tx = randomUUID();
  const data = {
    event: { event_type: 'CHECKOUT_STATUS_CHANGED', id, status: 'PAID' },
    merchant: { merchant_code: merchant, default_currency: 'CLP', country: 'CL' },
    transaction: { id: tx, transaction_code: 'MOCKTX', merchant_code: merchant, amount: 4461, currency: 'CLP', status: 'SUCCESSFUL' },
    posts: [], url: 'https://checkout.sumup.com/pay/' + id
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const endpoint = 'https://api.sumup.com';
    if (options.headers.Authorization !== 'Bearer mock' || options.redirect !== 'error') return new Response(null, { status: 401 });
    if (url === endpoint + '/v1/merchants/' + merchant) return Response.json(data.merchant);
    if (url === endpoint + '/v0.1/checkouts' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      data.posts.push(body);
      data.checkout = { ...body, id, hosted_checkout_url: data.url, status: 'PENDING' };
      if (data.lost) throw new Error('Sin red');
      if (data.denied) return new Response(null, {status: 403});
      return Response.json(data.checkout);
    }
    if (url === endpoint + '/v0.1/checkouts/' + id) return Response.json(data.checkout);
    if (url === endpoint + '/v0.1/checkouts?checkout_reference=' + data.checkout.checkout_reference) return Response.json([data.checkout]);
    if (url === endpoint + '/v2.1/merchants/' + merchant + '/transactions?transaction_code=MOCKTX') return Response.json(data.transaction);
    return new Response(null, { status: 404 });
  });
  return data;
}

test('sin identificación pública completa o aceptación actual no se reserva ni se solicita un cobro', async t => {
  const data = mock(t), initial = stock(), previous = uses(), cart = basket();
  const total = adminData().orders.length;
  t.after(() => Object.assign(process.env, config));
  for (const key of ['SELLER_PUBLIC', 'SELLER_NAME', 'SELLER_ADDRESS', 'SELLER_RUT']) {
    delete process.env[key];
    assert.equal(catalog().preview, true);
    assert.equal(catalog().sumupLive, false);
    assert.equal(adminData().preview, true);
    assert.doesNotMatch(JSON.stringify(purchaseInfo()), /Tienda de prueba|RUT-DE-PRUEBA|Dirección ficticia/);
    await assert.rejects(placeOrder(cart), { status: 403 });
    process.env[key] = config[key];
  }
  assert.equal(purchaseInfo().version, cart.acceptedTerms);
  await assert.rejects(placeOrder({ ...cart, acceptedTerms: undefined }), { status: 409 });
  process.env.SELLER_ADDRESS = 'Otra dirección';
  await assert.rejects(placeOrder(cart), { status: 409 });
  assert.equal(data.posts.length, 0);
  assert.equal(adminData().orders.length, total);
  assert.equal(stock(), initial);
  assert.equal(uses(), previous);
});

test('SumUp exige activación explícita, HTTPS, CLP y separación de credenciales', async t => {
  assert.equal(catalog().sumupLive, true);
  for (const change of [{ STORE_PREVIEW: '1' }, { STORE_PREVIEW: undefined }, { SUMUP_ENV: 'sandbox' },
    { SUMUP_LIVE_ENABLED: '0' }, { SUMUP_SANDBOX_ENABLED: '1' }, { CURRENCY: 'USD' }, { FLOW_ENABLED: '1' },
    { PUBLIC_ORIGIN: 'http://tienda.test' }, { PUBLIC_ORIGIN: 'https://localhost' }, { SUMUP_LIVE_API_KEY: '' },
    { SUMUP_LIVE_API_KEY: config.SUMUP_API_KEY }, { SUMUP_LIVE_MERCHANT_CODE: config.SUMUP_MERCHANT_CODE }]) {
    assert.equal(liveReady({ ...config, ...change }), false);
  }
  const data = mock(t), initial = stock(), previous = uses();
  for (const paymentMethod of ['manual', 'flow', undefined]) await assert.rejects(placeOrder({ ...basket(), paymentMethod }));
  await assert.rejects(placeOrder({ ...basket(), expectedTotal: 134100 }));
  for (const change of [{ sandbox: true }, { country: 'ES' }, { merchant_code: 'OTHER' }, { default_currency: 'USD' }]) {
    const profile = data.merchant;
    data.merchant = { ...profile, ...change };
    assert.equal((await placeOrder(basket())).state, 'No iniciado');
    data.merchant = profile;
  }
  assert.equal(data.posts.length, 0);
  data.denied = true;
  assert.equal((await placeOrder(basket())).state, 'No iniciado');
  assert.equal(stock(), initial);
  assert.equal(uses(), previous);
});

test('compra con despacho y cupón, doble clic, verificación del aviso y entrega', async t => {
  const data = mock(t), initial = stock(), cart = basket();
  const [a, b] = await Promise.all([placeOrder(cart), placeOrder(cart)]);
  assert.deepEqual(a, b);
  assert.match(a.reference, /^CJ-[0-9A-F]{12}$/);
  assert.equal(a.checkoutUrl, data.url);
  assert.equal(data.posts.length, 1);
  const [request] = data.posts;
  assert.equal(request.amount, 4461);
  assert.equal(request.currency, 'CLP');
  assert.equal(request.description, 'Celisa Joyas ' + a.reference);
  assert.equal(request.redirect_url, origin + '/#pago=' + a.receipt);
  assert.equal(request.return_url, origin + '/api/sumup/live/webhook');
  assert.ok(!JSON.stringify(request).includes(cart.email));
  assert.equal(stock(), initial - 1);
  assert.equal(latest().shipping_fee, 312000);
  const id = latest().id;
  await assert.rejects(placeOrder({ ...cart, email: 'another@example.test' }), { status: 409 });
  assert.throws(() => setOrderStatus(id, 'Confirmado'), { status: 409 });
  await assert.rejects(adminLink(id), { status: 409 });
  await assert.rejects(liveReceipt('other'), {status: 400});
  await assert.rejects(liveWebhook({ ...data.event, id: randomUUID() }), {status: 404});
  await liveWebhook(data.event);
  assert.equal(latest().status, 'Pendiente');
  const paid = { ...data.checkout, status: 'PAID', transactions: [{ id: data.transaction.id, status: 'SUCCESSFUL', transaction_code: 'MOCKTX' }] };
  for (const change of [{ amount: 1 }, { currency: 'USD' }, { id: randomUUID() }, { merchant_code: 'OTHER' }, { checkout_reference: 'OTHER' }]) {
    data.checkout = { ...paid, ...change };
    await assert.rejects(liveWebhook(data.event));
  }
  data.checkout = paid;
  const good = data.transaction;
  for (const change of [{ id: randomUUID() }, { amount: 1 }, { status: 'FAILED' }, { refunded_amount: 100 }, { simple_status: 'CHARGEBACK' }]) {
    data.transaction = { ...good, ...change };
    await assert.rejects(liveWebhook(data.event));
  }
  assert.equal(latest().status, 'Pendiente');
  data.transaction = good;
  await Promise.all([liveWebhook(data.event), liveWebhook(data.event)]);
  assert.equal((await liveReceipt(a.receipt)).state, 'Pagado');
  assert.equal((await placeOrder(cart)).checkoutUrl, null);
  assert.equal(latest().status, 'Confirmado');
  assert.equal(latest().sumup_code, 'MOCKTX');
  assert.throws(() => setOrderStatus(id, 'Cancelado'));
  setOrderStatus(id, 'Entregado');
  assert.equal(latest().status, 'Entregado');
  assert.equal(stock(), initial - 1);
});

test('una respuesta perdida se recupera por referencia y un vencimiento repone una sola vez', async t => {
  const data = mock(t), initial = stock(), previous = uses(), cart = basket();
  data.lost = true;
  const a = await placeOrder(cart);
  assert.equal(a.checkoutUrl, null);
  assert.equal(a.state, 'Pendiente');
  assert.deepEqual(await placeOrder(cart), a);
  const id = latest().id;
  db.prepare('UPDATE sumup_payments SET checked_at=0 WHERE order_id=?').run(id);
  await reconcileLive();
  assert.equal((await liveReceipt(a.receipt)).checkoutUrl, data.url);
  data.checkout.status = 'FAILED';
  assert.equal((await refreshLive(id)).state, 'Pendiente');
  assert.equal(stock(), initial - 1);
  data.checkout.status = 'EXPIRED';
  await liveWebhook(data.event);
  await liveWebhook(data.event);
  assert.equal(latest().status, 'Cancelado');
  assert.equal((await liveReceipt(a.receipt)).checkoutUrl, null);
  assert.equal(data.posts.length, 1);
  assert.equal(stock(), initial);
  assert.equal(uses(), previous);
});
