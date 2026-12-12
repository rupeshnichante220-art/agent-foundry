export function capitalize(s) {
  if (typeof s !== 'string') throw new TypeError('capitalize expects a string');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
