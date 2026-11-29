// The POIs that are summits (#517) are matched by entity ID: the same OSM object is published in places.geojson as a
// POI and in summits.geojson as a peak. The places seeder can call summitPoiEntityIds() to drop exactly these POIs.
const movedTagFields = [
  'name:en', 'name:sr-Latn', 'phone', 'website', 'email', 'opening_hours', 'wheelchair',
  'cuisine', 'wikidata', 'wikipedia', 'level', 'visibilityOverride'
];

// Return a Map from a POI's entity ID to the POI that lives on a summit object.
export function summitPoisByEntityId(places, summits) {
  const summitIds = new Set(summits.features.map(feature => feature.properties.entityId));
  return new Map(places.features
    .filter(feature => summitIds.has(feature.properties.entityId))
    .map(feature => [feature.properties.entityId, feature]));
}

// The identity set the version-5 places seeder removes from places.geojson.
export function summitPoiEntityIds(places, summits) {
  return new Set(summitPoisByEntityId(places, summits).keys());
}

// Copy the POI's stated tags onto the summit object. The object keeps its own OSM name; a POI name is used only when
// the summit has none. An icon is stored where it is shown, at the POI's reviewed position.
export function movedPoiProperties(poi, summitProperties, rules, streetEntityId) {
  const properties = {};
  const {kind} = poi.properties;
  const hasStatedPoiKind = rules.properties.poiKind?.enum.includes(kind) === true;
  // Tag and icon fields require poiKind in the contract; an unsupported kind cannot carry them.
  if (!hasStatedPoiKind) return properties;
  properties.poiKind = kind;
  if (Array.isArray(poi.geometry?.coordinates)) properties.iconPoint = poi.geometry.coordinates;
  if (summitProperties.name === undefined && poi.properties.name !== undefined) properties.name = poi.properties.name;
  for (const field of movedTagFields) {
    if (poi.properties[field] !== undefined) properties[field] = poi.properties[field];
  }
  if (streetEntityId !== undefined) {
    properties['addr:streetEntityId'] = streetEntityId;
    if (poi.properties['addr:housenumber'] !== undefined) {
      properties['addr:housenumber'] = poi.properties['addr:housenumber'];
    }
  }
  return properties;
}
