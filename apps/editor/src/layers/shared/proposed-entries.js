// The file a pending step would leave, before anyone records it. Apply, delete and import all judge that result so an
// edit is refused when its own feature is sound but the file around it is not.
import {entryEntityId} from './link-targets.js';

const isOperation = value => value && typeof value === 'object' && 'operation' in value && 'before' in value;

// An edit whose after state is null removes its feature. An import wraps that same null in an operation.
export function featureAfterEdit(edit) {
  const {after} = edit;
  return isOperation(after) ? after.after : after;
}

// Edits carry a whole feature, so no source value is merged back in: a removed property must stay removed.
export function proposedFileEntries(session, edits, filename) {
  let entries;
  try {
    entries = session.workingEntries(filename).map(entry => ({...entry, filename}));
  } catch {
    return [];
  }
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  for (const edit of edits) {
    if (edit.filename !== filename) continue;
    const feature = featureAfterEdit(edit);
    if (feature === null) byKey.delete(edit.key);
    else byKey.set(edit.key, {filename, key: edit.key, feature});
  }
  return [...byKey.values()];
}

function pushPart(byEntityId, entityId, entry) {
  const parts = byEntityId.get(entityId);
  if (parts) parts.push(entry);
  else byEntityId.set(entityId, [entry]);
}

export function proposedEntityIndex(session, edits, filename) {
  const entries = proposedFileEntries(session, edits, filename);
  const byKey = new Map();
  const byEntityId = new Map();
  for (const entry of entries) {
    byKey.set(entry.key, entry);
    pushPart(byEntityId, entryEntityId(entry), entry);
  }
  return {entries, byKey, byEntityId};
}

export function partsOf(index, entityId) {
  if (entityId === undefined || entityId === null || entityId === '') return [];
  // A split part can keep the entity ID as its key; the ID lookup must still return its sibling parts.
  const parts = index?.byEntityId.get(entityId);
  if (parts) return parts;
  // The key lookup only serves a working feature that has no source identity of its own.
  const byKey = index?.byKey.get(entityId);
  return byKey ? [byKey] : [];
}

// One lookup context for every file a step may change, shared by the link checks of each file.
export function proposedFilesContext(session, edits, filenames) {
  const stateByFile = new Map(
    filenames.map(filename => [filename, proposedEntityIndex(session, edits, filename)])
  );
  return {
    entriesOf: filename => stateByFile.get(filename)?.entries ?? [],
    findEntity: (filename, entityId) => partsOf(stateByFile.get(filename), entityId)[0] ?? null,
    findEntities: (filename, entityId) => partsOf(stateByFile.get(filename), entityId)
  };
}

// One edit plus the companions it brings, as the entries of its file. Used where the session has no working state yet.
export function resultingEntries(filename, change, context, extraEdits = []) {
  const entries = new Map(
    context
      .entriesOf(filename)
      .filter(entry => entry.filename === filename && entry.feature)
      .map(entry => [entry.key, {...entry, filename}])
  );
  for (const edit of [change, ...extraEdits]) {
    if (!edit || edit.filename && edit.filename !== filename) continue;
    if (edit.after === null) entries.delete(edit.key);
    else {
      entries.set(edit.key, {
        filename,
        key: edit.key,
        feature: {...edit.after, properties: {...edit.after.properties}}
      });
    }
  }
  return [...entries.values()];
}
