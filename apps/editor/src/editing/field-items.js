// Rough work from the field: outlines, notes and deletion marks. They wait in Changes for the desk and travel there in a
// changeset; they are never written to a source.
import {editorLayers} from '../layers/shared/editor-layers.js';
import {isValidCoordinate} from '../geometry/geometry-validation.js';
import {isDateTime} from '../shared/date-time.js';
import {referenceTo} from '../source-data/object-identity.js';

const timeFormat = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});

const layerName = layerId => editorLayers.find(({id}) => id === layerId)?.name;

const labelByType = {
  deletion: ({target, layer}) => ({
    title: 'Marked for deletion',
    detail: [layerName(layer), target?.name].filter(Boolean).join(' · ')
  }),
  note: ({target, note}) => ({title: `Note on ${target?.name ?? 'the map'}`, detail: note}),
  sketch: ({what, note, createdAt}) => ({
    title: `New · ${what}`,
    detail: ['Sketch', timeFormat.format(new Date(createdAt)), note].filter(Boolean).join(' · ')
  })
};

export const fieldItemLabel = item => labelByType[item.type](item);

export function newDeletionMark(entry, name, layerId) {
  return {
    id: `local:${crypto.randomUUID()}`,
    type: 'deletion',
    createdAt: new Date().toISOString(),
    layer: layerId,
    geometry: entry.feature.geometry,
    target: {filename: entry.filename, reference: referenceTo(entry), name}
  };
}

export function newNote(entry, name, layerId, note) {
  return {...newDeletionMark(entry, name, layerId), type: 'note', note};
}

const longestWhat = 64;
const longestNote = 2000;
const itemTypes = new Set(['sketch', 'note', 'deletion']);
const itemFields = ['id', 'type', 'createdAt', 'layer', 'what', 'note', 'geometry', 'target'];
const targetFields = ['filename', 'reference', 'name'];

const isCoordinateList = list => Array.isArray(list) && list.length > 0 && list.every(isValidCoordinate);
const isListOf = isWanted => list => Array.isArray(list) && list.length > 0 && list.every(isWanted);
const areCoordinatesOfType = new Map([
  ['Point', isValidCoordinate],
  ['LineString', isCoordinateList],
  ['Polygon', isListOf(isCoordinateList)],
  ['MultiPolygon', isListOf(isListOf(isCoordinateList))]
]);

// Enough to draw it and to move the map there. A rough outline may cross itself.
const isDrawable = geometry => Boolean(areCoordinatesOfType.get(geometry?.type)?.(geometry.coordinates));

const isText = (value, longest) => typeof value === 'string' && value.trim().length > 0 && value.length <= longest;

const unknownFieldOf = (record, fields) => Object.keys(record).find(name => !fields.includes(name));

function targetProblem(target, filenames) {
  const {filename, reference, name} = target ?? {};
  if (!filenames.includes(filename)) return `unknown source file ${filename}`;
  const isNamed = typeof name === 'string' && typeof reference === 'object' && reference !== null;
  if (!isNamed) return 'a field item needs the object it is about';
  const unknownField = unknownFieldOf(target, targetFields);
  return unknownField ? `a field item does not have ${unknownField} of its object` : null;
}

// What each type needs beside the fields of every item.
const problemByType = {
  sketch: ({what, geometry}) => (what !== undefined && geometry ? null : 'a sketch needs what it is and a shape'),
  note: ({note, target}) => (note !== undefined && target ? null : 'a note needs its text and its object'),
  deletion: ({target}) => (target ? null : 'a deletion mark needs its object')
};

// Why a stated field cannot be taken over, whatever the item is. The changeset contract has no other fields.
function fieldProblem(item, filenames) {
  const unknownField = unknownFieldOf(item, itemFields);
  if (unknownField) return `a field item does not have ${unknownField}`;
  if (item.geometry && !isDrawable(item.geometry)) return 'a field item has an invalid shape';
  if (item.what !== undefined && !isText(item.what, longestWhat)) return 'a field item does not say what it is';
  if (item.note !== undefined && !isText(item.note, longestNote)) return 'a field item has an invalid note';
  return item.target === undefined ? null : targetProblem(item.target, filenames);
}

// Returns why an imported item cannot be shown, or null. The file may come from anywhere, and a broken item would stop the
// editor from drawing.
export function fieldItemProblem(item, filenames) {
  if (typeof item?.id !== 'string' || !item.id.startsWith('local:')) return 'a field item needs a local ID';
  if (!itemTypes.has(item.type)) return `unsupported field item ${item.type}`;
  if (!isDateTime(item.createdAt)) return 'a field item needs its time';
  if (!editorLayers.some(({id}) => id === item.layer)) return `unknown layer ${item.layer} of a field item`;
  return fieldProblem(item, filenames) ?? problemByType[item.type](item);
}
