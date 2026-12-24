// Bridge outlines: one deck under all the roads and tracks of a bridge. Those say which bridge they are on, so this file
// only owns the shape and the name of the deck.
import {createElementWithText} from '../../shared/dom.js';
import {objectName} from '../shared/object-names.js';
import {objectsOnBridge} from './bridge-links.js';
import {withProperties} from './graph-changes.js';
import {roadName} from './road-names.js';

const roadsFile = 'roads.geojson';

const nameOnBridge = ({filename, feature}, context) =>
  filename === roadsFile ? roadName(feature, context) : objectName(feature, filename);

function openLinked(entry, edit) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel what you changed here first.');
  else edit.context.select(entry);
}

function linkedRow(entry, edit) {
  const button = createElementWithText('button', nameOnBridge(entry, edit.context));
  button.type = 'button';
  button.onclick = () => openLinked(entry, edit);
  return button;
}

function renderBridgeExtras(container, edit) {
  const linked = objectsOnBridge(edit.feature, edit.context);
  const emptyText = 'Nothing is on this bridge yet. A road or a track says so in its own form, under More.';
  const text = linked.length > 0 ? 'On this bridge:' : emptyText;
  const row = document.createElement('div');
  row.className = 'button-row';
  row.append(...linked.map(entry => linkedRow(entry, edit)));
  container.append(createElementWithText('p', text), row);
}

// The roads and tracks stay, on no bridge outline.
function bridgeDeletion({feature}, context) {
  const edits = objectsOnBridge(feature, context).map(entry => ({
    filename: entry.filename,
    key: entry.key,
    after: withProperties(entry.feature, {bridgeEntityId: undefined})
  }));
  return {message: edits.length > 0 ? 'Only the outline goes. What is on the bridge stays.' : '', edits};
}

export const bridgeBehaviors = {
  bridge: {
    title: ({properties}) => properties.name || 'Bridge without a name',
    sections: () => [{title: 'Bridge', fields: ['name', 'name:en']}],
    renderExtras: renderBridgeExtras,
    deletion: bridgeDeletion
  }
};
