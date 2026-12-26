export const categories = {
  food: 'Eat & drink',
  sights: 'See & do',
  shops: 'Shops',
  stay: 'Stay',
  essentials: 'Essentials'
};
const cyrillicTransliteration = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  ђ: 'dj',
  е: 'e',
  ж: 'z',
  з: 'z',
  и: 'i',
  ј: 'j',
  к: 'k',
  л: 'l',
  љ: 'lj',
  м: 'm',
  н: 'n',
  њ: 'nj',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  ћ: 'c',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'c',
  ч: 'c',
  џ: 'dz',
  ш: 's',
  й: 'i',
  ы: 'y',
  ь: '',
  ъ: '',
  я: 'ya',
  ю: 'yu',
  щ: 'sh',
  э: 'e'
};
// Normalizes Latin and Cyrillic search text without changing the source listing.
export const normalizeSearchText = text =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ђ|đ/g, 'dj')
    .replace(/[а-яјљњћџ]/g, character => cyrillicTransliteration[character] ?? character)
    .trim();
// One app-owned search green. MapLibre paint values cannot read CSS variables, so the stylesheet mirrors this value.
export const SEARCH_HIGHLIGHT_COLOR = '#2e7d32';

// A null category includes every place; a named category includes only its listings.
export function matchesPlaceCategory(feature, category) {
  return category === null || feature.properties.category === category;
}

// Search combines category eligibility with the listing's searchable text.
export function matchesPlaceSearch(feature, query, category) {
  if (!matchesPlaceCategory(feature, category)) return false;
  const properties = feature.properties;
  const searchableText = [
    properties.name,
    properties['name:en'],
    properties.kind,
    properties['addr:street']
  ].join(' ');
  return normalizeSearchText(searchableText).includes(normalizeSearchText(query));
}

// The base marker source shows every place in the active category. A query adds results without removing other places.
export function placesForMapLayer(places, category) {
  return places.filter(feature => matchesPlaceCategory(feature, category));
}

// Transport draws its own bus stop markers, so the place symbols omit bus stops while it is enabled.
export function placesExcludingCategory(places, category) {
  return places.filter(feature => feature.properties?.category !== category);
}

// Every query word must start a word in the street name.
export function matchesStreetName(name, query) {
  const queryWords = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  const nameWords = normalizeSearchText(name).split(/\s+/).filter(Boolean);
  if (!queryWords.length || !nameWords.length) return false;
  return queryWords.every(queryWord => nameWords.some(nameWord => nameWord.startsWith(queryWord)));
}

// One result per matching named street with its canonical position and focus target.
export function collectStreetCandidates({streets = [], query = '', locateEntity, focusEntity}) {
  const candidates = [];
  for (const street of streets) {
    const name = street.facts?.name;
    if (typeof name !== 'string' || !matchesStreetName(name, query)) continue;
    const location = locateEntity?.(street.entityId);
    if (!location) continue;
    const entityId = street.entityId;
    const feature = {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [...location.point]},
      properties: {entityId, kind: 'street', name}
    };
    candidates.push({
      kind: 'street',
      id: entityId,
      entityId,
      label: name,
      name,
      feature,
      facts: street.facts,
      links: street.links,
      coordinates: [...location.point],
      bounds: location.bounds,
      focus: focusEntity?.(entityId) ?? null
    });
  }
  return candidates;
}

