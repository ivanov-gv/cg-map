// Which pending field item an applied edit finishes. The rule lives here so the app's resolution flow and its tests
// read the same condition; field items themselves only describe what was left in the field.
import {isReferencedObject} from '../source-data/object-identity.js';
import {sketchFile} from '../layers/shared/layer-sketches.js';

// True when this entry is the work the item asks for: a new object on the item's layer for an outline, or the named
// object for a note or deletion mark. The sketch form's own entry has no source filename and finishes nothing.
export function resolvesFieldItem({item, entry, activeLayerId}) {
  if (!item || !entry || entry.filename === sketchFile || activeLayerId !== item.layer) return false;
  const {target} = item;
  if (!target) return Boolean(entry.isNew);
  return entry.filename === target.filename && isReferencedObject(entry, target.reference);
}

// Returns the item an edit settles, or null. A note also settles when its form is closed without a change; the other
// items need a recorded edit, whose message names what was applied.
export function finishedFieldItem({item, entry, activeLayerId, message}) {
  if (!item) return null;
  const isFinished = message !== null || item.type === 'note';
  return isFinished && resolvesFieldItem({item, entry, activeLayerId}) ? item : null;
}
