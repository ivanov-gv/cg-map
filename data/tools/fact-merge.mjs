// Fact-level merge for reviewed data. A change states the facts it edited, so every other fact follows the current
// object and an unrelated upstream edit survives. A second local edit of the same fact is a conflict; an upstream
// edit of it is reported and loses to the reviewed editor value. See docs/runbooks/data.md.
//
// A fact is one whole geometry or one top-level domain property. Object key order is serialization, not a fact.
// Nested objects and arrays remain part of that whole property. Fact names in reports are top-level property names
// (or "geometry").

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// JSON key order is serialization. Sort object keys, keep arrays in their meaningful order, and keep `undefined`
// distinct from a missing value.
function canonical(value) {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    const names = Object.keys(value)
      .filter(name => value[name] !== undefined)
      .sort();
    return `{${names.map(name => `${JSON.stringify(name)}:${canonical(value[name])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const sameValue = (first, second) => canonical(first) === canonical(second);

// Identity, version and provenance are never mutable domain facts. A feed key is identity too, not a serving-line fact.
export const defaultIdentityFields = new Set([
  'entityId',
  'entityVersion',
  'entityPart',
  'sourceMemberships',
  'stopId'
]);

// In local mode a differing current value is another local change, so it is a conflict.
// In upstream mode the current value came from the refreshed extract, so the caller
// records a warning and the reviewed value wins.
function reportConflict(report, factName, mode) {
  if (mode === 'upstream') return true;
  report.conflicts.push({code: 'competing-local-change', fact: factName});
  return false;
}

function noteUpstreamChange(report, factName) {
  report.warnings.push({code: 'editor-wins-over-upstream-change', fact: factName});
}

function assertReservedMetadataUnchanged(before, after, reservedFields) {
  for (const field of reservedFields) {
    if (!sameValue(before[field], after[field])) {
      throw new Error(`${field} is reserved metadata and cannot be changed`);
    }
  }
}

// Merge top-level properties of a record (or feature properties). Returns merged object.
function mergeRecordProperties(before, after, current, mode, report, identityFields) {
  const result = {...current};
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of names) {
    if (identityFields.has(name)) continue;
    const beforeValue = before[name];
    const afterValue = after[name];
    if (sameValue(beforeValue, afterValue) || sameValue(current[name], afterValue)) continue;
    if (sameValue(current[name], beforeValue)) {
      if (afterValue === undefined) delete result[name];
      else result[name] = afterValue;
      continue;
    }
    const editorWins = reportConflict(report, name, mode);
    if (!editorWins) continue;
    noteUpstreamChange(report, name);
    if (afterValue === undefined) delete result[name];
    else result[name] = afterValue;
  }
  return result;
}

// Merge a modification: before/after are full objects (GeoJSON Feature or identified record)
function mergeModification(before, after, current, mode, report, identityFields) {
  const isFeature = before?.type === 'Feature' && isObject(before.properties);
  const beforeProps = isFeature ? before.properties : before;
  const afterProps = isFeature ? after.properties : after;
  const reservedFields = new Set([...defaultIdentityFields, ...identityFields]);
  assertReservedMetadataUnchanged(beforeProps, afterProps, reservedFields);

  if (current === null || current === undefined) {
    if (mode === 'local') {
      report.conflicts.push({code: 'object-missing', fact: 'object'});
      return {feature: null, applied: false};
    }
    report.warnings.push({code: 'upstream-deleted-object', fact: 'object'});
    return {feature: after, applied: true};
  }

  const currentProps = isFeature ? current.properties : current;

  // Merge geometry as a single atomic fact (only for GeoJSON Features)
  let mergedGeometry = current?.geometry;
  if (isFeature && !sameValue(before.geometry, after.geometry)
    && !sameValue(current.geometry, after.geometry)) {
    if (sameValue(current.geometry, before.geometry)) {
      mergedGeometry = after.geometry;
    } else {
      const editorWins = reportConflict(report, 'geometry', mode);
      if (editorWins) {
        noteUpstreamChange(report, 'geometry');
        mergedGeometry = after.geometry;
      }
    }
  }

  // Merge top-level properties as atomic facts
  const mergedProps = mergeRecordProperties(beforeProps, afterProps, currentProps, mode, report, reservedFields);

  // Build result
  let mergedFeature;
  if (isFeature) {
    mergedFeature = {...current, geometry: mergedGeometry, properties: mergedProps};
  } else {
    mergedFeature = mergedProps;
  }

  const applied = !sameValue(mergedFeature, current);
  return {feature: mergedFeature, applied};
}

// Merge an addition: after is the new object
function mergeAddition(after, current, mode, report) {
  if (current === null || current === undefined) return {feature: after, applied: true};
  if (sameValue(current, after)) return {feature: current, applied: false};
  const editorWins = reportConflict(report, 'object', mode);
  if (!editorWins) return {feature: current, applied: false};
  report.warnings.push({code: 'editor-object-wins-over-upstream-object', fact: 'object'});
  return {feature: after, applied: true};
}

// Merge a deletion
function mergeDeletion(before, current, mode, report) {
  if (current === null || current === undefined) return {feature: null, applied: false};
  if (sameValue(current, before)) return {feature: null, applied: true};
  const editorWins = reportConflict(report, 'object', mode);
  if (!editorWins) return {feature: current, applied: false};
  report.warnings.push({code: 'editor-deletion-wins-over-upstream-change', fact: 'object'});
  return {feature: null, applied: true};
}

// Merges one reviewed operation onto the current state of its object.
// `local` mode refuses a competing local change; `upstream` mode lets the reviewed value win
// over a refreshed upstream value and reports it as a warning.
export function mergeOperation({
  operation,
  before = null,
  after = null,
  current = null,
  mode = 'local',
  identityFields = defaultIdentityFields
}) {
  if (mode !== 'local' && mode !== 'upstream') throw new Error(`Unknown merge mode ${mode}`);
  const report = {conflicts: [], warnings: []};
  let merged;
  if (operation === 'add') {
    merged = mergeAddition(after, current, mode, report);
  } else if (operation === 'delete') {
    merged = mergeDeletion(before, current, mode, report);
  } else if (operation === 'modify') {
    merged = mergeModification(before, after, current, mode, report, identityFields);
  } else {
    throw new Error(`Unknown operation ${operation}`);
  }
  // Transform internal report format to match editor-merge-report schema
  const conflicts = report.conflicts.map(c => ({code: c.code, path: c.fact}));
  const warnings = report.warnings.map(w => ({code: w.code, path: w.fact}));
  return {...merged, conflicts, warnings};
}