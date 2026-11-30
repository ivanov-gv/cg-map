// Links by stored entity ID. A copied name or a position is never a link: the target object must still exist in its file.
import {chosenField} from '../../inspector/form-controls.js';

// The format belongs to the active contract rules; the caller passes the pattern of the field being linked.
const hasStoredIdFormat = (value, pattern) =>
  typeof value === 'string' && typeof pattern === 'string' && new RegExp(pattern).test(value);

export const entryEntityId = ({key, feature}) => feature?.properties?.entityId ?? key;
export const isStreetTarget = feature => feature?.properties?.kind === 'street';
export const isBuildingTarget = feature => feature?.properties?.kind === 'building';

// Every part of a split object answers the same link, so a check sees all of them, not just the first one.
export function linkedEntries(entries, entityId) {
  if (entityId === undefined || entityId === null || entityId === '') return [];
  const parts = entries.filter(entry => entryEntityId(entry) === entityId);
  if (parts.length > 0) return parts;
  // A working feature can still be named by its local key before it has a source identity.
  return entries.filter(({key}) => key === entityId);
}

export function linkedEntry(entries, entityId) {
  return linkedEntries(entries, entityId)[0];
}

const linkMessage = ({field, filename, label}) => `${field} must name ${label} in ${filename}`;

export function linkTargetProblem({
  value,
  filename,
  entries,
  field,
  label,
  pattern,
  required = false,
  allowed = () => true
}) {
  if (value === undefined) return required ? `${field} is required` : null;
  if (!hasStoredIdFormat(value, pattern)) {
    return `${linkMessage({field, filename, label})} (got ${JSON.stringify(value)})`;
  }
  const targets = linkedEntries(entries, value);
  return targets.some(target => allowed(target.feature)) ? null : linkMessage({field, filename, label});
}

// A plain field whose value is chosen by a control and read back by Apply like any other text field.
export function linkFieldControl({field, openPicker, label = 'Choose', clearLabel = 'Clear'}) {
  return value => chosenField(field, value, label, openPicker, clearLabel);
}

// The map picker asks for the object itself; a click elsewhere never leaves a copied name in the form.
export function mapLinkPicker({context, filename, prompt, allowed, field, label, pattern, showProblem}) {
  return async (_current, onChosen) => {
    const picked = await context.pick(filename, prompt);
    if (!picked) return;
    const entries = context.entriesOf(filename);
    const found = entries.find(entry => entry.key === picked.key) ?? picked;
    const problem = !found?.feature || !allowed(found.feature)
      ? linkMessage({field, filename, label})
      : !hasStoredIdFormat(entryEntityId(found), pattern)
        ? `${field} must have a stored entity ID`
        : null;
    if (problem) {
      showProblem?.(problem);
      return;
    }
    onChosen(entryEntityId(found));
  };
}
