// A version 5 stop is a point with its own name, optional English name and local stop ID. The released side and served
// lines were derived from the road or the network, so an edit must not write either of them back into the source.
import {defaultBehavior} from './layer-behaviors.js';
import {propertyProblem} from './layer-rules.js';
import {proposedFileEntries} from './proposed-entries.js';
import {retiredFieldProblem} from './version5-fields.js';

const stopsFile = 'transport-stops.geojson';
const retiredFields = ['lines', 'side'];

function propertyRules(context) {
  return context?.rules?.layers?.[stopsFile]?.properties ?? {};
}

export function stopEntryProblem({feature, before}, context) {
  // The released model put the identity on the feature itself; version 5 keeps only the stopId property.
  const retired =
    retiredFieldProblem(feature, ['id'], stopsFile) ?? retiredFieldProblem(feature.properties, retiredFields, stopsFile);
  if (retired) return retired;
  return propertyProblem(
    feature.properties,
    propertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
}

// A stop ID names one stop in the file; a missing ID is reported by the per-feature rule.
function duplicateStopIdProblem(entries) {
  const owners = new Map();
  for (const {key, feature} of entries) {
    const {stopId} = feature.properties;
    if (stopId === undefined || stopId === null) continue;
    const previous = owners.get(stopId);
    if (previous !== undefined) {
      const keys = [key, previous].sort().join(' and ');
      return `${keys} share stopId ${JSON.stringify(stopId)}; ${stopsFile} requires a unique stopId per stop.`;
    }
    owners.set(stopId, key);
  }
  return null;
}

export function stopResultProblem(session, context, edits) {
  if ((context?.bundleVersion ?? 3) < 5) return null;
  if (!edits.some(({filename}) => filename === stopsFile)) return null;
  const entries = proposedFileEntries(session, edits, stopsFile);
  for (const entry of entries) {
    const problem = stopEntryProblem(entry, context);
    if (problem) return `${entry.key}: ${problem}`;
  }
  return duplicateStopIdProblem(entries);
}

export const version5StopBehaviors = {
  [stopsFile]: {
    ...defaultBehavior(stopsFile, null, 5),
    sections: () => [{title: 'Stop', fields: ['name', 'name:en', 'stopId']}],
    problem: stopEntryProblem,
    resultProblem: (edits, context) => stopResultProblem(context.session, context, edits)
  }
};
