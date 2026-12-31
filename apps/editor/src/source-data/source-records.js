// Transit lines are plain records in four lists, not GeoJSON. The Editor wraps each one as a feature without a shape, so
// sessions, forms and lists treat every object alike. The wrapper names the list it came from; the record stays as it is.
export const transitFile = 'transit-routes.json';

const recordKindByList = new Map([
  ['lines', 'line'],
  ['directions', 'direction'],
  ['variants', 'variant'],
  ['timingProfiles', 'timingProfile']
]);

export const wrappedRecord = (recordKind, record) => ({
  type: 'Feature',
  recordKind,
  geometry: null,
  properties: record
});

// An object as its source file has it: the record itself, or the GeoJSON feature.
export const sourceObjectOf = feature => (feature?.recordKind ? feature.properties : feature);

// The other way round.
export const featureOfSourceObject = (filename, sourceObject, recordKind) =>
  filename === transitFile ? wrappedRecord(recordKind, sourceObject) : sourceObject;

export const kindOf = feature => feature.recordKind ?? feature.properties.kind;

// Returns the file as a FeatureCollection, whatever its format.
export function collectionOf(filename, parsed) {
  if (filename !== transitFile) return parsed;
  const features = [...recordKindByList].flatMap(([listName, recordKind]) => {
    const records = parsed?.[listName];
    return Array.isArray(records) ? records.map(record => wrappedRecord(recordKind, record)) : [];
  });
  return {type: 'FeatureCollection', entitySchemaVersion: parsed?.entitySchemaVersion, features};
}
