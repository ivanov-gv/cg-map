// An editing session over a few objects, for tests of what a layer does with them.
import {EditSession} from '../src/editing/edit-session.js';
import {createBehaviorContext} from '../src/layers/shared/layer-behaviors.js';
import {sourceFiles} from '../src/source-data/source-bundle.js';
import {collectionOf} from '../src/source-data/source-records.js';
import {fixtureBundle} from './e2e/fixture-city.mjs';
import {pinnedRules} from './pinned-rules.mjs';

// A source feature as the canonical files have it. Everything the importer needs is there; tests state only their facts.
export const sourceFeature = (entityId, properties, geometry = null) => ({
  type: 'Feature',
  properties: {entityId, ...properties, entityVersion: 1, sourceMemberships: []},
  geometry
});

export const pointAt = coordinates => ({type: 'Point', coordinates});
export const lineOf = (...coordinates) => ({type: 'LineString', coordinates});
// A polygon without holes, from its corners in order.
export const areaOf = (...corners) => ({type: 'Polygon', coordinates: [[...corners, corners[0]]]});

// featuresByFile gives the objects of the files that matter to a test; every other source file is there and empty.
export function sessionWith(featuresByFile) {
  const sources = new Map(
    sourceFiles.map(filename => [
      filename,
      {metadata: {filename, sha256: '0'.repeat(64)}, collection: {features: featuresByFile[filename] ?? []}}
    ])
  );
  return new EditSession(sources);
}

// What the hooks of a behavior read. The host only answers with the session; a test gives what else its layer asks for.
export const behaviorContextOf = (session, host = {}) =>
  createBehaviorContext({
    session,
    rules: pinnedRules,
    isPhone: () => false,
    isMagnetOn: () => true,
    shownLevel: () => null,
    entriesOf: filename => session.workingEntries(filename),
    ...host
  });

// The entry of an object by its stable identity.
export const entryOf = (session, filename, entityId) => session.entriesOfEntity(filename, entityId)[0];

// A session over the whole fixture city, whose changes the importer can check. See importer.mjs.
export function citySession() {
  const {files, manifest} = fixtureBundle();
  const sources = new Map(
    manifest.layers.map(metadata => {
      const {filename} = metadata;
      return [filename, {metadata, collection: collectionOf(filename, JSON.parse(files.get(filename)))}];
    })
  );
  return {session: new EditSession(sources), sources};
}
