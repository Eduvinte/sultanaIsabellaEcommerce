import { isIP } from 'node:net';

function liveConfigured(env) {
  const { SUMUP_LIVE_API_KEY: key, SUMUP_LIVE_MERCHANT_CODE: merchant, PUBLIC_ORIGIN: origin } = env;
  const url = URL.canParse(origin) && new URL(origin);
  return Boolean(env.SUMUP_ENV === 'production' && env.SUMUP_LIVE_ENABLED === '1' &&
    env.SUMUP_SANDBOX_ENABLED === '0' && env.FLOW_ENABLED === '0' &&
    env.CURRENCY === 'CLP' && key?.trim() && key !== env.SUMUP_API_KEY &&
    merchant && /^[A-Z0-9]{5,16}$/.test(merchant) && merchant !== env.SUMUP_MERCHANT_CODE &&
    url && url.protocol === 'https:' && url.origin === origin && url.hostname.includes('.') &&
    !isIP(url.hostname) && !/\.(localhost|local|internal)$/.test(url.hostname));
}

export function liveReady(env) {
  return env.STORE_PREVIEW === '0' && liveConfigured(env);
}

// Configurar el comercio de producción no abre las ventas.
export const productionConfigured = liveConfigured(process.env);
export const sumupLive = liveReady(process.env);
export const liveMerchant = process.env.SUMUP_LIVE_MERCHANT_CODE;
export const liveRequested = process.env.SUMUP_ENV === 'production' || process.env.SUMUP_LIVE_ENABLED === '1';
