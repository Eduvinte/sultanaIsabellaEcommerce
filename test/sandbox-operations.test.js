import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineRefund } from '../shared/sandbox.js';

const dir = mkdtempSync(join(tmpdir(), 'cj-sandbox-'));
const merchant = 'MTEST001';
Object.assign(process.env, {
  DATA_DIR: dir, DEMO_CATALOG: '1', RAILWAY_SERVICE_ID: '', CURRENCY: 'CLP', STORE_PREVIEW: '1',
  PUBLIC_ORIGIN: 'https://example.test', SUMUP_ENV: 'sandbox', SUMUP_SANDBOX_ENABLED: '1',
  SUMUP_API_KEY: 'test', SUMUP_MERCHANT_CODE: merchant, FLOW_ENABLED: '0',
  ORDER_EMAILS_ENABLED: '1', RESEND_API_KEY: 'mock', RESEND_FROM: 'pedidos@celisajoyas.com'
});
const { db } = await import('../server/db.js');
const { createSandboxOrder, refreshSandboxOrder, sandboxAction, reconcileSandbox, sumupWebhook } = await import('../server/sumup.js');
const { allocations, history, read, details } = await import('../server/sandbox-ledger.js');
const { shippingSettings, saveShippingSettings } = await import('../server/shipping.js');
const destination = { method: 'home', commune: '13101', recipient: 'Prueba', address: 'Dirección de prueba 12', phone: '+56912345678' };
const { adminData } = await import('../server/commerce.js');
const before = adminData();
test.afterEach(() => db.prepare("DELETE FROM settings WHERE key='shipping_clp'").run());
test.beforeEach(() => {
  db.exec('DELETE FROM sumup_activity; DELETE FROM sumup_returns; DELETE FROM sumup_operations; DELETE FROM sumup_sandbox_orders;');
});
test.after(() => {
  try { assert.deepEqual(adminData(), before); }
  finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

function provider(t) {
  const fixture = { payments: [], refunds: [], verified: true };
  const map = new Map();
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(new URL(url).origin, 'https://api.sumup.com');
    const { pathname, searchParams } = new URL(url);
    const id = pathname.split('/').at(-1);
    if (pathname === '/v1/merchants/' + merchant) return Response.json({
      merchant_code: merchant, sandbox: fixture.verified, default_currency: 'CLP'
    });
    if (opts.method === 'POST' && pathname === '/v0.1/checkouts') {
      const body = JSON.parse(opts.body);
      const key = randomUUID();
      const co = { ...body, id: key, status: 'PENDING', hosted_checkout_url: 'https://checkout.sumup.com/pay/' + key };
      map.set(key, co);
      fixture.payments.push(co);
      fixture.co = co;
      if (fixture.lost) throw new Error('offline');
      return Response.json(co);
    }
    if (pathname === '/v0.1/checkouts') {
      return Response.json(fixture.payments.filter(x => x.checkout_reference === searchParams.get('checkout_reference')));
    }
    if (pathname.startsWith('/v0.1/checkouts/')) {
      if (fixture.offline) throw new Error('offline');
      if (opts.method === 'DELETE') map.get(id).status = 'EXPIRED';
      return Response.json(map.get(id));
    }
    if (id === 'transactions' && searchParams.get('transaction_code') === fixture.tx.transaction_code) {
      return Response.json(fixture.tx);
    }
    if (opts.method === 'POST' && pathname === '/v1.0/merchants/' + merchant + '/payments/' + fixture.tx.id + '/refunds') {
      const data = JSON.parse(opts.body);
      fixture.refunds.push(data);
      if (fixture.reject) return new Response(null, { status: 422 });
      fixture.tx.events.push({ type: 'REFUND', status: 'REFUNDED', amount: data.amount ?? fixture.tx.amount });
      if (fixture.timeout) throw new Error('timeout');
      return new Response(null, { status: 201 });
    }
    throw new Error('Unexpected request');
  });
  fixture.pay = () => {
    const id = randomUUID();
    const code = 'TX' + id.slice(0,8);
    fixture.co.status = 'PAID';
    fixture.co.transactions = [{ id, transaction_code: code, status: 'SUCCESSFUL' }];
    fixture.tx = { id, transaction_code: code, status: 'SUCCESSFUL', simple_status: 'SUCCESSFUL', events: [],
      currency: 'CLP', merchant_code: merchant, amount: fixture.co.amount,
      links: [{ rel: 'refund', min_amount: 1, max_amount: fixture.co.amount }] };
  };
  return fixture;
}
const basket = () => ({ delivery: { method: 'pickup' }, items: [{ id: 2, quantity: 2 }], code: 'CELISA10', token: randomUUID(), expectedTotal: 268200 });
const start = async () => (await createSandboxOrder(basket())).reference;
const action = (ref, action, body = {}) => sandboxAction(ref, { ...body, action });
const request = (ref, id, amount = 268200, more = {}) => action(ref, 'request', { id, amount, reason: 'Prueba local', ...more });
const due = ref => db.prepare('UPDATE sumup_operations SET next_check=0 WHERE reference=?').run(ref);
const view = ref => details(read(ref));
const previews = (ref, title) => history(ref).filter(e => e.mail?.startsWith(title + ' · ' + ref));

