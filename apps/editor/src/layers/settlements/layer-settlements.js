// Towns with their areas, and borders. A border is the outline that two municipalities share, so moving it changes both,
// and the country, the land and the sea where it runs along them.
import {isArea} from '../../geometry/area-magnet.js';
import {geometryAreaSquareMetres} from '../../geometry/geometry-measures.js';
import {pointOf} from '../../geometry/interior-point.js';
import {fieldLabel} from '../../inspector/field-catalog.js';
import {createElementWithText} from '../../shared/dom.js';
import {withFacts} from '../buildings/facts.js';
import {isOnArea} from '../buildings/moved-shapes.js';
import {areaFacts} from '../green/layer-green.js';
import {foldedName} from '../roads/street-records.js';
import {sharedOutline} from '../water/layer-water.js';

const settlementsFile = 'settlements.geojson';
const roadsFile = 'roads.geojson';
const squareMetresPerSquareKilometre = 1e6;
// More names than these would not be read.
const listedStreetCount = 3;

const nameOf = ({properties}) => properties.name || 'Settlement without a name';

const areaOf = (settlement, context) =>
  context
    .entriesOfType('settlementArea')
    .find(({feature}) => feature.properties.settlementEntityId === settlement.properties.entityId);

const settlementOf = ({properties}, context) =>
  properties.settlementEntityId && context.findEntity(settlementsFile, properties.settlementEntityId);

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

const hint = text => {
  const note = createElementWithText('p', text);
  note.className = 'hint';
  return note;
};

// From a settlement to its area and back, with no edit lost on the way.
function goTo(edit, run) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit first.');
  else run();
}

function drawArea({feature, context}) {
  context.startNew({
    label: `Area of ${nameOf(feature)}`,
    filename: settlementsFile,
    shape: 'Polygon',
    properties: {kind: 'settlement-area', settlementEntityId: feature.properties.entityId}
  });
}

function renderSettlementExtras(container, edit) {
  const {context, feature, isNew} = edit;
  // A settlement that is an outline itself needs no other one.
  if (isNew || context.isPhone() || isArea(feature.geometry)) return;
  const area = areaOf(feature, context);
  const run = area ? () => context.select(area) : () => drawArea(edit);
  container.append(button(area ? 'Open its area' : 'Draw its area', () => goTo(edit, run)));
}

function renderAreaExtras(container, edit) {
  const settlement = settlementOf(edit.feature, edit.context);
  if (!settlement) {
    container.append(hint('Choose the settlement inside it that it belongs to.'));
    return;
  }
  const open = () => goTo(edit, () => edit.context.select(settlement));
  container.append(button(`Open ${nameOf(settlement.feature)}`, open));
}

function settlementProblem({feature}, context) {
  const area = feature.geometry.type === 'Point' && areaOf(feature, context);
  if (!area || isOnArea(feature.geometry.coordinates, area.feature.geometry)) return null;
  return `${nameOf(feature)} must stay inside its area. Change the area first.`;
}

function areaProblem({key, feature}, context) {
  const settlement = settlementOf(feature, context);
  if (!settlement) return 'Choose the settlement that this area belongs to.';
  const name = nameOf(settlement.feature);
  const otherArea = areaOf(settlement.feature, context);
  if (otherArea && otherArea.key !== key) return `${name} has an area already.`;
  return isOnArea(pointOf(settlement.feature.geometry), feature.geometry) ? null : `The area must have ${name} inside it.`;
}

const streetsOfTown = (settlementEntityId, context) =>
  context.entriesOfType('street').filter(({feature}) => feature.properties.settlementEntityId === settlementEntityId);

const streetNameOf = ({feature}) => feature.properties.name;

