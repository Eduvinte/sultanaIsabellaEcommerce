import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('vista previa de Railway con volumen, cupones y panel protegido', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'celisa-preview-'));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD_HASH;
  Object.assign(process.env, {
    NODE_ENV: 'production', RAILWAY_SERVICE_ID: 'test', RAILWAY_VOLUME_MOUNT_PATH: dir,
    DATA_DIR: dir, DEMO_CATALOG: '1', ADMIN_EMAIL: 'admin@example.test',
    ADMIN_SETUP_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    CURRENCY: 'CLP', STORE_PREVIEW: '1', FLOW_ENABLED: '0', FLOW_API_KEY: '', FLOW_SECRET_KEY: '',
    PUBLIC_ORIGIN: 'https://tienda.example.test', SUMUP_ENV: 'production', SUMUP_LIVE_ENABLED: '1',
    SUMUP_SANDBOX_ENABLED: '0', SUMUP_LIVE_API_KEY: 'mock-live', SUMUP_LIVE_MERCHANT_CODE: 'MSTORE01',
    SELLER_PUBLIC: '0', SELLER_NAME: 'Privado', SELLER_RUT: 'RUT-DE-PRUEBA', SELLER_ADDRESS: 'Dirección ficticia',
    RESEND_API_KEY: 'test-only', RESEND_FROM: 'pedidos@celisajoyas.com', ORDER_EMAILS_ENABLED: '1'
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
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const post = (path, body) => fetch(base + path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }
  });
  assert.equal((await fetch(base + '/health')).status, 200);
  const catalog = await (await fetch(base + '/catalog')).json();
  assert.equal(catalog.preview, true);
  assert.equal(catalog.sumupLive, false);
  const info = await (await fetch(base + '/informacion')).json();
  assert.equal(info.preview, true);
  assert.equal(info.ready, false);
  assert.equal(info.version, catalog.termsVersion);
  assert.doesNotMatch(JSON.stringify(info), /Privado|RUT-DE-PRUEBA|Dirección ficticia|mock-live/);
  assert.equal((await post('/sumup/live/receipt', {})).status, 403);
  assert.equal((await post('/sumup/live/webhook', {})).status, 403);
  assert.equal(catalog.flowEnabled, false);
  assert.equal(catalog.shipping.rates['13'], 3120);
  const update = (body, cookie = '') => fetch(base + '/admin/shipping', {
    method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  assert.equal((await update(catalog.shipping)).status, 401);
  const basket = { items: [{ id: 2, quantity: 1 }], code: 'CELISA10' };
  assert.equal((await (await post('/quote', basket)).json()).total, 134100);
  assert.equal((await post('/orders', basket)).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal((await fetch(base + '/admin')).status, 401);
  assert.equal(existsSync(join(dir, 'admin-inicial.txt')), false);
  const password = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, readFileSync(join(dir, 'admin-inicial.enc'))).toString();
  const login = await post('/login', { email: process.env.ADMIN_EMAIL, password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /Secure/);
  const admin = await fetch(base + '/admin', { headers: { cookie: cookie.split(';')[0] } });
  assert.equal(admin.status, 200);
  const state = await admin.json();
  assert.equal(state.preview, true);
  assert.equal(state.productionConfigured, true);
  assert.equal(state.sumupLive, false);
  assert.equal(state.sumupSandbox, false);
  assert.deepEqual(state.mailStatus, { configured: true, enabled: false });
  assert.equal(state.products.length, 4);
  assert.ok(!JSON.stringify(state).includes('test-only'));
  const headers = { cookie: cookie.split(';')[0], 'content-type': 'application/json' };
  const draft = { ...state.products[0], sku: 'BORRADOR', name: 'Joya nueva', published: false };
  const added = await fetch(base + '/admin/products', { method: 'POST', headers, body: JSON.stringify(draft) });
  assert.equal(added.status, 201);
  const { id } = await added.json();
  assert.equal((await (await fetch(base + '/catalog')).json()).products.length, 4);
  const edit = await fetch(base + '/admin/products/' + id, {
    method: 'PUT', headers, body: JSON.stringify({ ...draft, published: true })
  });
  assert.equal(edit.status, 200);
  const after = await (await fetch(base + '/catalog')).json();
  assert.ok(after.products.some(p => p.id === id));
  assert.equal(after.preview, true);
  assert.equal((await post('/orders', { items: [{ id, quantity: 1 }] })).status, 403);
  const change = { ...catalog.shipping, exceptions: { '13301': 2500 } };
  assert.equal((await update(change, cookie.split(';')[0])).status, 200);
  assert.equal((await (await fetch(base + '/catalog')).json()).shipping.exceptions['13301'], 2500);
});
