import { shopName } from '../shared/brand.js';
import express from 'express';
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { db } from './db.js';
import { authenticated, login, logout } from './auth.js';
import { activateAdmin, inviteAdmin, listAdmins, revokeAdmin, requestAdminReset, resetAdminPassword } from './admin-invitations.js';
import { FlowError } from './flow.js';
import {
  createSandboxOrder, refreshSandboxOrder, sandboxEnabled, sandboxOrders, SumUpError, sumupWebhook,
  sandboxAction, reconcileSandbox
} from './sumup.js';
import { allocations, history } from './sandbox-ledger.js';
import { cancelLive, liveReceipt, liveWebhook, reconcileLive, recordLiveReturn, refreshLive } from './sumup-live.js';
import { deliverNext, mailStatus } from './mail.js';
import { saveOrderDispatch, saveShippingSettings } from './shipping.js';
import { adminLink, callback, placeOrder, receipt, reconcile, refreshPayment } from './payments.js';
import {
  adminData, catalog, deleteProduct, integer, purchaseInfo, quote, reject,
  removePromotion, saveCoupon, saveOffer, saveProduct, setOrderStatus, updateStock
} from './commerce.js';

const dev = process.argv.includes('--dev');
export const app = express();
const server = createServer(app);
app.disable('x-powered-by');
if (process.env.RAILWAY_SERVICE_ID) app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
// Las notificaciones externas de los proveedores no usan la sesión de la tienda.
const flowForm = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 8 });
app.post('/api/flow/confirm', flowForm, async (req, res) => {
  await callback(req.body?.token, false);
  res.sendStatus(200);
});
app.post('/api/flow/return', flowForm, async (req, res) => {
  const key = await callback(req.body?.token, true);
  res.redirect(303, '/#pago=' + key);
});
app.post('/api/sumup/webhook', express.json({ limit: '8kb' }), async (req, res) => {
  await sumupWebhook(req.body);
  res.sendStatus(200);
});
app.post('/api/sumup/live/webhook', express.json({ limit: '8kb' }), async (req, res) => {
  await liveWebhook(req.body);
  res.sendStatus(200);
});
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method)) {
    const origin = req.headers.origin;
    const host = req.get('host');
    const allowedOrigins = [`http://${host}`, `https://${host}`, process.env.PUBLIC_ORIGIN];
    if (req.get('sec-fetch-site') === 'cross-site' || (origin && !allowedOrigins.includes(origin))) {
      reject('Origen de solicitud inválido.', 403);
    }
  }
  next();
});
app.use('/api', express.json({ limit: '64kb' }));

app.get('/api/health', (_req, res) => {
  db.prepare('SELECT 1 FROM settings LIMIT 1').get();
  res.json({ ok: true });
});
app.get('/api/catalog', (req, res) => res.json({ ...catalog(), sumupSandbox: sandboxEnabled && authenticated(req) }));
app.get('/api/informacion', (_req, res) => res.json(purchaseInfo()));
app.post('/api/quote', (req, res) => res.json(quote(req.body || {})));
app.post('/api/orders', async (req, res) => res.status(201).json(await placeOrder(req.body || {})));
app.post('/api/flow/receipt', (req, res) => res.json(receipt(req.body?.receipt)));
app.post('/api/sumup/live/receipt', async (req, res) => res.json(await liveReceipt(req.body?.receipt)));
app.get('/api/session', (req, res) => res.json({ authenticated: authenticated(req) }));
app.post('/api/login', login);
app.post('/api/logout', logout);
app.post('/api/activate-admin', activateAdmin);
app.post('/api/reset-admin-password', resetAdminPassword);

app.use('/api/admin', (req, _res, next) => {
  if (!authenticated(req)) reject('Inicia sesión para acceder al panel.', 401);
  next();
});
app.get('/api/admin/accounts', listAdmins);
app.post('/api/admin/invitations', inviteAdmin);
app.post('/api/admin/password-resets', requestAdminReset);
app.post('/api/admin/accounts/:id/revoke', revokeAdmin);
app.get('/api/admin', (_req, res) => res.json({
  ...adminData(),
  sumupSandbox: sandboxEnabled, sandboxOrders: sandboxEnabled ? sandboxOrders() : [],
  sandboxStock: sandboxEnabled ? Object.fromEntries(allocations().stock) : {}
}));
app.get('/api/admin/sumup/activity', (req, res) => {
  if (!sandboxEnabled) reject('Sandbox desactivado.', 403);
  res.json(history(req.query.reference, req.query.before));
});
app.post('/api/admin/sumup/checkouts/:reference/actions', async (req, res) => {
  res.json(await sandboxAction(req.params.reference, req.body || {}));
});
app.post('/api/admin/sumup/checkouts', async (req, res) => {
  res.status(201).json(await createSandboxOrder(req.body || {}));
});
app.post('/api/admin/sumup/checkouts/:reference/refresh', async (req, res) => {
  res.json(await refreshSandboxOrder(req.params.reference));
});