// Numbered addresses use their linked street when available; entrance references stay with their building owner.
export function collectAddressCandidates({addressedEntities = [], streets = [], query = '', locateEntity, focusEntity}) {
  const streetsById = new Map(streets.map(street => [street.entityId, street]));
  const entranceReferencesByBuildingId = new Map();
  for (const entity of addressedEntities) {
    const buildingEntityId = entity.links?.buildingEntityId;
    const reference = entity.facts?.ref;
    if (entity.kind !== 'entrance' || typeof buildingEntityId !== 'string' || typeof reference !== 'string') continue;
    if (!reference.trim()) continue;
    const references = entranceReferencesByBuildingId.get(buildingEntityId) ?? [];
    references.push(`Ulaz ${reference}`);
    entranceReferencesByBuildingId.set(buildingEntityId, references);
  }

  const candidates = [];
  for (const entity of addressedEntities) {
    if (entity.kind !== 'building' && entity.kind !== 'address') continue;
    const houseNumber = entity.facts?.['addr:housenumber'];
    const street = streetsById.get(entity.links?.['addr:streetEntityId']);
    const streetName = street?.facts?.name;
    const hasHouseNumber = typeof houseNumber === 'string' && Boolean(houseNumber.trim());
    const hasStreetName = typeof streetName === 'string' && Boolean(streetName.trim());
    const entranceReferences = entranceReferencesByBuildingId.get(entity.entityId) ?? [];
    if (!hasHouseNumber && !entranceReferences.length) continue;
    const label = hasStreetName && hasHouseNumber
      ? `${streetName} ${houseNumber}`
      : hasHouseNumber
        ? `Building ${houseNumber}`
        : 'Building';
    if (!matchesStreetName(label, query) && !entranceReferences.some(reference => matchesStreetName(reference, query)))
      continue;
    const location = locateEntity?.(entity.entityId);
    if (!location) continue;
    const kind = hasStreetName ? entity.kind : 'building';
    const feature = {
      type: 'Feature',
      geometry: {type: 'Point', coordinates: [...location.point]},
      properties: {entityId: entity.entityId, kind, name: label}
    };
    candidates.push({
      kind,
      id: entity.entityId,
      entityId: entity.entityId,
      label,
      feature,
      facts: entity.facts,
      links: entity.links,
      relatedStreetName: hasStreetName ? streetName : undefined,
      coordinates: [...location.point],
      focus: focusEntity?.(entity.entityId) ?? null
    });
  }
  return candidates;
}

// Places supplied here already satisfy the active query and category; the app keeps this set between camera moves.
export function collectSearchResults({
  places = [],
  streets = [],
  addressedEntities = [],
  query = '',
  category = null,
  markerKeys = new Map(),
  locateEntity,
  focusEntity
}) {
  const results = places.map(feature => ({
    kind: 'place',
    id: feature.properties.entityId,
    markerKey: markerKeys.get(feature.properties.entityId) ?? feature.properties.entityId,
    feature,
    coordinates: feature.geometry.coordinates
  }));
  if (category !== null || !normalizeSearchText(query)) return results;
  results.push(...collectStreetCandidates({streets, query, locateEntity, focusEntity}));
  results.push(...collectAddressCandidates({addressedEntities, streets, query, locateEntity, focusEntity}));
  return results;
}

// Only distance changes when the camera or usable fix moves, so ranking stays separate from candidate collection.
// The centre still orders rows without a fix, but it must never be presented as the person's location.
export function rankSearchResults(results, center, {limit = 40, origin = null} = {}) {
  const rankOrigin = origin ?? center;
  return results
    .map(result => {
      let distanceCoordinates = result.coordinates;
      if (result.bounds) {
        const [southWest, northEast] = result.bounds;
        distanceCoordinates = [
          Math.max(southWest[0], Math.min(northEast[0], rankOrigin[0])),
          Math.max(southWest[1], Math.min(northEast[1], rankOrigin[1]))
        ];
      }
      // shortcut: bounds include empty space, retain entity geometry to calculate exact shape distance.
      const kilometres = distanceKilometres(rankOrigin, distanceCoordinates);
      return {
        ...result,
        distanceKilometres: kilometres,
        distanceText: origin ? formatDistance(kilometres) : ''
      };
    })
    .sort((first, second) => first.distanceKilometres - second.distanceKilometres)
    .slice(0, limit);
}

// Pure convenience for callers that hold unfiltered places and canonical street entities.
export function selectSearchResults({
  places = [],
  streets = [],
  addressedEntities = [],
  query = '',
  category = null,
  center,
  origin = null,
  locateEntity,
  focusEntity,
  markerKeys = new Map(),
  limit = 40
}) {
  const matchingPlaces = places.filter(feature => matchesPlaceSearch(feature, query, category));
  const candidates = collectSearchResults({
    places: matchingPlaces,
    streets,
    addressedEntities,
    query,
    category,
    markerKeys,
    locateEntity,
    focusEntity
  });
  return rankSearchResults(candidates, center, {origin, limit});
}

// Approximate ground distance in kilometres, suitable for ordering nearby results.
export function distanceKilometres(first, second) {
  const radiansPerDegree = Math.PI / 180;
  const meanLatitudeRadians = ((first[1] + second[1]) / 2) * radiansPerDegree;
  const longitudeDifference = (first[0] - second[0]) * Math.cos(meanLatitudeRadians);
  const latitudeDifference = first[1] - second[1];
  const kilometresPerDegree = 111.2;
  return Math.hypot(longitudeDifference, latitudeDifference) * kilometresPerDegree;
}

// Shared rounding for result rows, nearby context and routes: metres close by, kilometres farther out.
export function formatDistance(kilometres) {
  if (kilometres < 1) return `${Math.round(kilometres * 1000)} m`;
  return `${kilometres.toFixed(1)} km`;
}

