import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = mkdtempSync(join(tmpdir(), 'celisa-accounts-'));
const owner = { email: 'owner@example.test', password: randomUUID() };
const invitee = { email: 'admin2@example.test', password: randomUUID() };
const origin = 'https://store.example.test';
Object.assign(process.env, {
  ADMIN_EMAIL: owner.email, ADMIN_PASSWORD: owner.password, ADMIN_PASSWORD_HASH: '',
  DATA_DIR: dir, RAILWAY_SERVICE_ID: '', STORE_PREVIEW: '1', PUBLIC_ORIGIN: origin,
  RESEND_FROM: 'pedidos@celisajoyas.com', RESEND_API_KEY: 'mock', SECURE_COOKIES: '1'
});
const { app } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => { server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
const http = globalThis.fetch;
function request(path, body, cookie = '') {
  return http('http://127.0.0.1:' + server.address().port + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { cookie, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
}
async function login(credentials) {
  const response = await request('login', credentials);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly.*Secure.*SameSite=Strict/);
  return cookie.split(';')[0];
}
function mail(t, status = 200) {
  const emails = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.headers.Authorization, 'Bearer mock');
    assert.equal(options.redirect, 'error');
    emails.push(JSON.parse(options.body));
    return Response.json({ id: randomUUID() }, { status });
  });
  return emails;
}
const tokenFrom = msg => msg.text.match(/#invitacion=([a-f0-9]{64})/)[1];
const invite = { email: invitee.email.toUpperCase(), password: owner.password };

test('la invitación requiere a la titular, solo admite una activación y separa los accesos', async t => {
  const emails = mail(t);
  assert.equal((await request('admin/invitations', invite)).status, 401);
  const primary = await login(owner);
  assert.equal((await request('admin/invitations', { ...invite, password: 'otra' }, primary)).status, 401);
  assert.equal((await request('admin/invitations', owner, primary)).status, 409);
  assert.equal(emails.length, 0);
  const sent = await request('admin/invitations', invite, primary);
  assert.equal(sent.status, 201);
  const { id, expires } = await sent.json();
  assert.ok(expires > Date.now() + 23 * 3600000);
  assert.equal((await request('admin/invitations', invite, primary)).status, 409);
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0].to, [invitee.email]);
  assert.ok(!JSON.stringify(emails[0]).includes(owner.password));
  const token = tokenFrom(emails[0]);
  assert.ok(emails[0].html.includes(origin + '/admin#invitacion=' + token));
  const list = async () => (await request('admin/accounts', undefined, primary)).json();
  const pending = await list();
  assert.equal(pending.accounts[0].activated_at, null);
  assert.ok(!JSON.stringify(pending).includes(token));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM admin_accounts').all()).includes(token));
  assert.equal((await request('login', invite)).status, 401);
  const payload = { ...invitee, token };
  for (const change of [{ email: owner.email }, { token: 'a'.repeat(64) }, { password: 'corta' }]) {
    assert.equal((await request('activate-admin', { ...payload, ...change })).status, 400);
  }
  const results = await Promise.all([request('activate-admin', payload), request('activate-admin', payload)]);
  assert.deepEqual(results.map(r => r.status).sort(), [204, 400]);
  assert.equal((await request('activate-admin', { ...payload, password: randomUUID() })).status, 400);
  assert.equal((await request('admin/invitations', invite, primary)).status, 409);
  assert.equal(emails.length, 1);
  const active = await list();
  assert.ok(active.accounts[0].activated_at);
  const row = db.prepare('SELECT * FROM admin_accounts WHERE id=?').get(id);
  assert.equal(row.invite_digest, null);
  assert.equal(row.invite_expires, null);
  assert.ok(!JSON.stringify(row).includes(invitee.password));
  assert.ok(!JSON.stringify(active).includes(row.password_hash));
  assert.equal((await request('login', invite)).status, 401);
  assert.equal((await request('login', { ...owner, password: invitee.password })).status, 401);
  const secondary = await login(invitee);
  assert.equal((await request('admin', undefined, secondary)).status, 200);
  assert.equal((await request('admin/accounts', undefined, secondary)).status, 403);
  assert.equal((await request('admin/invitations', invite, secondary)).status, 403);
  const revoke = 'admin/accounts/' + id + '/revoke';
  assert.equal((await request(revoke, owner, secondary)).status, 403);
  assert.equal((await request(revoke, { password: 'otra' }, primary)).status, 401);
  assert.equal((await request(revoke, owner, primary)).status, 204);
  assert.equal((await request('admin', undefined, secondary)).status, 401);
  assert.equal((await request('login', invitee)).status, 401);
  assert.equal((await request('admin', undefined, primary)).status, 200);
});

