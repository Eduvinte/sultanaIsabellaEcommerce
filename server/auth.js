import { createHash, createPublicKey, publicEncrypt, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { db, dataDir } from './db.js';

const email = (process.env.ADMIN_EMAIL || 'admin@celisa.local').trim().toLowerCase();
const secure = process.env.SECURE_COOKIES === '1' || process.env.NODE_ENV === 'production';
const configuredPassword = process.env.ADMIN_PASSWORD;
const verifier = process.env.ADMIN_PASSWORD_HASH;
const setupKey = process.env.ADMIN_SETUP_PUBLIC_KEY;
const setting = db.prepare("SELECT value FROM settings WHERE key = 'admin_password'").get();
let stored = setting?.value;

function hashPassword(password, salt) {
  return scryptSync(password, salt, 64);
}

function matchesPassword(password, record) {
  const [salt, expected] = record.split(':');
  return timingSafeEqual(hashPassword(password, salt), Buffer.from(expected, 'hex'));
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
  const salt = randomBytes(16).toString('hex');
  if (!configuredPassword && setupKey) {
    const key = createPublicKey({ key: Buffer.from(setupKey, 'base64'), format: 'der', type: 'spki' });
    const sealed = publicEncrypt({ key, oaepHash: 'sha256' }, Buffer.from(password));
    writeFileSync(resolve(dataDir, 'admin-inicial.enc'), sealed, { mode: 0o600, flag: 'wx' });
  } else if (!configuredPassword) {
    writeFileSync(resolve(dataDir, 'admin-inicial.txt'), `Correo: ${email}\nContraseña: ${password}\n`, { mode: 0o600, flag: 'wx' });
    console.log('Credenciales locales creadas en data/admin-inicial.txt (o DATA_DIR).');
  }
  stored = salt + ':' + hashPassword(password, salt).toString('hex');
}

if (setting?.value !== stored) {
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('admin_password', ?)").run(stored);
  db.prepare('DELETE FROM sessions').run();
}

const expiresIn = 1000 * 60 * 60 * 12;
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure, path: '/' };
const attempts = new Map();

const digest = token => createHash('sha256').update(token).digest('hex');
function readToken(req) {
  return /(?:^|;\s*)(?:celisa|sultana)_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}

export function authenticated(req) {
  const token = readToken(req);
  return !!token && !!db.prepare('SELECT 1 FROM sessions WHERE token = ? AND expires > ?').get(digest(token), Date.now());
}

export function login(req, res) {
  const now = Date.now();
  for (const [key, value] of attempts) {
    if (value.until < now) attempts.delete(key);
  }
  const key = req.ip;
  const previous = attempts.get(key) || { count: 0, until: now + 600_000 };
  if (previous.count >= 8) return res.status(429).json({ error: 'Demasiados intentos. Inténtalo en unos minutos.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const account = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const valid = password.length <= 512 && matchesPassword(password, stored);
  const oldLocalAccount = !process.env.ADMIN_EMAIL && !secure && account === 'admin@sultana.local';
  if (!valid || (account !== email && !oldLocalAccount)) {
    attempts.set(key, { ...previous, count: previous.count + 1 });
    return res.status(401).json({ error: 'El correo o la contraseña son incorrectos.' });
  }
  attempts.delete(key);
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?, ?)').run(digest(token), now + expiresIn);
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