// Only HTTP links may leave the details card; malformed or executable URLs are omitted.
export function safeWebsite(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
// Sorts a copy by distance; source feature order stays intact.
export function selectNearestPlaces(features, center, limit = 40) {
  return features
    .map(feature => ({
      feature,
      distanceKilometres: distanceKilometres(center, feature.geometry.coordinates)
    }))
    .sort((first, second) => first.distanceKilometres - second.distanceKilometres)
    .slice(0, limit);
}
export const featureCollection = features => ({type: 'FeatureCollection', features});
// Preserve the existing label while using its historical MiB-sized conversion.
const bytesPerMebibyte = 1048576;
export const formatBytes = bytes => `${(bytes / bytesPerMebibyte).toFixed(1)} MB`;
// Discover scale policy (docs/ui-ux/user-stories/discover.md). Scale is ground metres per CSS pixel; MapLibre uses 512px tiles.
const earthCircumferenceMetres = 40075016.686;
const mapTileSizePixels = 512;
export const metresPerPixel = (latitude, zoom) =>
  (earthCircumferenceMetres * Math.cos((latitude * Math.PI) / 180)) / (mapTileSizePixels * 2 ** zoom);
export const zoomForMetresPerPixel = (latitude, metresPerPixel) =>
  Math.log2(
    (earthCircumferenceMetres * Math.cos((latitude * Math.PI) / 180)) / (mapTileSizePixels * metresPerPixel)
  );
export const DEFAULT_CENTER = [19.26, 42.437];
// About 1 ground metre per CSS pixel over central Podgorica.
export const DISCOVER_ZOOM = Math.round(zoomForMetresPerPixel(DEFAULT_CENTER[1], 1) * 10) / 10;
const levelToleranceDegrees = 0.5;
export function isNorthUpAndFlat({bearing, pitch}) {
  return Math.abs(bearing) < levelToleranceDegrees && Math.abs(pitch) < levelToleranceDegrees;
}
// Location display states (D-06). Thresholds are the proposed initial tuning, not validated release values.
export const POSITION_FRESH_MILLISECONDS = 30000;
export const POSITION_TIMEOUT_MILLISECONDS = 15000;
export const POSITION_APPROXIMATE_METRES = 50;
// States with a fix good enough to centre the map on or measure distances from.
export const USABLE_POSITION_STATES = ['live', 'approximate'];
export function hasUsablePosition(state) {
  return USABLE_POSITION_STATES.includes(state);
}
// Only a fresh or approximate in-map fix may stand in for the person. Every other state keeps centre ordering
// without distance text, including a stale fix that still has coordinates.
export function distanceOrigin(snapshot) {
  const {state, fix} = snapshot ?? {};
  return hasUsablePosition(state) && fix?.coordinates ? fix.coordinates : null;
}
// Bounds and coordinates are WGS84 longitude/latitude, including the edges.
export function isInBounds([longitude, latitude], [[west, south], [east, north]]) {
  return longitude >= west && longitude <= east && latitude >= south && latitude <= north;
}
// An outside fix wins over age and accuracy; it must never recenter the local map.
export function classifyFix(fix, nowMilliseconds, bounds) {
  if (!isInBounds(fix.coordinates, bounds)) return 'outside';
  if (nowMilliseconds - fix.timestamp > POSITION_FRESH_MILLISECONDS) return 'stale';
  return fix.accuracy > POSITION_APPROXIMATE_METRES ? 'approximate' : 'live';
}
// Ground-scaled accuracy ring as a polygon; an equirectangular offset is accurate enough at these radii.
export function accuracyCircle([longitude, latitude], radiusMetres, steps = 48) {
  const metresPerDegree = 111320;
  const latitudeRadiusDegrees = radiusMetres / metresPerDegree;
  const longitudeRadiusDegrees = latitudeRadiusDegrees / Math.cos((latitude * Math.PI) / 180);
  const ring = [];
  for (let index = 0; index <= steps; index++) {
    const angleRadians = (index / steps) * 2 * Math.PI;
    ring.push([
      longitude + longitudeRadiusDegrees * Math.cos(angleRadians),
      latitude + latitudeRadiusDegrees * Math.sin(angleRadians)
    ]);
  }
  return {type: 'Polygon', coordinates: [ring]};
}
export function formatPositionAge(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const secondsBeforeMinuteDisplay = 90;
  return seconds < secondsBeforeMinuteDisplay ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}
