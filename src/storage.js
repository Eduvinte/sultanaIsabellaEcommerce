export const cartKey = 'celisa-bolsa';
export const paymentKey = 'celisa-pago';
export const sandboxKey = 'celisa-sumup';

// Conserva bolsas y retornos de pago iniciados antes del cambio de marca.
export function migrateStorage(local, session) {
  for (const [store, oldKey, key] of [
    [local, 'sultana-bolsa', cartKey],
    [session, 'sultana-pago', paymentKey],
    [session, 'sultana-sumup', sandboxKey]
  ]) {
    const existing = store.getItem(oldKey);
    if (existing === null) continue;
    if (store.getItem(key) === null) store.setItem(key, existing);
    store.removeItem(oldKey);
  }
}
