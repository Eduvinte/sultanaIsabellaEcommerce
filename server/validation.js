export function reject(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function text(value, label, max, required = true) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length > max || (required && !result)) reject(`Revisa el campo «${label}».`);
  return result;
}

export function integer(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) reject(`Revisa el campo «${label}».`);
  return value;
}
