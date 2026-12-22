export const categories = ['Aretes', 'Collares', 'Anillos', 'Pulseras'];

export function money(cents, currency = 'MXN') {
  const locale = currency === 'CLP' ? 'es-CL' : 'es-MX';
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}
