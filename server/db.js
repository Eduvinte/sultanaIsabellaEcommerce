import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { demoCoupon } from '../shared/brand.js';

const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
export const dataDir = resolve(process.env.DATA_DIR || mount || 'data');
if (process.env.RAILWAY_SERVICE_ID && (!mount || resolve(mount) !== dataDir)) {
  throw new Error('Monta un volumen de Railway en DATA_DIR antes de iniciar la tienda.');
}
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
// No renombrar una base existente ni desvincular sus archivos WAL.
const previousFile = resolve(dataDir, 'sultana.sqlite');
export const db = new DatabaseSync(existsSync(previousFile) ? previousFile : resolve(dataDir, 'celisa.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0), stock INTEGER NOT NULL CHECK (stock >= 0),
    image TEXT NOT NULL, published INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL UNIQUE REFERENCES products(id),
    price INTEGER NOT NULL CHECK (price > 0), starts TEXT, ends TEXT, active INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS coupons (
    id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL, value INTEGER NOT NULL, minimum INTEGER NOT NULL,
    max_uses INTEGER, uses INTEGER NOT NULL DEFAULT 0, starts TEXT, ends TEXT, active INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, reference TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL,
    lines TEXT NOT NULL, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, currency TEXT NOT NULL,
    coupon_id INTEGER REFERENCES coupons(id) ON DELETE SET NULL, coupon_code TEXT,
    status TEXT NOT NULL DEFAULT 'Pendiente', created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS flow_payments (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id),
    environment TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
    flow_order TEXT, token TEXT UNIQUE, checkout_url TEXT,
    state TEXT NOT NULL DEFAULT 'Pendiente', checked_at INTEGER NOT NULL,
    UNIQUE(environment, flow_order)
  );
  CREATE INDEX IF NOT EXISTS flow_pending ON flow_payments(state, environment, checked_at);
  CREATE TABLE IF NOT EXISTS sumup_payments (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id),
    merchant TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
    checkout_id TEXT UNIQUE, checkout_url TEXT, transaction_code TEXT UNIQUE,
    state TEXT NOT NULL DEFAULT 'Pendiente', deadline TEXT NOT NULL, checked_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sumup_pending ON sumup_payments(state, merchant, checked_at);
  CREATE TABLE IF NOT EXISTS order_conditions (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id),
    version TEXT NOT NULL, terms TEXT NOT NULL, accepted_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS order_returns (
    id TEXT PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES sumup_payments(order_id),
    amount INTEGER NOT NULL CHECK(amount > 0), baseline INTEGER NOT NULL,
    reason TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER, resolution TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS order_open_return ON order_returns(order_id) WHERE closed IS NULL;
  CREATE TABLE IF NOT EXISTS order_mail (
    id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
    event TEXT NOT NULL, payload TEXT, created INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'Pendiente', attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt INTEGER NOT NULL, provider_id TEXT, UNIQUE(order_id,event)
  );
  CREATE INDEX IF NOT EXISTS mail_pending ON order_mail(state,next_attempt);
  CREATE TABLE IF NOT EXISTS sumup_sandbox_orders (
    reference TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, merchant TEXT NOT NULL,
    lines TEXT NOT NULL, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, coupon TEXT,
    checkout_id TEXT UNIQUE, checkout_url TEXT, state TEXT NOT NULL DEFAULT 'CREATING',
    created TEXT NOT NULL, verified_at TEXT, notified_at TEXT, transaction_code TEXT
  );
  CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY, data BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS admin_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE,
    password_hash TEXT, invite_digest TEXT UNIQUE, invite_expires INTEGER,
    invited_at INTEGER NOT NULL, activated_at INTEGER, mail_id TEXT,
    CHECK ((password_hash IS NULL AND invite_digest IS NOT NULL AND invite_expires IS NOT NULL AND activated_at IS NULL)
        OR (password_hash IS NOT NULL AND invite_digest IS NULL AND invite_expires IS NULL AND activated_at IS NOT NULL))
  );
  CREATE TABLE IF NOT EXISTS admin_password_resets (
    admin_id INTEGER PRIMARY KEY REFERENCES admin_accounts(id) ON DELETE CASCADE,
    token_digest TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, mail_id TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
`);

export function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Los pedidos previos conservan su importe sin asumir un método de entrega.
transaction(() => {
  // Las sesiones anteriores pertenecen a la única cuenta principal (admin_id nulo).
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'admin_id')) {
    db.exec('ALTER TABLE sessions ADD COLUMN admin_id INTEGER REFERENCES admin_accounts(id) ON DELETE CASCADE');
  }
  const payments = db.prepare('PRAGMA table_info(sumup_payments)').all().map(c => c.name);
  for (const [name, type] of Object.entries({
    declined: 'INTEGER NOT NULL DEFAULT 0', tx_id: 'TEXT', refunded: 'INTEGER NOT NULL DEFAULT 0'
  })) {
    if (!payments.includes(name)) db.exec('ALTER TABLE sumup_payments ADD COLUMN ' + name + ' ' + type);
  }
  for (const table of ['orders', 'sumup_sandbox_orders']) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name);
    for (const [name, type] of Object.entries({
      delivery: 'TEXT', shipping_fee: 'INTEGER NOT NULL DEFAULT 0', dispatch: 'TEXT'
    })) {
      if (!columns.includes(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type);
    }
  }
});

if (process.env.DEMO_CATALOG !== '0') {
  transaction(() => {
    if (db.prepare("SELECT 1 FROM settings WHERE key = 'seeded'").get()) return;
    const add = db.prepare(`
      INSERT INTO products (sku, name, category, description, price, stock, image, published)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `);
    add.run('CJ-AR-001', 'Aretes Plata Martillada', 'Aretes', 'Aretes ovalados de plata 950 con textura martillada y gancho fino. La superficie irregular recoge la luz en cada movimiento.', 149000, 18, '/images/aretes.webp');
    const necklace = add.run('CJ-CL-001', 'Collar Perla Gota', 'Collares', 'Cadena fina de plata 950 con un dije de perla en forma de gota. Una pieza delicada para usar sola o con otros collares.', 179000, 14, '/images/collar.webp');
    add.run('CJ-AN-001', 'Anillo Cobre y Ámbar', 'Anillos', 'Anillo de cobre de perfil irregular con un cabujón color ámbar. El metal pulido resalta el contraste con la piedra.', 159000, 4, '/images/anillo.webp');
    add.run('CJ-PU-001', 'Pulsera Bronce Aura', 'Pulseras', 'Brazalete abierto de bronce cepillado con líneas grabadas que recorren su superficie.', 169000, 10, '/images/pulsera.webp');
    db.prepare('INSERT INTO offers (product_id, price, active) VALUES (?, ?, 1)').run(necklace.lastInsertRowid, 149000);
    db.prepare("INSERT INTO coupons (code, kind, value, minimum, active) VALUES (?, 'percent', 10, 0, 1)").run(demoCoupon);
    db.prepare("INSERT INTO settings VALUES ('seeded', '1')").run();
  });
}

// Solo actualiza los identificadores de muestra. Las líneas históricas quedan intactas.
transaction(() => {
  if (db.prepare("SELECT 1 FROM settings WHERE key='celisa_brand_v1'").get()) return;
  if (db.prepare("SELECT 1 FROM settings WHERE key='seeded'").get()) {
    const update = db.prepare('UPDATE OR IGNORE products SET sku=? WHERE sku=? AND image=?');
    for (const [id, photo] of [['AR','aretes'],['CL','collar'],['AN','anillo'],['PU','pulsera']]) {
      update.run('CJ-' + id + '-001', 'SI-' + id + '-001', '/images/' + photo + '.webp');
    }
    db.prepare(`UPDATE OR IGNORE coupons SET code=? WHERE code='ISABELLA10'
      AND kind='percent' AND value=10 AND minimum=0 AND max_uses IS NULL AND starts IS NULL AND ends IS NULL`).run(demoCoupon);
  }
  db.prepare("INSERT INTO settings VALUES ('celisa_brand_v1','1')").run();
});
