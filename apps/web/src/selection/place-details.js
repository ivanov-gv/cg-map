// Render listing content without owning selection, camera movement or focus restoration.
import {placeColors} from '@ivanov-gv/map-core';
import {categories, formatDistance, safeWebsite} from '../shared/core.js';
import {createElement, elementById} from '../shared/dom.js';

const weekdayNames = {
  Mo: 'Monday',
  Tu: 'Tuesday',
  We: 'Wednesday',
  Th: 'Thursday',
  Fr: 'Friday',
  Sa: 'Saturday',
  Su: 'Sunday'
};
const weekdayOrder = Object.keys(weekdayNames);
export const maximumNearbyPlaces = 3;
const maximumNearbyDistanceKilometres = 0.5;

// Display WGS84 as latitude first, with hemispheres; inputs stay [longitude, latitude].
export function formatCoordinates(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length !== 2 || !coordinates.every(Number.isFinite))
    return '';
  const [longitude, latitude] = coordinates;
  const latitudeText = `${Math.abs(latitude).toFixed(5)}° ${latitude < 0 ? 'S' : 'N'}`;
  const longitudeText = `${Math.abs(longitude).toFixed(5)}° ${longitude < 0 ? 'W' : 'E'}`;
  return `${latitudeText}, ${longitudeText}`;
}

// An unparseable rule makes the whole expression unsafe to summarize, so callers show the raw value.
function weekdayLabel(dayPart) {
  const range = /^([A-Za-z]{2})-([A-Za-z]{2})$/.exec(dayPart);
  if (range) {
    const firstIndex = weekdayOrder.indexOf(range[1]);
    const lastIndex = weekdayOrder.indexOf(range[2]);
    if (firstIndex < 0 || lastIndex < firstIndex) return null;
    return `${weekdayNames[range[1]]} – ${weekdayNames[range[2]]}`;
  }
  const days = dayPart.split(',');
  if (days.some(day => !weekdayNames[day])) return null;
  return days.map(day => weekdayNames[day]).join(', ');
}

export function openingHourRows(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  const rows = [];
  for (const rule of value.split(';').map(ruleText => ruleText.trim()).filter(Boolean)) {
    const [dayPart, timePart, ...extra] = rule.split(/\s+/);
    const label = weekdayLabel(dayPart);
    const isTimeRange = /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(timePart ?? '');
    if (!label || !isTimeRange || extra.length) return [{label: '', value}];
    rows.push({label, value: timePart.replace('-', '–')});
  }
  return rows;
}

