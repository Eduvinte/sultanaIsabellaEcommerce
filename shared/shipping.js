import { communes, regions } from './chile.js';

export const origin = '13301';
export const deliveryModes = {
  home: 'Despacho a domicilio',
  pickup: 'Retiro en Colina',
  collect: 'Envío por pagar'
};

// Referencia comercial de la tienda, incluida la preparación de 1 a 2 días hábiles.
const distantRegions = ['01','02','03','11','12','15'];
export const estimates = {
  home: '2 a 4 días hábiles',
  distant: '5 a 17 días hábiles',
  pickup: '1 a 2 días hábiles'
};
export function deliveryEstimate(method, commune) {
  if (method === 'pickup') return estimates.pickup;
  if (!commune) return null;
  return distantRegions.includes(commune.slice(0,2)) ? estimates.distant : estimates.home;
}

// Las reglas se editan en pesos. Al cotizar se convierten a las unidades internas de la tienda.
export function initialRates() {
  const rates = {};
  for (const id of Object.keys(regions)) {
    const distant = distantRegions.includes(id);
    rates[id] = id === '13' ? 3120 : distant ? 5420 : 4160;
  }
  return { version: 0, rates, exceptions: {}, pickup: true, collect: false, freeFrom: null };
}

export function deliveryPrice(config, method, commune, goods) {
  if (!config) return null;
  if (method === 'pickup') return config.pickup ? { method, origin, commune: origin, fee: 0 } : null;
  if (!['home','collect'].includes(method) || typeof commune !== 'string' || !Object.hasOwn(communes, commune)) return null;
  const override = Object.hasOwn(config.exceptions, commune);
  const pesos = override ? config.exceptions[commune] : config.rates[commune.slice(0,2)];
  if (!Number.isSafeInteger(pesos) || pesos < 0) return null;
  if (method === 'collect') return config.collect ? { method, origin, commune, fee: 0 } : null;
  const free = config.freeFrom != null && goods >= config.freeFrom * 100;
  return { method, origin, commune, fee: free ? 0 : pesos * 100, base: pesos * 100, free, override };
}

export const deliveryTotal = order => order.subtotal - order.discount + (order.delivery?.fee ?? 0);
