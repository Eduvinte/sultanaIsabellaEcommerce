import { shopName } from '../shared/brand.js';
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const { FLOW_API_KEY: apiKey, FLOW_SECRET_KEY: secret } = process.env;
export const environment = process.env.FLOW_ENV;
const endpoint = environment === 'production' ? 'https://www.flow.cl/api'
  : environment === 'sandbox' ? 'https://sandbox.flow.cl/api' : null;
const origin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, '');

function publicOrigin() {
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  return url.protocol === 'https:' && url.origin === origin && url.hostname.includes('.')
    && !isIP(url.hostname) && !/\.(localhost|local|internal)$/.test(url.hostname);
}

export const configured = Boolean(endpoint && apiKey && secret);
export const enabled = configured && process.env.FLOW_ENABLED === '1' && process.env.STORE_PREVIEW !== '1'
  && process.env.CURRENCY === 'CLP' && publicOrigin();

export class FlowError extends Error {
  constructor(http, code) {
    super('No fue posible verificar la operación con Flow.');
    this.http = http;
    this.code = code;
  }
}

async function request(path, fields, post = false) {
  if (!configured) throw new FlowError();
  const params = { ...fields, apiKey };
  const message = Object.keys(params).sort().map(key => key + params[key]).join('');
  const s = createHmac('sha256', secret).update(message).digest('hex');
  const form = new URLSearchParams({ ...params, s });
  try {
    const response = await fetch(endpoint + path + (post ? '' : '?' + form), {
      method: post ? 'POST' : 'GET', body: post ? form : undefined,
      signal: AbortSignal.timeout(7000), redirect: 'error'
    });
    const data = await response.json();
    if (!response.ok || !data || data.code) {
      throw new FlowError(response.status, Number(data?.code) || undefined);
    }
    return data;
  } catch (error) {
    // El error de red original puede incluir la URL firmada.
    throw error instanceof FlowError ? error : new FlowError();
  }
}

export async function checkCredentials() {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago' }).format(new Date());
  const result = await request('/payment/getTransactions', { date, limit: 1 });
  if (!Array.isArray(result.data)) throw new FlowError();
}

export async function createPayment({ reference, email, total }) {
  if (!enabled || !Number.isSafeInteger(total / 100) || total <= 0) throw new FlowError();
  const data = await request('/payment/create', {
    commerceOrder: reference, subject: shopName + ' · ' + reference,
    amount: total / 100, currency: 'CLP', email, timeout: 1800,
    urlConfirmation: origin + '/api/flow/confirm', urlReturn: origin + '/api/flow/return'
  }, true);
  if (!URL.canParse(data.url) || typeof data.token !== 'string' || !data.token || data.token.length > 512
    || !/^[1-9]\d*$/.test(String(data.flowOrder))) throw new FlowError();
  const url = new URL(data.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || !/(^|\.)flow\.cl$/.test(url.hostname)) throw new FlowError();
  url.searchParams.set('token', data.token);
  return { checkoutUrl: url.href, token: data.token, flowOrder: String(data.flowOrder) };
}

export function paymentStatus({ token, reference }) {
  return token ? request('/payment/getStatus', { token })
    : request('/payment/getStatusByCommerceId', { commerceId: reference });
}
