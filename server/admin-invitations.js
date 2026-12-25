import { createHash, randomBytes } from 'node:crypto';
import { shopName } from '../shared/brand.js';
import { db, transaction } from './db.js';
import { ownerEmail, passwordRecord, requireOwner } from './auth.js';
import { integer, reject } from './validation.js';

const hour = 60 * 60 * 1000;
const digest = token => createHash('sha256').update(token).digest('hex');
const normalize = email => typeof email === 'string' ? email.trim().toLowerCase() : '';

export function listAdmins(req, res) {
  requireOwner(req);
  const accounts = db.prepare(`SELECT a.id, a.email, a.invited_at, a.invite_expires, a.activated_at, a.mail_id,
    r.expires AS reset_expires, r.mail_id AS reset_mail_id
    FROM admin_accounts a LEFT JOIN admin_password_resets r ON r.admin_id=a.id ORDER BY a.id`).all();
  res.json({ accounts });
}

export function revokeAdmin(req, res) {
  requireOwner(req, true);
  const id = integer(Number(req.params.id), 'Cuenta', 1, Number.MAX_SAFE_INTEGER);
  // La clave foránea de sessions también cierra las sesiones de esta cuenta.
  if (!db.prepare('DELETE FROM admin_accounts WHERE id=?').run(id).changes) reject('Cuenta no encontrada.', 404);
  res.sendStatus(204);
}

function reserveInvitation(email, hash, now, expires) {
  const row = db.prepare(`INSERT INTO admin_accounts(email, invite_digest, invited_at, invite_expires)
    VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET invite_digest=excluded.invite_digest,
    invited_at=excluded.invited_at, invite_expires=excluded.invite_expires, mail_id=NULL
    WHERE password_hash IS NULL AND invite_expires <= excluded.invited_at RETURNING id`).get(email, hash, now, expires);
  if (!row) reject('Este correo ya tiene acceso o una invitación vigente.', 409);
  return row.id;
}

function reserveReset(email, hash, now, expires) {
  // La cuenta y las sesiones siguen activas hasta que se utilice el enlace.
  const row = db.prepare(`INSERT INTO admin_password_resets(admin_id,token_digest,expires)
    SELECT id,?,? FROM admin_accounts WHERE email=? AND activated_at IS NOT NULL
    ON CONFLICT(admin_id) DO UPDATE SET token_digest=excluded.token_digest, expires=excluded.expires, mail_id=NULL
    WHERE admin_password_resets.expires<=? RETURNING admin_id`).get(hash, expires, email, now);
  if (!row) reject('No hay una cuenta adicional activa con ese correo o ya hay un enlace vigente.', 409);
  return row.admin_id;
}

export const inviteAdmin = (req, res) => sendAccessLink(req, res, false);
export const requestAdminReset = (req, res) => sendAccessLink(req, res, true);

