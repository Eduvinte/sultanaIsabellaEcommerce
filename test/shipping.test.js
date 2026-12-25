import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { regions, communes } from '../shared/chile.js';
import { deliveryEstimate, deliveryPrice, deliveryTotal } from '../shared/shipping.js';

const dir = mkdtempSync(join(tmpdir(), 'cj-ship-'));
Object.assign(process.env, { DATA_DIR: dir, DEMO_CATALOG: '1', CURRENCY: 'CLP', RAILWAY_SERVICE_ID: '',
  STORE_PREVIEW: '0', FLOW_ENABLED: '0', FLOW_API_KEY: '', FLOW_SECRET_KEY: '' });
const { db } = await import('../server/db.js');
const { adminData, quote, order, setOrderStatus } = await import('../server/commerce.js');
const { shippingSettings, saveShippingSettings, saveOrderDispatch } = await import('../server/shipping.js');
test.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(() => db.prepare("DELETE FROM settings WHERE key='shipping_clp'").run());
const delivery = { method: 'home', commune: '13101', address: 'Test 123', recipient: 'Prueba', phone: '+56 9 1234 5678' };
const cart = { items: [{ id: 1, quantity: 1 }], code: 'CELISA10', delivery };
const purchase = () => ({ ...cart, token: randomUUID(), name: 'Prueba', email: 'test@example.test', expectedTotal: 446100 });

test('plazos estimados con preparación por tipo de entrega y destino', () => {
  assert.equal(deliveryEstimate('home', ''), null);
  assert.equal(deliveryEstimate('pickup'), '1 a 2 días hábiles');
  assert.equal(deliveryEstimate('home', '13101'), '2 a 4 días hábiles');
  assert.equal(deliveryEstimate('home', '12101'), '5 a 17 días hábiles');
  assert.equal(deliveryEstimate('collect', '01101'), '5 a 17 días hábiles');
});

test('las 346 comunas se calculan por región y coinciden con las muestras desde Colina', () => {
  assert.equal(Object.keys(regions).length, 16);
  assert.equal(Object.keys(communes).length, 346);
  for (const code of Object.keys(communes)) {
    assert.ok(regions[code.slice(0, 2)]);
    assert.ok(deliveryPrice(shippingSettings(), 'home', code, 150000).fee > 0);
  }
  for (const [commune, pesos] of Object.entries({ '13101': 3120, '05101': 4160, '08101': 4160, '02101': 5420, '12101': 5420 })) {
    const result = quote({ ...cart, delivery: { ...delivery, commune, fee: 1, region: '13' } });
    assert.equal(result.delivery.fee, pesos * 100);
    assert.equal(result.total, (pesos + 1341) * 100);
  }
});

test('el precio comunal prevalece, el mínimo se calcula después del cupón y se respeta la cobertura', () => {
  const config = saveShippingSettings({ ...shippingSettings(), freeFrom: 1400, pickup: false, collect: true,
    exceptions: { '13101': 2500, '05101': null } });
  assert.deepEqual(shippingSettings(), config);
  assert.equal(quote(cart).total, 384100);
  assert.equal(quote({ ...cart, code: '' }).total, 149000);
  assert.equal(deliveryPrice(config, 'home', '13101', 140000).fee, 0);
  assert.equal(quote({ ...cart, delivery: { ...delivery, method: 'collect' } }).total, 134100);
  for (const mode of [{ method: 'pickup' }, { method: 'collect', commune: '05101' },
    { method: 'home', commune: '05101' }, { method: 'home', commune: '99999' }, { method: 'invalid' }]) {
    assert.throws(() => quote({ ...cart, code: '', delivery: mode }), { status: 409 });
  }
});

test('validación de tarifas, concurrencia y pedidos sin dirección o manipulados', () => {
  const config = shippingSettings();
  for (const patch of [{ rates: {} }, { rates: { ...config.rates, '13': -1 } }, { pickup: 'sí' },
    { exceptions: { '00000': 2000 } }, { freeFrom: 1.5 }, { exceptions: { '13101': -10 } }]) {
    assert.throws(() => saveShippingSettings({ ...config, ...patch }), { status: 400 });
  }
  saveShippingSettings(config);
  assert.throws(() => saveShippingSettings(config), { status: 409 });
  const before = adminData();
  for (const patch of [{ delivery: null }, { delivery: { ...delivery, address: '' } },
    { delivery: { ...delivery, phone: 'x' } }, { expectedTotal: 134100 }, { delivery: { method: 'collect' } }]) {
    assert.throws(() => order({ ...purchase(), ...patch }));
  }
  assert.deepEqual(adminData(), before);
});

test('un pedido guarda el destino y el pago en sucursal no altera el total', () => {
  const body = purchase();
  const saved = order(body);
  assert.equal(saved.total, 446100);
  assert.equal(order(body).id, saved.id);
  assert.throws(() => order({ ...body, delivery: { method: 'pickup' } }));
  assert.throws(() => saveOrderDispatch(saved.id, { carrier: 'Otro' }));
  setOrderStatus(saved.id, 'Confirmado');
  saveOrderDispatch(saved.id, { carrier: 'CorreosChile', cost: 3500, tracking: '123' });
  const row = adminData().orders.find(r => r.id === saved.id);
  assert.equal(row.delivery.address, delivery.address);
  assert.equal(row.dispatch.cost, 3500);
  assert.equal(deliveryTotal(row), 446100);
  assert.equal(JSON.stringify(quote(cart)).includes('Test 123'), false);
});
