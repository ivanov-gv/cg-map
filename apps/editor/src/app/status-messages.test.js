import assert from 'node:assert/strict';
import test from 'node:test';
import {browseStatus, layerStatusOf} from './status-messages.js';

// Bug: a corrupt saved draft is reported in #error, but the layer that is then chosen must say what it shows.
test('the status describes the active layer independently of an error shown beside it', () => {
  const layer = {id: 'places', name: 'Places & points'};
  assert.equal(layerStatusOf({layer: null, objectCount: 0}), browseStatus);
  assert.equal(
    layerStatusOf({layer, objectCount: 12, isEditable: true}),
    'Places & points · 12 objects · editable'
  );
  assert.equal(
    layerStatusOf({layer, objectCount: 12, isEditable: false}),
    'Places & points · 12 objects · read-only'
  );
  assert.equal(layerStatusOf({layer, objectCount: 3, filterHeading: 'Buildings without numbers'}), 'Buildings without numbers · 3 objects');
});
