import {canLayerChange} from '../layers/shared/editor-layers.js';
import {typeLabel} from '../layers/shared/object-names.js';
import {objectTypeOf} from '../layers/shared/object-types.js';

// The one path for every edit made in a layer. Forms, keyboard, geometry tools and history can only reach the active
// layer's objects, and with no active layer they cannot reach anything. Importing a reviewed changeset is the one
// deliberate exception, because a changeset names its own files.
export function createActiveLayerCommands(session, activeLayer) {
  const requireActiveLayer = () => {
    const layer = activeLayer();
    if (!layer) throw new Error('No layer is active.');
    return layer;
  };
  return {
    // Edits are {filename, key, after}. Together they are one undoable step.
    recordEdits(edits) {
      const layer = requireActiveLayer();
      for (const {filename, key, after} of edits) {
        const feature = after ?? session.workingFeature(filename, key);
        if (feature && !canLayerChange(layer, filename, feature)) {
          throw new Error(`${layer.name} cannot change ${typeLabel(objectTypeOf(filename, feature))} objects.`);
        }
      }
      return session.recordEdits(layer.id, edits);
    },
    undo: () => session.undo(requireActiveLayer().id),
    redo: () => session.redo(requireActiveLayer().id)
  };
}
