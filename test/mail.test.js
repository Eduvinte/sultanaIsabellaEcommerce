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
  SELLER_PUBLIC: '1', SELLER_NAME: 'Tienda original', SELLER_RUT: 'RUT-DE-PRUEBA', SELLER_ADDRESS: 'Dirección ficticia',
  SUMUP_API_KEY: 'other', SUMUP_MERCHANT_CODE: 'MSTORE02', SUMUP_SANDBOX_ENABLED: '0',
  RESEND_API_KEY: 'test-only', RESEND_FROM: 'pedidos@celisajoyas.com', ORDER_EMAILS_ENABLED: '1', SALES_NOTIFY_TO: ''
});
const { db } = await import('../server/db.js');
const { deliverNext, mailStatus, mailHistory } = await import('../server/mail.js');
const { catalog, order, settleSumup, setOrderStatus } = await import('../server/commerce.js');
const { saveOrderDispatch } = await import('../server/shipping.js');
test.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const basket = () => ({ name: 'Prueba', email: 'test@example.test', token: randomUUID(), paymentMethod: 'sumup',
  acceptedTerms: catalog().termsVersion,
  items: [{ id: 1, quantity: 1 }], code: 'CELISA10', expectedTotal: 446100,
  delivery: { method: 'home', commune: '13101', address: 'Calle de Prueba', recipient: 'Prueba', phone: '+56 9 1234 5678' } });

test('no se notifica la creación del pedido, se confirma el pago con datos mínimos y sin duplicar', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options });
    if (calls.length === 1) throw new Error('sin conexión');
    return Response.json({id:randomUUID()});
  });
  assert.equal(mailStatus.enabled, true);
  const { id } = order(basket());
  const consent = db.prepare('SELECT * FROM order_conditions WHERE order_id=?').get(id);
  assert.equal(consent.version, catalog().termsVersion);
  assert.ok(Date.parse(consent.accepted_at));
  process.env.SELLER_NAME = 'Otro vendedor';
  t.after(() => { process.env.SELLER_NAME = 'Tienda original'; });
  assert.notEqual(consent.version, catalog().termsVersion);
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
  assert.match(receipt.text, /Plazo estimado desde la confirmación del pago · 2 a 4 días hábiles/);
  assert.ok(receipt.text.includes(consent.terms));
  assert.match(receipt.html, /Tienda original/);
  assert.doesNotMatch(receipt.text, /Otro vendedor/);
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
  assert.equal(calls,2);
  assert.deepEqual(mailHistory(a.id), [{ title: 'Pedido vencido', state: 'Revisar' }]);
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

const { prepareLive, liveWebhook, liveReceipt, refreshLive, cancelLive, recordLiveReturn, reconcileLive } =
  await import('../server/sumup-live.js');

async function startCheckout(t) {
  const merchant = 'MSTORE01', code = randomUUID(), checkoutId = randomUUID();
  const api = {
    mail: [], deletes: 0, hook: { event_type: 'CHECKOUT_STATUS_CHANGED', id: checkoutId, status: 'FAILED' },
    tx: { id: randomUUID(), merchant_code: merchant, transaction_code: code, amount: 4461,
      currency: 'CLP', status: 'SUCCESSFUL', events: [] }
  };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const endpoint = 'https://api.sumup.com';
    if (url === 'https://api.resend.com/emails') {
      api.mail.push(JSON.parse(opts.body));
      if (api.retry) return new Response(null, { status: 503 });
      return Response.json({ id: randomUUID() });
    }
    if (url === endpoint + '/v1/merchants/' + merchant) {
      return Response.json({ merchant_code: merchant, default_currency: 'CLP', country: 'CL' });
    }
    if (url === endpoint + '/v0.1/checkouts' && opts.method === 'POST') {
      api.checkout = { ...JSON.parse(opts.body), status: 'PENDING', id: checkoutId,
        hosted_checkout_url: 'https://checkout.sumup.com/pay/' + checkoutId };
      return Response.json(api.checkout);
    }
    if (url === endpoint + '/v0.1/checkouts/' + checkoutId) {
      if (opts.method === 'DELETE') {
        api.deletes++;
        if (api.conflict) return new Response(null, { status: 409 });
        api.checkout.status = 'EXPIRED';
      }
      return Response.json(api.checkout);
    }
    if (url === endpoint + '/v2.1/merchants/' + merchant + '/transactions?transaction_code=' + code && opts.method === 'GET') {
      return Response.json(api.tx);
    }
    throw Error('Petición inesperada');
  });
  const { id } = order(basket());
  const { receipt, reference } = await prepareLive(id, true);
  api.pay = () => {
    api.checkout.status = 'PAID';
    api.checkout.transactions = [{ id: api.tx.id, status: 'SUCCESSFUL', transaction_code: code }];
    return liveWebhook(api.hook);
  };
  return Object.assign(api, { id, receipt, reference });
}