const idOf = req => integer(Number(req.params.id), 'Identificador', 1, Number.MAX_SAFE_INTEGER);
app.put('/api/admin/shipping', (req, res) => res.json(saveShippingSettings(req.body || {})));
app.put('/api/admin/orders/:id/dispatch', (req, res) => res.json(saveOrderDispatch(idOf(req), req.body || {})));
for (const [resource, save, remove] of [
  ['products', saveProduct, deleteProduct],
  ['offers', saveOffer, id => removePromotion('offers', id)],
  ['coupons', saveCoupon, id => removePromotion('coupons', id)]
]) {
  app.post('/api/admin/' + resource, (req, res) => res.status(201).json({ id: save(null, req.body || {}) }));
  app.put('/api/admin/' + resource + '/:id', (req, res) => res.json({ id: save(idOf(req), req.body || {}) }));
  app.delete('/api/admin/' + resource + '/:id', (req, res) => {
    remove(idOf(req));
    res.sendStatus(204);
  });
}
app.patch('/api/admin/products/:id/stock', (req, res) => res.json({ stock: updateStock(idOf(req), req.body || {}) }));
app.patch('/api/admin/orders/:id', (req, res) => {
  setOrderStatus(idOf(req), req.body?.status);
  res.sendStatus(204);
});
app.post('/api/admin/orders/:id/flow', async (req, res) => res.json(await adminLink(idOf(req))));
app.post('/api/admin/orders/:id/flow/refresh', async (req, res) => res.json(await refreshPayment(idOf(req))));
app.post('/api/admin/orders/:id/sumup/refresh', async (req, res) => {
  const { state, refunded } = await refreshLive(idOf(req));
  res.json({ state, refunded });
});
app.post('/api/admin/orders/:id/sumup/cancel', async (req, res) => {
  const { state } = await cancelLive(idOf(req), req.body?.reference);
  res.json({ state });
});
app.post('/api/admin/orders/:id/sumup/returns', (req, res) => {
  recordLiveReturn(idOf(req), req.body || {});
  res.sendStatus(204);
});
app.post('/api/admin/images', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '8mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) reject('Selecciona una imagen JPG, PNG o WebP.');
  let image;
  try {
    const source = sharp(req.body, { limitInputPixels: 28_000_000 });
    const metadata = await source.metadata();
    if (!['jpeg', 'png', 'webp'].includes(metadata.format)) reject('Formato de imagen inválido.');
    image = await source.rotate().resize(1500, 1500, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  } catch {
    reject('No se pudo leer la imagen. Usa JPG, PNG o WebP de hasta 8 MB.');
  }
  const id = randomBytes(16).toString('hex');
  db.prepare('INSERT INTO images (id, data) VALUES (?, ?)').run(id, image);
  res.status(201).json({ image: `/media/${id}.webp` });
});
app.get('/media/:image', (req, res) => {
  const match = /^([0-9a-f]{32})\.webp$/.exec(req.params.image);
  const found = match && db.prepare('SELECT data FROM images WHERE id = ?').get(match[1]);
  if (!found) return res.sendStatus(404);
  return res.set('Cache-Control', 'public, max-age=31536000, immutable').type('webp').send(Buffer.from(found.data));
});
app.use('/api', (_req, res) => res.status(404).json({ error: 'Recurso no disponible.' }));

if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: {
      middlewareMode: true, hmr: { server },
      // Mantener los bloqueos predeterminados de Vite y excluir los datos locales de la tienda.
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/data/**'] }
    },
    appType: 'spa'
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static(resolve('dist')));
  app.get(['/', '/admin', '/informacion'], (_req, res) => res.sendFile(resolve('dist/index.html')));
}

app.use((error, _req, res, _next) => {
  if (error instanceof FlowError || error instanceof SumUpError) return res.status(502).json({ error: error.message });
  if (error.status === 413) return res.status(413).json({ error: 'El archivo supera el tamaño permitido.' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Solicitud inválida.' });
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: error.message });
  console.error(error);
  return res.status(500).json({ error: 'Ocurrió un error. Inténtalo de nuevo.' });
});

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);
if (import.meta.main) {
  server.listen(port, host, () => console.log(`${shopName} · http://${host}:${port}`));
  const repeat = () => setTimeout(() => {
    Promise.all([reconcile(), reconcileSandbox(), reconcileLive()]).catch(() => console.warn('No se pudo revisar la cola de pagos.')).finally(repeat);
  }, 60_000).unref();
  repeat();
  if (mailStatus.enabled) {
    const send = () => setTimeout(() => {
      deliverNext().catch(() => console.warn('No se pudo revisar la cola de correo.')).finally(send);
    }, 5000).unref();
    send();
  }
}
