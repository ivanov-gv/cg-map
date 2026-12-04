// Share the trim, whitespace-collapse, and case fold; punctuation and accents remain significant.
export function normalizeStreetName(value) {
  return value.trim().split(/\s+/u).join(' ').toLowerCase();
}