async function sendAccessLink(req, res, reset) {
  requireOwner(req, true);
  const email = normalize(req.body?.email);
  if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) reject('Revisa el correo de la invitación.');
  if ([ownerEmail, 'admin@sultana.local', 'admin@celisa.local'].includes(email)) reject('La cuenta principal ya tiene acceso.', 409);
  const { RESEND_FROM: from, RESEND_API_KEY: key, PUBLIC_ORIGIN: origin } = process.env;
  if (!key || !/^[a-z0-9._+-]+@celisajoyas\.com$/i.test(from || '') ||
      !URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://')) {
    return res.status(503).json({ error: 'Revisa la configuración de correo y el dominio de la tienda.' });
  }
  const token = randomBytes(32).toString('hex');
  const hash = digest(token);
  const now = Date.now(), expires = now + (reset ? hour : 24 * hour);
  const id = reset ? reserveReset(email, hash, now, expires) : reserveInvitation(email, hash, now, expires);
  const link = origin + (reset ? '/admin#restablecer=' : '/admin#invitacion=') + token;
  const subject = (reset ? 'Cambia tu contraseña de administración de ' : 'Invitación para administrar ') + shopName;
  const message = reset
    ? 'La cuenta principal de ' + shopName + ' solicitó un enlace para que cambies tu contraseña de administración. Al guardar la nueva, se cerrarán tus sesiones anteriores.'
    : 'Te invitaron a administrar la tienda ' + shopName + '. Crea tu contraseña para acceder a los productos, el inventario y los pedidos.';
  const action = reset ? 'Cambiar mi contraseña' : 'Crear mi contraseña';
  const note = reset
    ? 'Este enlace es personal, se puede usar una sola vez y vence en una hora. Si no esperabas este mensaje, ignóralo. Tu contraseña actual seguirá funcionando.'
    : 'Este enlace es personal, se puede usar una sola vez y vence en 24 horas. Si no esperabas esta invitación, ignora este mensaje.';
  const instruction = 'Usa la dirección de correo en la que recibiste este mensaje.';
  const body = JSON.stringify({
    from: shopName + ' <' + from + '>', to: [email], subject,
    text: [message, instruction, action, link, note].join('\n\n'),
    html: `<div lang="es" style="max-width:490px;margin:24px auto;padding:28px;color:#15402e;background:#fafbf6;border-top:4px solid #166c47;font:16px/1.55 Arial,sans-serif">
      <h1 style="font:32px Georgia,serif">${shopName}</h1><p>${message}</p>
      <p>${instruction}</p>
      <p style="margin:28px 0"><a href="${link}" style="display:inline-block;background:#166c47;color:white;padding:12px 20px;text-decoration:none">${action}</a></p>
      <p style="font-size:14px">${note}</p></div>`
  });
  let mailId;
  try {
    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json',
        'Idempotency-Key': (reset ? 'admin-reset/' : 'admin-invitation/') + id + '/' + now }, body
    });
    if (sent.ok) mailId = (await sent.json()).id;
    else if (sent.status >= 400 && sent.status < 500 && sent.status !== 408) {
      if (reset) db.prepare('DELETE FROM admin_password_resets WHERE token_digest=?').run(hash);
      else db.prepare('UPDATE admin_accounts SET invite_expires=0 WHERE invite_digest=?').run(hash);
    }
  } catch { /* Una respuesta incierta no autoriza otro envío. */ }
  if (typeof mailId !== 'string' || !mailId) {
    return res.status(502).json({ error: 'No se confirmó el envío. Revisa Resend antes de reintentar.' });
  }
  if (reset) db.prepare('UPDATE admin_password_resets SET mail_id=? WHERE token_digest=?').run(mailId, hash);
  else db.prepare('UPDATE admin_accounts SET mail_id=? WHERE id=? AND invited_at=?').run(mailId, id, now);
  res.status(201).json({ id, expires, mailId });
}

const invalid = 'El enlace no es válido para este correo, ya se usó o venció.';

function credentials(req) {
  const { token, password } = req.body || {};
  const email = normalize(req.body?.email);
  if (!email || email === ownerEmail) reject(invalid);
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) reject(invalid);
  if (typeof password !== 'string' || password.trim().length < 12 || password.length > 512) {
    reject('Usa una contraseña de 12 a 512 caracteres.');
  }
  return { hash: digest(token), email, password };
}

export function resetAdminPassword(req, res) {
  const { hash, email, password } = credentials(req);
  transaction(() => {
    const row = db.prepare(`DELETE FROM admin_password_resets WHERE token_digest=? AND expires>?
      AND admin_id=(SELECT id FROM admin_accounts WHERE email=? AND activated_at IS NOT NULL)
      RETURNING admin_id`).get(hash, Date.now(), email);
    if (!row) reject(invalid);
    db.prepare('UPDATE admin_accounts SET password_hash=? WHERE id=?').run(passwordRecord(password), row.admin_id);
    db.prepare('DELETE FROM sessions WHERE admin_id=?').run(row.admin_id);
  });
  res.sendStatus(204);
}

export function activateAdmin(req, res) {
  const { hash, email, password } = credentials(req);
  const row = db.prepare(`SELECT id FROM admin_accounts WHERE invite_digest=? AND email=?
    AND invite_expires>? AND password_hash IS NULL`).get(hash, email, Date.now());
  if (!row) reject(invalid);
  const record = passwordRecord(password);
  const now = Date.now();
  const activated = db.prepare(`UPDATE admin_accounts SET password_hash=?, activated_at=?,
    invite_digest=NULL, invite_expires=NULL WHERE id=? AND invite_digest=? AND invite_expires>? AND password_hash IS NULL`)
    .run(record, now, row.id, hash, now);
  if (activated.changes !== 1) reject(invalid);
  res.sendStatus(204);
}
