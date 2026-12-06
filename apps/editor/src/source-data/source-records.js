// Transit records and turn restrictions are not GeoJSON; wrapping them keeps source identities available to the Editor.
const recordLists = new Map([
  [
    'transit-routes.json',
    ['routes', 'lines', 'directions', 'variants', 'timingProfiles']
  ],
  ['turn-restrictions.json', ['restrictions']]
]);

// Returns the file as a FeatureCollection, whatever its format.
export function collectionOf(filename, parsed) {
  const listNames = recordLists.get(filename);
  if (!listNames) return parsed;
  const records = listNames.flatMap(listName => {
    const recordsInList = parsed?.[listName];
    return Array.isArray(recordsInList) ? recordsInList : [];
  });
  return {
    type: 'FeatureCollection',
    entitySchemaVersion: parsed?.entitySchemaVersion,
    features: records.map(record => ({type: 'Feature', geometry: null, properties: record}))
  };
}
