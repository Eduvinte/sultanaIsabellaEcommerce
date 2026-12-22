export const categories = ['Aretes', 'Collares', 'Anillos', 'Pulseras'];

export function money(cents, currency = 'MXN') {
  return new Intl.NumberFormat('es-MX', { style: 'currency', currency }).format(cents / 100);
}
