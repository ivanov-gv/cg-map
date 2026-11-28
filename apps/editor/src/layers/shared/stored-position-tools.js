// Positions the owner places on an object stay as stored facts. A guide shows where one is; moving it changes only that
// field, never the object's own geometry. A label line is the one position that shifts all of its points together.
import {isValidCoordinate} from '../../geometry/geometry-validation.js';

export const surfaceStoredPositionFields = ['labelPoint', 'labelLine', 'iconPoint'];

const defaultLabels = {
  labelPoint: {label: 'Move label point', prompt: 'Where should the label point go?'},
  labelLine: {label: 'Move label line', prompt: 'Where should the label line go?'},
  iconPoint: {label: 'Move icon point', prompt: 'Where should the icon point go?'}
};

// Moving a stored line shifts its own points; it never takes them from the outline of the object it labels.
export function movedStoredValue(field, value, coordinate) {
  if (field !== 'labelLine' || !Array.isArray(value) || value.length === 0) return coordinate;
  const centre = [0, 1].map(axis => value.reduce((sum, point) => sum + point[axis], 0) / value.length);
  return value.map(point => point.map((valueAtAxis, axis) => valueAtAxis + coordinate[axis] - centre[axis]));
}

// The displayed copies carry no computed position. They are made only from fields the source already stores.
export function storedPositionFeatures(entries, fields = surfaceStoredPositionFields) {
  return entries.flatMap(({filename, key, feature}) =>
    fields.flatMap(field => {
      const value = feature.properties[field];
      const geometry =
        field === 'labelLine'
          ? Array.isArray(value) && value.length >= 2 && value.every(isValidCoordinate)
            ? {type: 'LineString', coordinates: value}
            : null
          : isValidCoordinate(value)
            ? {type: 'Point', coordinates: value}
            : null;
      return geometry ? [{type: 'Feature', properties: {field, key, sourceFile: filename}, geometry}] : [];
    })
  );
}

// The inspector passes the typed form, but the toolbar also reads these tools from the open feature. Both paths must see
// the same current values, so a field chosen in the form offers its tool at once.
export function storedPositionTools(feature, edit, {fields = surfaceStoredPositionFields, labels = defaultLabels, allowAbsent = ['iconPoint']} = {}) {
  const current = edit?.typedFeature?.() ?? feature;
  return fields.flatMap(field => {
    const words = labels[field];
    if (!words) return [];
    const isStored = current.properties[field] !== undefined;
    const mayBeNew = allowAbsent.includes(field) && (field !== 'iconPoint' || current.properties.poiKind !== undefined);
    if (!isStored && !mayBeNew) return [];
    return [
      {
        label: isStored ? words.label : (words.placeLabel ?? words.label),
        run: async () => {
          const coordinate = await edit.context.pickPoint(words.prompt);
          if (!coordinate || !edit.isOpen()) return;
          const typed = edit.typedFeature();
          edit.setProperties({[field]: movedStoredValue(field, typed.properties[field], coordinate)});
        }
      }
    ];
  });
}