test('el rechazo verificado ofrece el comprobante privado una sola vez y admite el pago posterior', async t => {
  const api = await startCheckout(t);
  await liveWebhook(api.hook);
  assert.equal(mailHistory(api.id).length, 0);
  api.checkout.transactions = [{ status: 'FAILED' }, { status: 'PENDING' }];
  await liveWebhook(api.hook);
  assert.equal(mailHistory(api.id).length, 0);
  api.checkout.transactions.pop();
  await liveWebhook(api.hook);
  api.checkout.status = 'FAILED';
  await liveWebhook(api.hook);
  assert.equal((await liveReceipt(api.receipt)).declined, true);
  await deliverNext();
  assert.equal(api.mail.length, 1);
  const [notice] = api.mail;
  assert.deepEqual(notice.to, ['test@example.test']);
  assert.match(notice.subject, /^Pago rechazado/);
  assert.ok(notice.html.includes('https://celisajoyas.com/#pago=' + api.receipt));
  assert.ok(notice.text.includes('https://celisajoyas.com/#pago=' + api.receipt));
  assert.doesNotMatch(notice.text, /checkout.sumup|Calle de Prueba/);
  await api.pay();
  await deliverNext();
  assert.deepEqual(api.mail.map(m => m.subject.split(' · ')[0]), ['Pago rechazado','Pago confirmado']);
  assert.equal((await liveReceipt(api.receipt)).checkoutUrl, null);
});

test('el pago confirmado descarta el reintento de un correo de rechazo fallido', async t => {
  const api = await startCheckout(t);
  api.checkout.status = 'FAILED';
  await liveWebhook(api.hook);
  api.retry = true;
  await deliverNext();
  api.retry = false;
  await api.pay();
  await deliverNext();
  assert.equal(mailHistory(api.id)[0].state, 'Omitido');
  assert.equal(api.mail.length, 2);
  assert.match(api.mail[1].subject, /^Pago confirmado/);
});

