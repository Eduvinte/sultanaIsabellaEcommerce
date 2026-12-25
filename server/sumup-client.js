export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export class SumUpError extends Error {}

// Un intento fallido puede quedar dentro de un checkout aún pendiente.
export function declinedCheckout(data) {
  const attempts = data.transactions || [];
  return ['PENDING','FAILED'].includes(data.status) &&
    (data.status === 'FAILED' || attempts.length > 0) && attempts.every(t => t.status === 'FAILED');
}

export function unpaidCheckout(data) {
  return !data.transaction_code && (data.transactions || []).every(t => t.status === 'FAILED');
}

// Los dos campos de eventos pueden describir el mismo movimiento. Nunca se suman entre sí.
export function refundSummary(tx, total, prior) {
  const events = tx.events?.length ? tx.events : (tx.transaction_events || []).map(e => ({ ...e, type: e.event_type }));
  const refunds = events.filter(e => e.type === 'REFUND');
  const completed = refunds.filter(e => ['REFUNDED','SUCCESSFUL'].includes(e.status));
  const pending = refunds.some(e => !['REFUNDED','SUCCESSFUL','FAILED'].includes(e.status));
  const charge = ['CHARGEBACK','NON_COLLECTION'].includes(tx.simple_status) ||
    events.some(e => e.type === 'CHARGE_BACK' && e.status !== 'FAILED') ||
    tx.transaction_events?.some(e => e.event_type === 'CHARGE_BACK' && e.status !== 'FAILED');
  const reversed = tx.status === 'CANCELLED' || tx.simple_status === 'CANCELLED';
  const sum = completed.reduce((n, e) => n + e.amount, 0);
  const reported = tx.refunded_amount;
  if (completed.some(e => !Number.isSafeInteger(e.amount) || e.amount <= 0 ||
      (e.transaction_id && e.transaction_id !== tx.id) || (e.currency && e.currency !== 'CLP')) ||
      (reported != null && (!Number.isSafeInteger(reported) || reported < 0 ||
        (reported !== sum && !(tx.simple_status === 'REFUNDED' && !refunds.length))))) {
    throw new SumUpError('Los movimientos de reembolso requieren revisión.');
  }
  const amount = (sum || reported || 0) * 100;
  if (!Number.isSafeInteger(amount) || amount > total || amount < prior) {
    throw new SumUpError('El saldo de reembolsos requiere revisión.');
  }
  let state = 'PAID';
  if (charge) state = 'DISPUTED';
  else if (reversed) state = 'REVERSED';
  else if (pending) state = 'REFUND_PENDING';
  else if (!['SUCCESSFUL','REFUNDED'].includes(tx.status) ||
      ['REFUND_FAILED','FAILED','PENDING'].includes(tx.simple_status) ||
      (!amount && [tx.status,tx.simple_status].includes('REFUNDED'))) state = 'REVIEW';
  else if (amount === total) state = 'REFUNDED';
  else if (amount) state = 'PARTIAL';
  return { state, refunded: ['REFUNDED','PARTIAL'].includes(state) ? amount : prior };
}

export async function sumupRequest(key, path, body, method = body ? 'POST' : 'GET') {
  let response;
  try {
    response = await fetch('https://api.sumup.com' + path, {
      method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      if (method === 'POST' && path.endsWith('/refunds')) return;
      return await response.json();
    }
  } catch {
    // Los errores de red y las respuestas del proveedor no se exponen al navegador.
  }
  const status = response?.status;
  const message = status && status >= 400 ? 'SumUp rechazó la consulta (' + status + ').' : 'SumUp no respondió a tiempo.';
  throw Object.assign(new SumUpError(message), { http: status });
}

export function hostedUrl(data) {
  const url = URL.canParse(data.hosted_checkout_url) && new URL(data.hosted_checkout_url);
  if (!url || url.origin !== 'https://checkout.sumup.com' || url.username || url.password || !url.pathname.startsWith('/pay/')) {
    throw new SumUpError('SumUp no devolvió un enlace de pago válido.');
  }
  return url.href;
}
