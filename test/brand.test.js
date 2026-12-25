import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxReference, instagramUrl, shopName } from '../shared/brand.js';
import { storeInfo } from '../server/store-info.js';
import { migrateStorage, cartKey, paymentKey, sandboxKey } from '../src/storage.js';

test('el nombre de fantasía aparece una sola vez y el vendedor solo se identifica al autorizarlo', () => {
  const env = { SELLER_NAME: shopName, SELLER_RUT: 'PRUEBA', SELLER_ADDRESS: 'Calle ficticia' };
  const draft = storeInfo(env);
  assert.equal(draft.ready, false);
  assert.doesNotMatch(JSON.stringify(draft), /PRUEBA|Calle ficticia/);
  const published = storeInfo({ ...env, SELLER_PUBLIC: '1' });
  assert.equal(published.ready, true);
  assert.equal(published.sections[0].items[0][1], shopName + ' · RUT PRUEBA · Domicilio legal en Calle ficticia');
  assert.notEqual(draft.version, published.version);
});

test('Celisa conserva bolsas, pagos, enlaces previos e Instagram', () => {
  function storage(values) {
    return { getItem: k => values[k] ?? null, setItem: (k, v) => { values[k] = v; }, removeItem: k => delete values[k] };
  }
  const local = storage({ 'sultana-bolsa': '{"1":2}' });
  const session = storage({ 'sultana-pago': 'old', 'sultana-sumup': 'old', [sandboxKey]: 'new' });
  migrateStorage(local, session);
  migrateStorage(local, session);
  assert.equal(local.getItem(cartKey), '{"1":2}');
  assert.equal(session.getItem(paymentKey), 'old');
  assert.equal(session.getItem(sandboxKey), 'new');
  assert.equal(local.getItem('sultana-bolsa'), null);
  for (const prefix of ['SI', 'CJ']) assert.match(prefix + '-TEST-1234567890ABCDEF', sandboxReference);
  assert.equal(instagramUrl, 'https://www.instagram.com/sultana_isabella/');
});

test('la base anterior conserva inventario, historial y códigos personalizados al cambiar de marca', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cj-migration-'));
  Object.assign(process.env, { DATA_DIR: dir, DEMO_CATALOG: '1', RAILWAY_SERVICE_ID: '' });
  const { db } = await import('../server/db.js');
  db.exec(`DELETE FROM settings WHERE key='celisa_brand_v1';
    UPDATE products SET sku=REPLACE(sku,'CJ-','SI-'), stock=7;
    UPDATE products SET sku='PROPIO' WHERE id=2;
    UPDATE coupons SET code='ISABELLA10', uses=3;
    INSERT INTO sumup_sandbox_orders(reference,request_id,merchant,lines,subtotal,discount,coupon,created)
      VALUES ('SI-TEST-1234567890ABCDEF','old','MTEST001','[]',149000,14900,'ISABELLA10','2026-01-01');`);
  db.close();
  renameSync(join(dir, 'celisa.sqlite'), join(dir, 'sultana.sqlite'));
  const { db: reopened } = await import('../server/db.js?reopened');
  t.after(() => { reopened.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(reopened.prepare('SELECT sku, stock FROM products ORDER BY id').all().map(r => [r.sku, r.stock]),
    [['CJ-AR-001',7],['PROPIO',7],['CJ-AN-001',7],['CJ-PU-001',7]]);
  assert.equal(reopened.prepare("SELECT uses FROM coupons WHERE code='CELISA10'").get().uses, 3);
  assert.equal(reopened.prepare("SELECT coupon FROM sumup_sandbox_orders WHERE reference='SI-TEST-1234567890ABCDEF'").get().coupon, 'ISABELLA10');
});
