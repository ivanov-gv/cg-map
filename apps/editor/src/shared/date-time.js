// Whether a text is a moment as the changeset contract writes it: a date with a time and its offset from UTC.
export const isDateTime = value =>
  typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
