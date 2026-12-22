import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, sign } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('vista previa de Railway con volumen, cupones y panel protegido', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sultana-preview-'));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD_HASH;
  Object.assign(process.env, {
    NODE_ENV: 'production', RAILWAY_SERVICE_ID: 'test', RAILWAY_VOLUME_MOUNT_PATH: dir,
    DATA_DIR: dir, DEMO_CATALOG: '1', ADMIN_EMAIL: 'admin@example.test',
    ADMIN_SETUP_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    CURRENCY: 'CLP', STORE_PREVIEW: '1', FLOW_ENABLED: '0', FLOW_API_KEY: '', FLOW_SECRET_KEY: ''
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
  assert.equal(catalog.flowEnabled, false);
  const basket = { items: [{ id: 2, quantity: 1 }], code: 'ISABELLA10' };
  assert.equal((await (await post('/quote', basket)).json()).total, 134100);
  assert.equal((await post('/orders', basket)).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal((await fetch(base + '/admin')).status, 401);
  assert.equal(existsSync(join(dir, 'admin-inicial.txt')), false);
  const { challenge } = await (await fetch(base + '/initial-access')).json();
  assert.equal((await post('/initial-access', { signature: 'invalid' })).status, 403);
  const signature = sign('sha256', Buffer.from(challenge), privateKey).toString('base64');
  const encrypted = await (await post('/initial-access', { signature })).arrayBuffer();
  assert.equal((await post('/initial-access', { signature })).status, 404);
  const password = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(encrypted)).toString();
  const login = await post('/login', { email: process.env.ADMIN_EMAIL, password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /Secure/);
  const admin = await fetch(base + '/admin', { headers: { cookie: cookie.split(';')[0] } });
  assert.equal(admin.status, 200);
  assert.equal((await admin.json()).products.length, 4);
});