function formatSourceDate(value) {
  if (!value) return '';
  const parsedDate = new Date(value);
  if (Number.isNaN(parsedDate.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(parsedDate);
}

function sourceLine(source, sourceDate, hasHours, sourceLabel = 'Source') {
  if (!source) return '';
  const snapshot = formatSourceDate(sourceDate);
  const prefix = `${sourceLabel}: ${source}${snapshot ? `, snapshot ${snapshot}` : ''}.`;
  return hasHours ? `${prefix} Hours are as recorded, not checked.` : prefix;
}

function humanizeKind(kind) {
  const text = String(kind ?? '').replaceAll('_', ' ').trim();
  if (!text) return '';
  if (text.toLowerCase() === 'cafe') return 'Café';
  if (text.toLowerCase() === 'street') return 'Road';
  return text[0].toUpperCase() + text.slice(1);
}

function streetAddress(properties) {
  return [properties['addr:street'], properties['addr:housenumber']].filter(Boolean).join(' ');
}

function detailRow(label, value, key) {
  return key ? {label, value, key} : {label, value};
}

function detailsSection(id, heading, rows = [], links = []) {
  return {id, heading, rows, links};
}

// The desktop card keeps two detail stacks: CSS places this one in grid column 2 and the other in column 3,
// with identity in column 1. Each stack owns its own vertical flow.
const firstDetailsStackSectionIds = new Set(['location-and-contacts']);

function addIfPresent(rows, label, value, key) {
  if (value) rows.push(detailRow(label, value, key));
}

// Convert a trusted free-spot count into the card's display state.
export function freeSpotsView(freeSpots) {
  if (freeSpots === undefined) return {value: 'Free spots:', label: 'no live number now', state: 'unknown'};
  if (freeSpots === 0) return {value: 'Full', label: '0 free spots', state: 'full'};
  return {value: String(freeSpots), label: 'free spots', state: 'free'};
}

function sourceLinks(properties) {
  const links = [];
  const website = safeWebsite(properties.website);
  if (website) links.push({text: 'Website ↗', url: website});
  if (/^(node|way|relation)\/\d+$/.test(properties.entityId ?? ''))
    links.push({text: 'View source ↗', url: 'https://www.openstreetmap.org/' + properties.entityId});
  return links;
}

function linkedEntityRows(links) {
  return Object.entries(links ?? {})
    .filter(([relationship, entityId]) => relationship !== 'addr:streetEntityId' && typeof entityId === 'string')
    .map(([relationship, entityId]) => detailRow(humanizeKind(relationship.replace(/EntityId$/, '')), entityId));
}

// Nearby context uses already loaded directory entries and the same distance rounding as result rows.
function nearbyRows(nearbyPlaces) {
  const rows = [];
  for (const candidate of nearbyPlaces ?? []) {
    const {distanceKilometres} = candidate;
    if (!Number.isFinite(distanceKilometres) || distanceKilometres > maximumNearbyDistanceKilometres) continue;
    const properties = candidate.feature?.properties ?? {};
    const categoryLabel = categories[properties.category] ?? humanizeKind(properties.kind ?? properties.category);
    if (!properties.name || !categoryLabel) continue;
    rows.push(detailRow('', `${properties.name} · ${categoryLabel} · ${formatDistance(distanceKilometres)}`));
  }
  return rows;
}

// A POI card contains only fields recorded for that canonical entity.
export function buildPlaceCard(feature, context = {}) {
  const properties = {...feature?.properties, ...context.facts};
  const isCarPark = properties.category === 'parking';
  const hasLiveCarPark = Boolean(properties['ref:epodgorica']);
  const categoryLabel = categories[properties.category] ?? humanizeKind(properties.category ?? properties.kind);
  const kindLabel = humanizeKind(properties.kind ?? properties.category);
  const address = streetAddress({...properties, 'addr:street': properties['addr:street'] ?? context.relatedStreetName});
  const location = detailsSection('location-and-contacts', 'Location and contacts');
  addIfPresent(location.rows, 'Address', address);
  addIfPresent(location.rows, 'Coordinates', formatCoordinates(feature?.geometry?.coordinates), 'coordinates');
  addIfPresent(location.rows, 'Phone', properties.phone);
  location.links.push(...sourceLinks({...properties, entityId: feature?.properties?.entityId}));
  const hours = detailsSection('opening-hours', 'Opening hours', openingHourRows(properties.opening_hours));
  const nearby = detailsSection('nearby', 'Nearby', nearbyRows(context.nearbyPlaces));
  const relatedEntities = detailsSection('related-entities', 'Related entities', linkedEntityRows(context.links));
  return {
    eyebrow: categoryLabel,
    title: properties.name || categoryLabel,
    freeSpots: isCarPark ? freeSpotsView(undefined) : undefined,
    subtitle: [kindLabel, address].filter(Boolean).join(' · '),
    source: hasLiveCarPark
      ? `Free spots: ePodgorica, live. ${sourceLine(properties.source ?? 'OpenStreetMap', context.sourceDate, false, 'Car park')}`
      : sourceLine(properties.source ?? 'OpenStreetMap', context.sourceDate, Boolean(properties.opening_hours)),
    sections: [location, hours, nearby, relatedEntities].filter(
      section => section.rows.length || section.links.length
    )
  };
}

// Keep weekday labels with their hours; an unsupported expression stays raw instead of losing its days.
// Other map entities show their stable identity and only recorded facts.
export function buildObjectCard(point, context = {}) {
  const facts = point.facts ?? {};
  const coordinates = formatCoordinates(point.coordinates);
  const kindLabel = humanizeKind(facts.building ?? point.kind);
  const address = streetAddress({...facts, 'addr:street': facts['addr:street'] ?? point.relatedStreetName});
  const location = detailsSection('location-and-contacts', 'Location and contacts');
  addIfPresent(location.rows, 'Address', address);
  addIfPresent(location.rows, 'Coordinates', coordinates, 'coordinates');
  addIfPresent(location.rows, 'Phone', facts.phone);
  addIfPresent(location.rows, 'Email', facts.email);
  location.links.push(...sourceLinks({...facts, entityId: point.entityId}));
  const details = detailsSection('details', 'Details');
  addIfPresent(details.rows, 'Type', kindLabel);
  addIfPresent(details.rows, 'Entity ID', point.entityId);
  details.rows.push(...linkedEntityRows(point.links));
  const hours = detailsSection('opening-hours', 'Opening hours', openingHourRows(facts.opening_hours));
  return {
    eyebrow: kindLabel,
    title: facts.name ?? point.name ?? point.entityId,
    subtitle: [humanizeKind(facts.building), address].filter(Boolean).join(' · '),
    source: (point.source ?? facts.source)
      ? sourceLine(point.source ?? facts.source, facts.sourceDate ?? context.sourceDate, false)
      : '',
    sections: [location, hours, details].filter(section => section.rows.length || section.links.length)
  };
}

function createDetailRow(row) {
  const line = createElement('p', undefined, 'detail-row');
  if (row.key) line.dataset.detail = row.key;
  line.append(createElement('span', row.label ? `${row.label}: ` : undefined, 'detail-label'));
  line.append(createElement('span', row.value, 'detail-value'));
  return line;
}

function appendDetailRows(container, rows) {
  for (const row of rows) container.append(createDetailRow(row));
}

function appendDetailLinks(container, links) {
  for (const link of links) {
    const element = createElement('a', link.text);
    element.href = link.url;
    element.target = '_blank';
    element.rel = 'noopener noreferrer';
    container.append(element);
  }
}

// Update the fixed card-header counter without rebuilding the card.
export function renderFreeSpots(view) {
  const counter = elementById('place-free-spots');
  const value = elementById('place-free-spots-value');
  const label = elementById('place-free-spots-label');
  counter.hidden = !view;
  if (!view) {
    counter.removeAttribute('data-state');
    value.textContent = '';
    label.textContent = '';
    return;
  }
  counter.dataset.state = view.state;
  value.textContent = view.value;
  label.textContent = view.label;
}

// Sets the stable header/source/section elements; callers own focus and map selection.
export function renderCardContent(card) {
  elementById('place-name').textContent = card.title ?? '';
  elementById('place-category').textContent = card.eyebrow ?? '';
  renderFreeSpots(card.freeSpots);
  const subtitle = elementById('place-subtitle');
  subtitle.textContent = card.subtitle ?? '';
  const chips = elementById('place-chips');
  chips.replaceChildren();
  for (const lineChip of card.chips ?? []) {
    const button = createElement('button', lineChip.number, 'line-chip');
    button.type = 'button';
    button.dataset.lineNumber = lineChip.number;
    button.setAttribute('aria-label', `Show only line ${lineChip.number}`);
    button.setAttribute('aria-pressed', 'false');
    button.style.setProperty('--line-colour', lineChip.colour);
    button.addEventListener('click', lineChip.onSelect);
    chips.append(button);
  }
  chips.hidden = !card.chips?.length;
  const source = elementById('place-source');
  source.textContent = card.source ?? '';
  source.hidden = !source.textContent;
  const details = elementById('place-details');
  const firstColumn = createElement('div', undefined, 'details-column details-column--first');
  const secondColumn = createElement('div', undefined, 'details-column details-column--second');
  for (const section of card.sections ?? []) {
    const element = createElement('section', undefined, `details-section details-section--${section.id}`);
    if (section.lineNumber !== undefined) element.dataset.lineNumber = section.lineNumber;
    element.hidden = section.hidden ?? false;
    element.append(createElement('h2', section.heading, 'section-title'));
    appendDetailRows(element, section.rows);
    appendDetailLinks(element, section.links ?? []);
    const column = firstDetailsStackSectionIds.has(section.id) ? firstColumn : secondColumn;
    column.append(element);
  }
  details.replaceChildren(firstColumn, secondColumn);
}

// Update the visible stop rows and toggle-button state without replacing focused chips.
export function renderStopLineSelection(selectedLineNumber) {
  for (const button of elementById('place-chips').querySelectorAll('.line-chip')) {
    const lineNumber = button.dataset.lineNumber;
    const isSelected = lineNumber === selectedLineNumber;
    button.setAttribute('aria-label', isSelected ? 'Show all lines' : `Show only line ${lineNumber}`);
    button.setAttribute('aria-pressed', String(isSelected));
  }
  for (const section of elementById('place-details').querySelectorAll('[data-line-number]')) {
    section.hidden = selectedLineNumber !== null && section.dataset.lineNumber !== selectedLineNumber;
  }
}

export function clearCardContent() {
  for (const id of ['place-name', 'place-category', 'place-subtitle', 'place-source']) {
    elementById(id).textContent = '';
  }
  renderFreeSpots(undefined);
  const chips = elementById('place-chips');
  chips.replaceChildren();
  chips.hidden = true;
  elementById('place-source').hidden = true;
  elementById('place-details').replaceChildren();
}

// Street rows have a distinct symbol; place rows use their canonical category icon.
const kindSymbols = {building: '🏢', address: '📍', street: '🛣'};
const kindLabels = {building: 'Building', address: 'Address', street: 'Street'};

export function listingButton(place, onClick, distanceText, {kind = 'place', id = null, label = null} = {}) {
  const properties = place.properties;
  const button = createElement('button', undefined, 'result');
  button.type = 'button';
  button.dataset.id = id ?? properties.entityId;
  button.dataset.kind = kind;
  const isPlace = kind === 'place';
  const glyph = isPlace
    ? properties.category === 'essentials'
      ? '+'
      : (properties.kind ?? properties.category)[0].toUpperCase()
    : kindSymbols[kind];
  const symbol = createElement('span', glyph, 'symbol');
  // Street rows take --search-highlight from the stylesheet; only places carry a category colour.
  if (isPlace) symbol.style.setProperty('--color', placeColors[properties.category]);
  symbol.setAttribute('aria-hidden', 'true');
  const copy = createElement('span', undefined, 'copy');
  copy.append(
    createElement('strong', label ?? properties.name),
    createElement('small', isPlace ? (properties.kind ?? '').replaceAll('_', ' ') : kindLabels[kind])
  );
  button.append(symbol, copy);
  if (distanceText) button.append(createElement('span', distanceText, 'distance'));
  button.addEventListener('click', onClick);
  return button;
}

// Row identity survives rebuilding so keyboard focus stays on the listing that opened the card.
export function renderPlaceResults({results, currentId, loadingError, onChoose}) {
  const list = elementById('results');
  const focusedPlaceId = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  buildPlaceResults(list, {results, currentId: String(currentId ?? ''), loadingError, onChoose});
  if (!focusedPlaceId) return;
  const replacementRow = [...list.children].find(row => row.dataset.id === focusedPlaceId);
  replacementRow?.focus({preventScroll: true});
}

// A directory failure is never presented as an empty search; only complete data yields listing rows.
function buildPlaceResults(list, {results, currentId, loadingError, onChoose}) {
  list.replaceChildren();
  if (loadingError) {
    list.append(createElement('p', `Places could not load (${loadingError}). Reload to try again.`, 'empty'));
    return;
  }
  if (results.length === 0) {
    list.append(createElement('p', 'No places found. Try another search or category.', 'empty'));
    return;
  }
  for (const result of results) {
    // The origin-aware text is prepared by ranking; without a usable fix there is no distance to show.
    const button = listingButton(result.feature, () => onChoose(result, button), result.distanceText, {
      kind: result.kind,
      id: result.id,
      label: result.label
    });
    if (currentId === String(result.id)) button.setAttribute('aria-current', 'true');
    list.append(button);
  }
}
