export function capitalize(s) {
  if (typeof s !== 'string') throw new TypeError('capitalize expects a string');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function slugify(str) {
  if (typeof str !== 'string') throw new TypeError('slugify expects a string');
  
  // Normalize Unicode to ASCII (e.g., 'Café' → 'cafe')
  const normalized = str.normalize('NFD').replace(/\p{M}/gu, '');
  
  // Convert to lowercase, replace non-alphanumeric with hyphens
  let slug = normalized.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  
  // Remove leading/trailing hyphens
  slug = slug.replace(/^-+|-+$/g, '');
  
  return slug;
}
