export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export class SumUpError extends Error {}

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
