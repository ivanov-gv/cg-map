import test from 'node:test';
import assert from 'node:assert/strict';
import {partsOf, proposedEntityIndex, proposedFilesContext} from './proposed-entries.js';

const roadsFile = 'roads.geojson';

function streetPart(key, entityPart) {
  return {
    filename: roadsFile,
    key,
    feature: {
      type: 'Feature',
      properties: {entityId: 'way/1', entityPart, kind: 'street', name: `Street ${entityPart}`},
      geometry: null
    }
  };
}

test('a proposed link finds every part when one part keeps the entity ID as its key', () => {
  const parts = [streetPart('way/1', 0), streetPart('way/1-2', 1)];
  const session = {workingEntries: filename => (filename === roadsFile ? parts : [])};
  const context = proposedFilesContext(session, [], [roadsFile]);

  assert.deepEqual(
    context.findEntities(roadsFile, 'way/1').map(({key}) => key),
    ['way/1', 'way/1-2']
  );
  const index = proposedEntityIndex(session, [], roadsFile);
  assert.deepEqual(
    partsOf(index, 'way/1-2').map(({key}) => key),
    ['way/1-2']
  );
});