test('un aviso perdido se recupera aunque no vuelva el comprador, se reintenta un rechazo y se libera al vencer', async t => {
  const api = provider(t);
  const ref = await start();
  assert.equal(allocations().stock.get(2), 2);
  api.co.status = 'FAILED';
  api.co.transactions = [{ status: 'FAILED', return_code: 'DECLINED' }];
  due(ref);
  await reconcileSandbox();
  assert.equal(view(ref).state, 'FAILED');
  assert.equal(view(ref).inventory, 'RELEASED');
  assert.equal(view(ref).attempts[0].reason, 'DECLINED');
  const [notice] = previews(ref, 'Pago rechazado');
  assert.match(notice.mail, /Revisar pedido y reintentar/);
  assert.doesNotMatch(notice.mail, /DECLINED|checkout.sumup|#pago=/);
  assert.equal((await action(ref, 'retry')).checkoutUrl, api.co.hosted_checkout_url);
  assert.equal(api.payments.length, 1);
  assert.equal(view(ref).inventory, 'RESERVED');
  api.co.status = 'EXPIRED';
  assert.equal((await refreshSandboxOrder(ref)).inventory, 'RELEASED');
  assert.equal(previews(ref, 'Pago rechazado').length, 1);
  assert.equal(previews(ref, 'Pedido vencido').length, 1);
  const retry = await action(ref, 'retry', { token: randomUUID() });
  assert.equal(retry.parent, ref);
  assert.equal((await action(ref, 'retry', { token: randomUUID() })).reference, retry.reference);
  assert.equal(api.payments.length, 2);
  assert.equal((await action(retry.reference,'cancel')).state, 'CANCELLED');
  assert.equal(previews(retry.reference, 'Pedido cancelado').length, 1);
  assert.equal(previews(retry.reference, 'Pedido vencido').length, 0);
  assert.equal(before.mailStatus.enabled, false);
  assert.equal(db.prepare('SELECT count(*) n FROM order_mail').get().n, 0);
  assert.equal(allocations().stock.get(2), undefined);
});

test('recupera una creación incierta, detecta falta de red y reconcilia un contracargo posterior al pago', async t => {
  const api = provider(t);
  api.lost = true;
  await assert.rejects(start());
  const ref = api.co.checkout_reference;
  assert.equal(view(ref).state, 'UNKNOWN');
  assert.equal((await refreshSandboxOrder(ref)).state, 'PENDING');
  api.pay();
  api.offline = true;
  await assert.rejects(refreshSandboxOrder(ref));
  assert.ok(view(ref).lastError);
  api.offline = false;
  due(ref);
  await reconcileSandbox();
  assert.equal(view(ref).state, 'PAID');
  assert.equal(view(ref).inventory, 'SOLD');
  assert.ok(history(ref).some(e => e.mail));
  api.tx.simple_status = 'CHARGEBACK';
  due(ref);
  await reconcileSandbox();
  assert.equal(view(ref).state, 'DISPUTED');
  await assert.rejects(request(ref, randomUUID()));
  await assert.rejects(action(ref, 'ship', { status: 'PREPARING' }));
});

test('entrega, devolución por pieza con cupón, reposición única y reembolso del saldo', async t => {
  const api = provider(t);
  saveShippingSettings({ ...shippingSettings(), collect: true });
  const { reference: ref } = await createSandboxOrder({ ...basket(), delivery: { ...destination, method: 'collect' } });
  api.pay();
  await assert.rejects(action(ref, 'ship', { status: 'DELIVERED' }));
  for (const status of ['PREPARING','SENT','DELIVERED']) await action(ref, 'ship', { status, tracking: 'TEST', carrier: 'Transporte de prueba' });
  const id = randomUUID();
  await assert.rejects(request(ref, id, 149000, { product: 2, quantity: 1 }));
  await request(ref, id, 134100, { product: 2, quantity: 1 });
  const [notice] = previews(ref, 'Solicitud de devolución recibida');
  assert.match(notice.mail, /1\.341 CLP/);
  assert.doesNotMatch(notice.mail, /Prueba local|Reembolso confirmado/);
  await assert.rejects(request(ref, randomUUID()));
  await action(ref, 'approve', { id });
  await assert.rejects(action(ref, 'refund', { id }));
  await action(ref, 'receive', { id, restock: true });
  await assert.rejects(action(ref, 'receive', { id, restock: true }));
  assert.equal(allocations().stock.get(2), 1);
  assert.equal(previews(ref, 'Reembolso confirmado').length, 0);
  const results = await Promise.allSettled([action(ref, 'refund', { id }), action(ref, 'refund', { id })]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length, 1);
  assert.deepEqual(api.refunds, [{ amount: 1341 }]);
  assert.equal(view(ref).state, 'PARTIAL');
  assert.equal(view(ref).returns[0].status, 'CONFIRMED');
  await assert.rejects(request(ref, randomUUID(), 134200));
  const second = randomUUID();
  await request(ref, second, 134100);
  await action(ref, 'approve', { id: second });
  await action(ref, 'refund', { id: second });
  assert.equal(view(ref).state, 'REFUNDED');
  assert.equal(view(ref).shipping, 'DELIVERED');
  assert.equal(view(ref).refunded, 268200);
  const refunds = previews(ref, 'Reembolso confirmado');
  assert.equal(refunds.length, 2);
  assert.match(refunds[0].mail, /1\.341 CLP[\s\S]+2\.682 CLP/);
  assert.equal(previews(ref, 'Solicitud de devolución recibida').length, 2);
  assert.equal(allocations().stock.get(2), 1);
  assert.ok(history(ref).some(e => e.kind === 'Devolución'));
});

test('límites del proveedor, denegación, cuenta real bloqueada y respuesta perdida sin doble envío', async t => {
  const api = provider(t);
  const ref = await start();
  api.pay();
  api.tx.links[0].min_amount = 2682;
  await assert.rejects(request(ref, randomUUID(), 100000));
  const denied = randomUUID();
  await request(ref, denied);
  await action(ref, 'deny', { id: denied, note: 'Rechazo de prueba' });
  assert.equal(view(ref).returns[0].status, 'DENIED');
  const id = randomUUID();
  await request(ref, id);
  await action(ref, 'approve', { id });
  api.verified = false;
  await assert.rejects(action(ref, 'refund', { id }), { status: 403 });
  assert.equal(api.refunds.length, 0);
  api.verified = true;
  api.timeout = true;
  await assert.rejects(action(ref, 'refund', { id }));
  assert.equal(view(ref).returns[0].status, 'CHECK');
  assert.equal(previews(ref, 'Reembolso confirmado').length, 0);
  await assert.rejects(action(ref, 'refund', { id }));
  assert.deepEqual(api.refunds, [{}]);
  assert.equal(view(ref).returns[0].status, 'CONFIRMED');
  assert.equal(view(ref).inventory, 'RELEASED');
  assert.equal(view(ref).state, 'REFUNDED');
});

test('un reembolso externo se verifica aunque ya estaba pagado y se repita la notificación', async t => {
  const api = provider(t);
  const ref = await start();
  api.pay();
  await refreshSandboxOrder(ref);
  api.tx.events = [{ type: 'REFUND', amount: 275, status: 'REFUNDED' }];
  const hook = { event_type: 'CHECKOUT_STATUS_CHANGED', id: api.co.id };
  await sumupWebhook(hook);
  await sumupWebhook(hook);
  assert.equal(view(ref).refunded, 27500);
  assert.equal(previews(ref, 'Reembolso confirmado').length, 1);
  assert.equal(view(ref).state, 'PARTIAL');
  api.tx.currency = 'USD';
  await assert.rejects(refreshSandboxOrder(ref));
  assert.equal(view(ref).refunded, 27500);
});

test('el redondeo del descuento por unidad conserva el total en pesos', () => {
  const order = { subtotal: 3500, total: 3100, lines: [{ id: 1, quantity: 3, price: 1100 }, { id: 2, quantity: 1, price: 200 }] };
  const amounts = [0,1,2].map(i => lineRefund(order,1,i,1)).concat(lineRefund(order,2,0,1));
  assert.equal(amounts.reduce((a,b)=>a+b), 3100);
});

test('el escenario técnico respeta el resultado real y no genera reservas ni despachos', async t => {
  const api = provider(t);
  const { reference } = await createSandboxOrder({ testDecline: true, token: randomUUID(), expectedTotal: 1100 });
  assert.equal(api.co.amount, 11);
  api.co.status = 'FAILED';
  assert.equal((await refreshSandboxOrder(reference)).state, 'FAILED');
  assert.equal((await action(reference, 'retry')).checkoutUrl, api.co.hosted_checkout_url);
  api.pay();
  assert.equal((await refreshSandboxOrder(reference)).state, 'PAID');
  await assert.rejects(action(reference, 'ship', { status: 'PREPARING' }));
  assert.equal(allocations().stock.size, 0);
});

test('un error definitivo del proveedor no confirma un reembolso ni repone la pieza sin enviar', async t => {
  const api = provider(t);
  const ref = await start();
  api.pay();
  const id = randomUUID();
  await request(ref, id, 134100, { product: 2, quantity: 1 });
  await action(ref, 'approve', { id });
  api.reject = true;
  await assert.rejects(action(ref, 'refund', { id }));
  assert.equal(view(ref).returns[0].status, 'FAILED');
  assert.equal(previews(ref, 'Reembolso confirmado').length, 0);
  assert.equal(view(ref).refunded, 0);
  assert.equal(allocations().stock.get(2), 2);
  api.reject = false;
  const retry = randomUUID();
  await request(ref, retry, 134100, { product: 2, quantity: 1 });
  await action(ref, 'approve', { id: retry });
  await action(ref, 'refund', { id: retry });
  assert.equal(view(ref).returns[0].status, 'CONFIRMED');
  assert.equal(allocations().stock.get(2), 1);
});

test('las reservas de Sandbox respetan la disponibilidad y se recuperan al cancelar', async t => {
  const api = provider(t);
  const full = () => createSandboxOrder({
    delivery: { method: 'pickup' }, items: [{ id: 3, quantity: 4 }], expectedTotal: 636000, token: randomUUID()
  });
  const order = await full();
  await assert.rejects(full(), { status: 409 });
  assert.equal(api.payments.length, 1);
  await action(order.reference, 'cancel');
  assert.equal((await full()).inventory, 'RESERVED');
});

test('SumUp cobra el envío una sola vez y conserva la tarifa aunque cambien las reglas', async t => {
  const api = provider(t);
  const body = { ...basket(), delivery: { ...destination, fee: 0 }, expectedTotal: 580200 };
  const order = await createSandboxOrder(body);
  assert.equal(api.co.amount, 5802);
  assert.equal(order.delivery.fee, 312000);
  assert.equal(order.delivery.origin, '13301');
  assert.equal(JSON.stringify(api.co).includes(destination.address), false);
  const config = shippingSettings();
  saveShippingSettings({ ...config, exceptions: { '13101': 5000 } });
  assert.equal((await createSandboxOrder(body)).reference, order.reference);
  await assert.rejects(createSandboxOrder({ ...body, delivery: { ...destination, commune: '08101' } }), { status: 409 });
  await assert.rejects(createSandboxOrder({ ...body, token: randomUUID() }), { status: 409 });
  api.pay();
  const ref = order.reference;
  const paid = await refreshSandboxOrder(ref);
  assert.equal(paid.total, 580200);
  assert.equal(lineRefund(paid, 2, 0, 2), 268200);
  await action(ref, 'ship', { status: 'PREPARING' });
  await assert.rejects(action(ref, 'ship', { status: 'SENT' }));
  await action(ref, 'ship', { status: 'SENT', carrier: 'Otro', cost: 3600, tracking: '123ABC' });
  const edited = await action(ref, 'dispatch', { carrier: 'CorreosChile', cost: 3400, tracking: 'XYZ' });
  assert.equal(edited.dispatch.cost, 3400);
  assert.equal(edited.tracking, 'XYZ');
  assert.equal(edited.total, 580200);
  const id = randomUUID();
  await request(ref, id, 134100, { product: 2, quantity: 1 });
  await action(ref, 'approve', { id });
  await action(ref, 'receive', { id, restock: true });
  await action(ref, 'refund', { id });
  assert.equal(api.refunds[0].amount, 1341);
});

test('se reciben los aretes una sola vez y el reembolso sin despacho espera el límite de SumUp', async t => {
  const api = provider(t);
  const { reference: ref } = await createSandboxOrder({
    items: [{ id: 1, quantity: 1 }], delivery: destination, token: randomUUID(), expectedTotal: 461000
  });
  api.pay();
  api.tx.links[0].min_amount = 4610;
  const id = randomUUID();
  const item = { product: 1, quantity: 1 };
  // Mientras no se despache, el reembolso está sujeto a los mismos límites que uno sin pieza.
  await assert.rejects(request(ref, id, 149000, item), { status: 409 });
  for (const status of ['PREPARING', 'SENT', 'DELIVERED']) {
    await action(ref, 'ship', { status, carrier: 'Simulación', tracking: 'PRUEBA' });
  }
  await assert.rejects(request(ref, id, 149000), { status: 409 });
  await assert.rejects(request(ref, id, 461000, item), { status: 409 });
  await request(ref, id, 149000, item);
  await action(ref, 'approve', { id });
  assert.equal(allocations().stock.get(1), 1);
  await action(ref, 'receive', { id, restock: true });
  await assert.rejects(action(ref, 'receive', { id, restock: true }), { status: 409 });
  await assert.rejects(action(ref, 'refund', { id }), { status: 409 });
  await assert.rejects(request(ref, randomUUID(), 461000), { status: 409 });
  assert.equal(allocations().stock.get(1), 0);
  assert.equal(view(ref).returns[0].status, 'RECEIVED');
  assert.equal(view(ref).refunded, 0);
  assert.deepEqual(api.refunds, []);
  api.tx.links[0].min_amount = 1;
  await refreshSandboxOrder(ref);
  assert.deepEqual(api.refunds, []);
  const row = await action(ref, 'refund', { id });
  assert.deepEqual(api.refunds, [{ amount: 1490 }]);
  assert.equal(row.returns[0].status, 'CONFIRMED');
  assert.equal(row.state, 'PARTIAL');
  assert.equal(row.refunded, 149000);
  assert.equal(row.total - row.refunded, row.delivery.fee);
  assert.equal(row.shipping, 'DELIVERED');
  assert.equal(allocations().stock.get(1), 0);
  await assert.rejects(request(ref, randomUUID(), 149000, item));
});

test('el retiro usa su propio estado y no se puede inventar un despacho con costo', async t => {
  const api = provider(t);
  const ref = await start();
  api.pay();
  await action(ref, 'ship', { status: 'PREPARING' });
  await assert.rejects(action(ref, 'ship', { status: 'SENT', carrier: 'Otro' }), { status: 409 });
  await action(ref, 'ship', { status: 'READY' });
  const row = await action(ref, 'ship', { status: 'DELIVERED' });
  assert.equal(row.delivery.fee, 0);
  assert.equal(row.shipping, 'DELIVERED');
  await assert.rejects(action(ref, 'dispatch', { carrier: 'Otro', cost: 1000 }), { status: 409 });
});