test('un plazo local no cancela la reserva y el vencimiento de SumUp avisa solo una vez', async t => {
  const api = await startCheckout(t);
  api.checkout.status = 'FAILED';
  await liveWebhook(api.hook);
  db.prepare("UPDATE sumup_payments SET deadline='2020-01-01T00:00:00Z' WHERE order_id=?").run(api.id);
  await deliverNext();
  assert.equal(api.mail.length, 0);
  assert.equal((await liveReceipt(api.receipt)).state, 'Pendiente');
  api.checkout.status = 'EXPIRED';
  api.checkout.transactions = [{ status: 'PENDING' }];
  await assert.rejects(liveWebhook(api.hook));
  api.checkout.transactions = [{ status: 'FAILED' }];
  await liveWebhook(api.hook);
  await liveWebhook(api.hook);
  await deliverNext();
  assert.deepEqual(mailHistory(api.id).map(m => m.state), ['Omitido','Aceptado por Resend']);
  assert.equal(api.mail.length, 1);
  assert.match(api.mail[0].subject, /^Pedido vencido/);
  assert.doesNotMatch(api.mail[0].text, /#pago=/);
});

test('cancelar exige la referencia y la desactivación en SumUp y libera la reserva una sola vez', async t => {
  const api = await startCheckout(t);
  const stock = () => db.prepare('SELECT stock FROM products WHERE id=1').get().stock;
  const before = stock();
  const cancel = () => cancelLive(api.id, api.reference);
  await assert.rejects(cancelLive(api.id, 'otra'));
  api.checkout.transactions = [{ status: 'PENDING' }];
  await assert.rejects(cancel());
  assert.equal(api.deletes, 0);
  api.checkout.transactions = [];
  api.conflict = true;
  await assert.rejects(cancel());
  assert.equal(mailHistory(api.id).length, 0);
  assert.equal(stock(), before);
  api.conflict = false;
  assert.equal((await cancel()).state, 'Cancelado');
  await assert.rejects(cancel());
  await liveWebhook(api.hook);
  await deliverNext();
  assert.equal(stock(), before + 1);
  assert.equal(api.mail.length, 1);
  assert.match(api.mail[0].subject, /^Pedido cancelado/);
});

test('una solicitud avisa una vez y solo los movimientos confirmados generan reembolsos separados', async t => {
  const api = await startCheckout(t);
  const body = { id: randomUUID(), action: 'request', amount: 134100, baseline: 0, reason: 'Motivo privado' };
  const submit = (changes = {}) => recordLiveReturn(api.id, { ...body, ...changes });
  assert.throws(() => submit());
  await api.pay();
  await deliverNext();
  assert.throws(() => submit({ amount: 500000 }));
  assert.throws(() => submit({ amount: 134110 }));
  submit();
  assert.throws(() => submit());
  assert.throws(() => submit({ id: randomUUID() }));
  await deliverNext();
  assert.match(api.mail[1].subject, /^Solicitud de devolución recibida/);
  assert.match(api.mail[1].text, /1\.341 CLP/);
  assert.doesNotMatch(JSON.stringify(api.mail[1]), /Motivo privado|Reembolso confirmado/);
  const event = { type: 'REFUND', transaction_id: api.tx.id, status: 'REFUNDED', amount: 1341 };
  for (const change of [{ status: 'PENDING' }, { status: 'FAILED' }, { status: 'SCHEDULED' }]) {
    api.tx.events = [{ ...event, ...change }];
    await liveWebhook(api.hook);
  }
  for (const change of [{ amount: 9000 }, { amount: 2.5 }, { transaction_id: randomUUID() },
    { type: 'CHARGE_BACK' }, { currency: 'USD' }]) {
    api.tx.events = [{ ...event, ...change }];
    await assert.rejects(liveWebhook(api.hook));
  }
  assert.equal(mailHistory(api.id).length, 2);
  api.tx.events = [event];
  api.tx.transaction_events = [{ ...event, event_type: 'REFUND' }];
  db.prepare('UPDATE sumup_payments SET checked_at=? WHERE order_id=?').run(Date.now() - 360000, api.id);
  await reconcileLive();
  await Promise.all([liveWebhook(api.hook), refreshLive(api.id)]);
  assert.equal(db.prepare('SELECT resolution FROM order_returns WHERE id=?').get(body.id).resolution, 'Reembolsada');
  assert.equal((await liveReceipt(api.receipt)).refunded, 134100);
  assert.throws(() => submit({ id: randomUUID() }));
  await deliverNext();
  assert.match(api.mail[2].text, /Reembolso confirmado[\s\S]+1\.341 CLP/);
  const next = { id: randomUUID(), baseline: 134100, amount: 312000 };
  submit(next);
  await deliverNext();
  api.tx.events.push({ ...event, amount: 3120 });
  await refreshLive(api.id);
  await liveWebhook(api.hook);
  await deliverNext();
  assert.equal(api.mail.length, 5);
  assert.match(api.mail[4].text, /3\.120 CLP[\s\S]+4\.461 CLP/);
  assert.throws(() => setOrderStatus(api.id, 'Entregado'));
  assert.throws(() => saveOrderDispatch(api.id, { carrier: 'Test', tracking: '123' }));
  assert.equal((await liveReceipt(api.receipt)).refunded, 446100);
  assert.ok(api.mail.every(m => m.to[0] === 'test@example.test'));
});