test('una invitación vencida se puede renovar y no se puede reutilizar el enlace anterior', async t => {
  const emails = mail(t);
  const primary = await login(owner);
  const pending = { ...invite, email: 'otra@example.test' };
  assert.equal((await request('admin/invitations', pending, primary)).status, 201);
  db.prepare('UPDATE admin_accounts SET invite_expires=0 WHERE email=?').run(pending.email);
  const payload = { ...pending, password: randomUUID(), token: tokenFrom(emails[0]) };
  assert.equal((await request('activate-admin', payload)).status, 400);
  assert.equal((await request('admin/invitations', pending, primary)).status, 201);
  assert.equal((await request('activate-admin', payload)).status, 400);
  assert.equal((await request('activate-admin', { ...payload, token: tokenFrom(emails[1]) })).status, 204);
});

test('un rechazo de Resend impide usar el enlace', async t => {
  const emails = mail(t, 403);
  const pending = { ...invite, email: 'fallo@example.test' };
  assert.equal((await request('admin/invitations', pending, await login(owner))).status, 502);
  assert.equal((await request('activate-admin', { ...pending, token: tokenFrom(emails[0]) })).status, 400);
});

test('solo la cuenta principal solicita el cambio y solo el destinatario pierde sus sesiones al completarlo', async t => {
  const emails = mail(t);
  const primary = await login(owner);
  const target = { email: 'reset@example.test', password: randomUUID() };
  const command = { email: target.email, password: owner.password };
  const route = 'admin/password-resets';
  const apply = 'reset-admin-password';
  assert.equal((await request(route, command)).status, 401);
  assert.equal((await request(route, owner, primary)).status, 409);
  assert.equal((await request(route, command, primary)).status, 409);
  assert.equal((await request('admin/invitations', command, primary)).status, 201);
  assert.equal((await request(route, command, primary)).status, 409);
  const activation = { ...target, token: tokenFrom(emails[0]) };
  assert.equal((await request(apply, activation)).status, 400);
  assert.equal((await request('activate-admin', activation)).status, 204);
  const oldSession = await login(target);
  assert.equal((await request(route, target, primary)).status, 401);
  assert.equal((await request(route, command, oldSession)).status, 403);
  const sent = await request(route, command, primary);
  assert.equal(sent.status, 201);
  const { expires, id } = await sent.json();
  assert.ok(expires > Date.now() + 59 * 60000 && expires <= Date.now() + 3600000);
  assert.equal((await request(route, command, primary)).status, 409);
  assert.equal(emails.length, 2);
  assert.deepEqual(emails[1].to, [target.email]);
  const token = emails[1].text.match(/#restablecer=([a-f0-9]{64})/)[1];
  assert.ok(emails[1].html.includes(origin + '/admin#restablecer=' + token));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM admin_password_resets').all()).includes(token));
  const next = { email: target.email, password: randomUUID() };
  const payload = { ...next, token };
  assert.equal((await request('activate-admin', payload)).status, 400);
  for (const change of [{ email: owner.email }, { email: 'otra@example.test' }, { password: 'corta' }]) {
    assert.equal((await request(apply, { ...payload, ...change })).status, 400);
  }
  assert.equal((await request('admin', undefined, oldSession)).status, 200);
  const otherSession = await login(target);
  const replies = await Promise.all([request(apply, payload), request(apply, payload)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [204, 400]);
  assert.equal(db.prepare('SELECT id FROM admin_accounts WHERE email=?').get(target.email).id, id);
  assert.equal((await request('login', target)).status, 401);
  for (const old of [oldSession, otherSession]) assert.equal((await request('admin', undefined, old)).status, 401);
  assert.equal((await request('admin', undefined, primary)).status, 200);
  const current = await login(next);
  assert.equal((await request('admin', undefined, current)).status, 200);
  assert.equal((await request(route, command, primary)).status, 201);
  const second = emails[2].text.match(/#restablecer=([a-f0-9]{64})/)[1];
  db.prepare('UPDATE admin_password_resets SET expires=0 WHERE admin_id=?').run(id);
  assert.equal((await request(apply, { ...target, token: second })).status, 400);
  assert.equal((await request('admin', undefined, current)).status, 200);
  assert.equal((await request(route, command, primary)).status, 201);
  assert.equal((await request('admin/accounts/' + id + '/revoke', owner, primary)).status, 204);
  assert.equal(db.prepare('SELECT * FROM admin_password_resets WHERE admin_id=?').get(id), undefined);
});

test('al actualizar el esquema se conserva la sesión existente de la cuenta principal', async t => {
  const path = mkdtempSync(join(tmpdir(), 'celisa-old-session-'));
  t.after(() => { process.env.DATA_DIR = dir; rmSync(path, { recursive: true, force: true }); });
  const old = new DatabaseSync(join(path, 'sultana.sqlite'));
  old.exec('CREATE TABLE sessions(token TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  const token = createHash('sha256').update(randomBytes(32)).digest('hex');
  old.prepare('INSERT INTO sessions VALUES(?,?)').run(token, Date.now() + 60000);
  old.close();
  process.env.DATA_DIR = path;
  const { db: migrated } = await import('../server/db.js?existing-session');
  try {
    assert.equal(migrated.prepare('SELECT admin_id FROM sessions WHERE token=?').get(token).admin_id, null);
  } finally {
    migrated.close();
  }
});
