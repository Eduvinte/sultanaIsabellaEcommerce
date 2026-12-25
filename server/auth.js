import { createHash, createPublicKey, publicEncrypt, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { db, dataDir } from './db.js';
import { reject } from './validation.js';

export const ownerEmail = (process.env.ADMIN_EMAIL || 'admin@celisa.local').trim().toLowerCase();
const secure = process.env.SECURE_COOKIES === '1' || process.env.NODE_ENV === 'production';
const configuredPassword = process.env.ADMIN_PASSWORD;
const verifier = process.env.ADMIN_PASSWORD_HASH;
const setupKey = process.env.ADMIN_SETUP_PUBLIC_KEY;
const setting = db.prepare("SELECT value FROM settings WHERE key = 'admin_password'").get();
let stored = setting?.value;

export function passwordRecord(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

function matchesPassword(password, record) {
  const [salt, expected] = record.split(':');
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(expected, 'hex'));
}

if (verifier) {
  if (configuredPassword || !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(verifier)) {
    throw new Error('Revisa ADMIN_PASSWORD_HASH y usa una sola opción de autenticación.');
  }
  stored = verifier;
} else if (!stored || (configuredPassword && !matchesPassword(configuredPassword, stored))) {
  if (configuredPassword && configuredPassword.length < 12) throw new Error('ADMIN_PASSWORD debe tener al menos 12 caracteres.');
  if (!configuredPassword && secure && !setupKey) throw new Error('Configura el acceso administrativo antes de iniciar en producción.');
  const password = configuredPassword || randomBytes(24).toString('base64url');
  if (!configuredPassword && setupKey) {
    const key = createPublicKey({ key: Buffer.from(setupKey, 'base64'), format: 'der', type: 'spki' });
    const sealed = publicEncrypt({ key, oaepHash: 'sha256' }, Buffer.from(password));
    writeFileSync(resolve(dataDir, 'admin-inicial.enc'), sealed, { mode: 0o600, flag: 'wx' });
  } else if (!configuredPassword) {
    writeFileSync(resolve(dataDir, 'admin-inicial.txt'), `Correo: ${ownerEmail}\nContraseña: ${password}\n`, { mode: 0o600, flag: 'wx' });
    console.log('Credenciales locales creadas en data/admin-inicial.txt (o DATA_DIR).');
  }
  stored = passwordRecord(password);
}

if (setting?.value !== stored) {
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('admin_password', ?)").run(stored);
  db.prepare('DELETE FROM sessions WHERE admin_id IS NULL').run();
}

const expiresIn = 1000 * 60 * 60 * 12;
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure, path: '/' };
const attempts = new Map();

const digest = token => createHash('sha256').update(token).digest('hex');
function readToken(req) {
  return /(?:^|;\s*)(?:celisa|sultana)_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}

function session(req) {
  const token = readToken(req);
  return token && db.prepare('SELECT admin_id FROM sessions WHERE token = ? AND expires > ?').get(digest(token), Date.now());
}

export function authenticated(req) {
  return !!session(req);
}

export function requireOwner(req, reauthenticate = false) {
  if (session(req)?.admin_id !== null) reject('Solo la cuenta principal puede gestionar accesos.', 403);
  if (reauthenticate) verifyPassword(req, stored);
}

function verifyPassword(req, record) {
  const now = Date.now();
  for (const [key, value] of attempts) {
    if (value.until < now) attempts.delete(key);
  }
  const key = req.ip;
  const previous = attempts.get(key) || { count: 0, until: now + 600_000 };
  if (previous.count >= 8) reject('Demasiados intentos. Inténtalo en unos minutos.', 429);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  // También verificamos un hash para correos desconocidos o pendientes.
  const valid = password.length <= 512 && matchesPassword(password, record || stored);
  if (!valid || !record) {
    attempts.set(key, { ...previous, count: previous.count + 1 });
    reject('El correo o la contraseña son incorrectos.', 401);
  }
  attempts.delete(key);
}

export function login(req, res) {
  const account = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const oldLocalAccount = !process.env.ADMIN_EMAIL && !secure && account === 'admin@sultana.local';
  const owner = account === ownerEmail || oldLocalAccount;
  const admin = owner ? null : db.prepare('SELECT id, password_hash FROM admin_accounts WHERE email=?').get(account);
  verifyPassword(req, owner ? stored : admin?.password_hash);
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, expires, admin_id) VALUES (?, ?, ?)').run(digest(token), now + expiresIn, owner ? null : admin.id);
  res.cookie('celisa_session', token, { ...cookieOptions, maxAge: expiresIn });
  if (req.headers.cookie?.includes('sultana_session=')) res.clearCookie('sultana_session', cookieOptions);
  return res.json({ authenticated: true });
}

export function logout(req, res) {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(digest(token));
  res.clearCookie('sultana_session', cookieOptions);
  res.clearCookie('celisa_session', cookieOptions).json({ authenticated: false });
}
