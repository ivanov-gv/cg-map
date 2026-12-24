// Parks and green areas: their type, their holes, their shade and how much an edit adds or takes away.
import {createElementWithText} from '../../shared/dom.js';
import {editTools} from '../../editing/edit-transaction.js';
import {withoutHole} from '../../geometry/geometry-editing.js';
import {formatArea, geometryAreaSquareMetres, ringAreaSquareMetres} from '../../geometry/geometry-measures.js';
import {isLineWithin, lineAcross} from '../../geometry/inside-area.js';
import {valueLabel} from '../../inspector/field-catalog.js';
import {placeRoles} from '../../inspector/usual-values.js';
import {withFacts} from '../buildings/facts.js';
import {movedPoint, wholeOffset, withFollowedPoints} from '../buildings/moved-shapes.js';
import {roleControls, roleFieldName} from '../places/place-roles.js';
import {kindControl} from './kind-control.js';
import {ownerOf, shadeFollowers, shadeInsideOwner, shadeProblem, shadesOf} from './shade.js';

const isPolygon = geometry => geometry?.type === 'Polygon';

// The area, and what a pending edit adds to it or takes away.
export function areaFacts({geometry}, before) {
  if (!geometry || !['Polygon', 'MultiPolygon'].includes(geometry.type)) return [];
  const area = geometryAreaSquareMetres(geometry);
  const change = before ? area - geometryAreaSquareMetres(before.geometry) : 0;
  const isChanged = Math.abs(change) >= 1;
  const changeText = isChanged ? ` (${change > 0 ? '+' : '−'}${formatArea(Math.abs(change))})` : '';
  const holeText = isPolygon(geometry) ? `Holes ${geometry.coordinates.length - 1}` : '';
  return [`Area ${formatArea(area)}${changeText}`, holeText].filter(Boolean);
}

export const holeTool = label => (feature, edit) =>
  isPolygon(feature.geometry) ? [{label, run: () => edit.startTool(editTools.cutHole)}] : [];

// Each hole with its size, so that one drawn by mistake can be taken back.
export const renderHoles = holeName => (container, edit) => {
  const {geometry} = edit.feature;
  if (!isPolygon(geometry)) return;
  geometry.coordinates.slice(1).forEach((ring, index) => {
    const row = document.createElement('div');
    row.className = 'button-row';
    const remove = createElementWithText('button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${holeName.toLowerCase()} ${index + 1}`);
    remove.onclick = () => edit.setGeometry(withoutHole(geometry, index + 1));
    const size = formatArea(ringAreaSquareMetres(ring.slice(0, -1)));
    row.append(createElementWithText('span', `${holeName} ${index + 1} · ${size}`), remove);
    container.append(row);
  });
};

const hint = text => {
  const note = createElementWithText('p', text);
  note.className = 'hint';
  return note;
};

function renderGreenExtras(container, edit) {
  renderHoles('Hole')(container, edit);
  container.append(hint('Paths inside belong to Roads & paths and stay when the outline moves.'));
}

function renderShadeExtras(container, edit) {
  const {context, feature} = edit;
  const owner = ownerOf(feature, context);
  container.append(hint('The side of the hill away from the sun. It stays inside its green area and moves with it.'));
  if (!owner) return;
  const open = () => {
    if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit first.');
    else context.select(owner);
  };
  const button = createElementWithText('button', `Open ${titleOf(owner.feature)}`);
  button.type = 'button';
  button.onclick = open;
  container.append(button);
}

const areaKinds = ['park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports', 'cemetery', 'playground'];
const titleOf = ({properties}) => properties.name || valueLabel('kind', properties.kind ?? 'green area');
const hasAny = (properties, names) => names.some(name => properties[name] !== undefined);

const contactFields = ['phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine'];
const linkFields = ['wikidata', 'wikipedia'];

const areaSections = mainFields => ({properties}) => [
  {title: 'Type and name', fields: mainFields},
  {
    title: 'A place to visit',
    fields: [roleFieldName, ...contactFields],
    isCollapsed: !hasAny(properties, [...placeRoles, ...contactFields])
  },
  {title: 'More', fields: linkFields, isCollapsed: !hasAny(properties, linkFields)}
];

// The name of a green area stands on a line inside it. A line that no longer fits is drawn anew.
function withNameLine(feature) {
  const {name, labelLine} = feature.properties;
  if (!name) return withFacts(feature, {labelLine: undefined});
  if (labelLine && isLineWithin(labelLine, feature.geometry)) return feature;
  return withFacts(feature, {labelLine: lineAcross(feature.geometry)});
}

function preparedArea(feature, context, {filename, key}) {
  const before = context.session.workingFeature(filename, key);
  // What an edit of the facts leaves as it is stays exactly as the sources have it.
  if (before && before.geometry === feature.geometry && before.properties.name === feature.properties.name) return feature;
  const offset = before && wholeOffset(before.geometry, feature.geometry);
  const {labelLine} = feature.properties;
  const moved = offset && labelLine ? withFacts(feature, {labelLine: labelLine.map(point => movedPoint(point, offset))}) : feature;
  return withNameLine(before ? withFollowedPoints(moved, before.geometry) : moved);
}

const greenArea = {
  title: titleOf,
  prepared: preparedArea,
  problem: (change, context) => shadeFollowers(change, context).problem ?? null,
  companionEdits: (change, context) => shadeFollowers(change, context).edits ?? [],
  deletion: (entry, context) => {
    const shades = shadesOf(entry, context);
    return {
      message: shades.length > 0 ? 'Its shade goes with it.' : '',
      edits: shades.map(({filename, key}) => ({filename, key, after: null}))
    };
  },
  tools: holeTool('Cut a hole'),
  renderExtras: renderGreenExtras,
  measures: areaFacts
};

export const greenBehaviors = {
  greenArea: {
    ...greenArea,
    kind: () => 'Green area',
    sections: areaSections(['kind', 'name', 'name:en', 'name:sr-Latn', 'destination']),
    controls: edit => ({...roleControls(edit), kind: kindControl(areaKinds)})
  },
  protectedArea: {
    ...greenArea,
    kind: () => 'Protected area',
    sections: areaSections(['name', 'name:en', 'name:sr-Latn']),
    controls: roleControls
  },
  shade: {
    kind: () => 'Shaded slope',
    title: (feature, context) => {
      const owner = ownerOf(feature, context);
      return owner ? `Shade of ${titleOf(owner.feature)}` : 'Shade';
    },
    sections: () => [],
    prepared: (feature, context) => shadeInsideOwner(feature, context),
    problem: shadeProblem,
    renderExtras: renderShadeExtras,
    measures: areaFacts
  }
};