function listedNames(names) {
  const shown = names.slice(0, listedStreetCount);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

// Streets without a town need names of their own among each other, as those of one town do.
function namesakeProblem(streets, context) {
  const takenNames = new Set(streetsOfTown(undefined, context).map(street => foldedName(streetNameOf(street))));
  const names = streets.map(streetNameOf).filter(name => takenNames.has(foldedName(name)));
  if (names.length === 0) return null;
  return `Without a town, these streets would have the names of others: ${listedNames(names)}. Give them another town first.`;
}

// Its area goes with a settlement, and streets that named it name none.
function settlementDeletion({feature}, context) {
  const area = areaOf(feature, context);
  const streets = streetsOfTown(feature.properties.entityId, context);
  const problem = namesakeProblem(streets, context);
  if (problem) return {problem};
  return {
    message: area ? 'Its area goes with it.' : '',
    edits: [
      ...(area ? [{filename: settlementsFile, key: area.key, after: null}] : []),
      ...streets.map(street => ({
        filename: roadsFile,
        key: street.key,
        after: withFacts(street.feature, {settlementEntityId: undefined})
      }))
    ]
  };
}

// The settlements inside the area that have none yet, and the one it belongs to.
function settlementChoices({key, feature, context}) {
  const isChoice = ({feature: settlement}) => {
    if (settlement.geometry.type !== 'Point') return false;
    const isOwn = settlement.properties.entityId === feature.properties.settlementEntityId;
    if (isOwn) return true;
    const isInside = isArea(feature.geometry) && isOnArea(settlement.geometry.coordinates, feature.geometry);
    const area = isInside && areaOf(settlement, context);
    return isInside && (!area || area.key === key);
  };
  return context.entriesOfType('settlement').filter(isChoice);
}

const areaControls = edit => ({
  settlementEntityId: value => {
    const select = document.createElement('select');
    select.name = 'settlementEntityId';
    select.setAttribute('aria-label', fieldLabel('settlementEntityId'));
    const choices = settlementChoices(edit).map(({feature}) => ({value: feature.properties.entityId, label: nameOf(feature)}));
    for (const choice of [...(value ? [] : [{value: '', label: 'Choose…'}]), ...choices]) {
      const option = createElementWithText('option', choice.label);
      option.value = choice.value;
      select.append(option);
    }
    select.value = value ?? '';
    return select;
  }
});

function borderFacts(feature, before) {
  const area = geometryAreaSquareMetres(feature.geometry);
  const isLarge = area >= squareMetresPerSquareKilometre;
  const [, ...others] = areaFacts(feature, before);
  return isLarge ? [`Area ${Math.round(area / squareMetresPerSquareKilometre)} km²`, ...others] : areaFacts(feature, before);
}

const border = {
  ...sharedOutline,
  title: nameOf,
  isReshapable: context => !context.isPhone(),
  deletion: () => ({problem: 'A border can be moved, and not deleted.'}),
  measures: borderFacts
};

export const settlementBehaviors = {
  settlement: {
    kind: ({properties}) => `Settlement · ${properties.place ?? 'new'}`,
    title: nameOf,
    sections: ({properties}) => [
      {title: 'Settlement', fields: ['name', 'name:en', 'place', 'population']},
      {
        title: 'More',
        fields: ['capital', 'admin_level', 'source', 'wikidata'],
        isCollapsed: properties.capital === undefined
      }
    ],
    problem: settlementProblem,
    renderExtras: renderSettlementExtras,
    deletion: settlementDeletion,
    measures: areaFacts
  },
  settlementArea: {
    kind: () => 'Settlement area',
    title: (feature, context) => {
      const settlement = settlementOf(feature, context);
      return settlement ? `Area of ${nameOf(settlement.feature)}` : 'Settlement area';
    },
    sections: () => [{title: 'Area', fields: ['settlementEntityId']}],
    controls: areaControls,
    problem: areaProblem,
    renderExtras: renderAreaExtras,
    measures: areaFacts
  },
  municipality: {
    ...border,
    kind: () => 'Municipality',
    sections: () => [{title: 'Municipality', fields: ['name', 'name:en', 'population', 'ISO3166-2']}],
    renderExtras: container =>
      container.append(hint('A border is shared. Moving it changes both sides at once, so there is never a gap or an overlap.'))
  },
  country: {
    ...border,
    kind: () => 'Country',
    sections: () => [{title: 'Country', fields: ['name', 'name:en', 'ISO3166-2']}],
    renderExtras: container =>
      container.append(hint('The municipalities at the border, and the land and the sea at the coast, change with it.'))
  }
};
