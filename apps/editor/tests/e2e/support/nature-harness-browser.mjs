// Browser-side harness for the nature components. The test replaces __APP_BASE__ with the served editor root, so this
// module imports the same component modules as app.js and mounts only green or water, on a small map and a small DOM.
import {hideToast, showToast} from '__APP_BASE__map-tools/toast.js';
import {createActiveLayerCommands} from '__APP_BASE__editing/active-layer-commands.js';
import {buildChangeset} from '__APP_BASE__editing/changeset.js';
import {EditSession} from '__APP_BASE__editing/edit-session.js';
import {InspectorEditing} from '__APP_BASE__inspector/inspector-editing.js';
import {createHandleLayer} from '__APP_BASE__map-tools/handle-layer.js';
import {isMagnetOn} from '__APP_BASE__map-tools/magnet-switch.js';
import {createMapPicking} from '__APP_BASE__map-tools/map-picking.js';
import {createJointLayer} from '__APP_BASE__layers/shared/joint-layer.js';
import {editorLayers, layerEntries, layerFiles} from '__APP_BASE__layers/shared/editor-layers.js';
import {
  behaviorOf,
  createBehaviorContext,
  drawChoicesOf,
  registerBehaviors
} from '__APP_BASE__layers/shared/layer-behaviors.js';
import {validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';
import {greenBehaviors} from '__APP_BASE__layers/green/layer-green.js';
import {settlementBehaviors} from '__APP_BASE__layers/settlements/layer-settlements.js';
import {waterBehaviors} from '__APP_BASE__layers/water/layer-water.js';
import {roadsJointsToShow} from '__APP_BASE__layers/roads/roads-host.js';
import {createSourceOverlay, overlayCollection} from '__APP_BASE__source-data/source-overlay.js';

const element = id => document.getElementById(id);
const setStatus = message => {
  element('status').textContent = message;
};

// A local style gives the production overlays a symbol layer to sit under without loading the basemap archive. The map
// is a bare engine instance: map-core's createMap installs its own style and assets, which this harness avoids.
async function createHarnessMap(appBase) {
  const assetBaseURL = new URL(appBase, location.href).href;
  const emptyCollection = {type: 'FeatureCollection', features: []};
  const map = new window.maplibregl.Map({
    container: element('harness-map'),
    style: {
      version: 8,
      glyphs: `${new URL('fonts/', assetBaseURL).href}{fontstack}/{range}.pbf`,
      sources: {'harness-symbols': {type: 'geojson', data: emptyCollection}},
      layers: [
        {id: 'harness-background', type: 'background', paint: {'background-color': '#f2efe9'}},
        {
          id: 'harness-symbols',
          type: 'symbol',
          source: 'harness-symbols',
          minzoom: 24,
          layout: {'text-field': '', 'text-font': ['Open Sans Semibold']}
        }
      ]
    },
    center: [19.26, 42.44],
    zoom: 19,
    maxZoom: 23,
    fadeDuration: 0,
    attributionControl: false,
    renderWorldCopies: false
  });
  await new Promise((resolve, reject) => {
    map.once('load', resolve);
    map.once('error', reject);
  });
  return map;
}

function createHarnessState({sourceEntries, rulesConfig, map, layerId}) {
  const sources = new Map(sourceEntries);
  const rules = validateLayerRules(rulesConfig, [...sources.keys()]);
  const session = new EditSession(sources);
  const activeLayer = editorLayers.find(({id}) => id === layerId);
  const state = {
    map,
    sources,
    rules,
    session,
    activeLayer,
    commands: createActiveLayerCommands(session, () => activeLayer),
    overlay: createSourceOverlay(map),
    jointLayer: createJointLayer(map),
    handles: createHandleLayer(map),
    picking: createMapPicking({map, session}),
    entries: []
  };
  // The borders are context here: the coast is a part of them, but only the active layer is drawn and picked.
  state.entriesOf = filename => session.workingEntries(filename);
  state.context = () => behaviorContextOf(state);
  return state;
}

function behaviorContextOf(state) {
  return createBehaviorContext({
    session: state.session,
    rules: state.rules,
    map: state.map,
    layer: state.activeLayer,
    isPhone: () => false,
    isMagnetOn,
    entriesOf: state.entriesOf,
    shownLevel: () => null,
    select: entry => selectObject(state, entry),
    startNew: choice => startNewFeature(state, choice),
    showPath: (coordinates, colour) => state.overlay.setPath(coordinates, colour)
  });
}

function selectObject(state, entry) {
  if (state.editing.hasUnappliedEdit) {
    setStatus('Apply or Cancel the current edit first.');
    return false;
  }
  const feature = entry.feature;
  if (!feature) return false;
  state.editing.close();
  const behavior = behaviorOf(entry.filename, feature, state.activeLayer.id);
  element('selection-kind').textContent = behavior.kind(feature);
  element('selection-title').textContent = behavior.title(feature, state.context());
  state.overlay.setSelection(feature.geometry ? feature : null);
  state.editing.openExisting({...entry, feature});
  return true;
}

function startNewFeature(state, {label, filename, shape, properties, geometry}) {
  state.editing.close();
  const localId = `local:${crypto.randomUUID()}`;
  element('selection-title').textContent = label;
  state.editing.openNew(filename, localId, shape, {geometry, properties: {entityId: localId, ...properties}});
}

function showInspector() {
  element('editor').hidden = false;
}

function hideInspector() {
  element('editor').hidden = true;
}

function updateChangeCount(state) {
  const count = state.session.changeCount() + state.session.fieldItems().length;
  element('change-count').textContent = String(count);
  element('change-count').hidden = count === 0;
}

function showStatus(state) {
  const count = state.entries.length;
  setStatus(`${state.activeLayer.name} · ${count} objects · editable`);
}

function createEditing(state) {
  return new InspectorEditing({
    commands: state.commands,
    session: state.session,
    rules: state.rules,
    overlay: state.overlay,
    map: state.map,
    handles: state.handles,
    isPhone: () => false,
    behaviorContext: state.context,
    showMarks: marks => state.jointLayer.showMarks(marks),
    onRecorded: message => {
      refreshOverlay(state);
      if (message) showToast(message, {action: () => {
        state.commands.undo();
        refreshOverlay(state);
        updateChangeCount(state);
      }});
      else hideToast();
    },
    onClosed: () => refreshOverlay(state),
    onMarkedForDeletion: () => {},
    onNoteWanted: () => {},
    isResolving: () => false,
    showInspector,
    hideInspector,
    releaseInspectorFocus: () => false,
    focusStatus: () => {},
    onEditStateChanged: () => updateChangeCount(state)
  });
}

const viewBounds = state => {
  const bounds = state.map.getBounds();
  return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
};

// The whole app draws water joints through the shared roads host; the harness calls that same code.
function renderJoints(state) {
  state.jointLayer.show(
    roadsJointsToShow({
      layer: state.activeLayer,
      bounds: viewBounds(state),
      context: state.context(),
      shownLevel: null,
      zoom: state.map.getZoom()
    })
  );
}

function refreshOverlay(state) {
  state.entries = layerEntries(state.activeLayer, state.entriesOf);
  const changedFeatures = new Set(
    state.session.changedFiles().flatMap(filename => state.session.changes(filename).map(({after}) => after).filter(Boolean))
  );
  const collection = overlayCollection(
    state.entries,
    entry => (changedFeatures.has(entry.feature) ? 'applied' : 'editable'),
    () => ({})
  );
  state.overlay.setData(collection);
  state.overlay.setApplied([]);
  state.overlay.setInteriorsPickable(true);
  renderJoints(state);
  showStatus(state);
}

// Map core draws nothing here, so only the guides can be tapped.
const entriesUnder = (state, point) =>
  state.picking.entriesAt(point, {
    layer: state.activeLayer,
    files: layerFiles(state.activeLayer),
    guideLayerIds: state.overlay.layerIds,
    interiorLayerId: state.overlay.interiorLayerId,
    entries: state.entries,
    shownEntries: state.entries,
    shownLevel: null,
    hasGuidesOnly: true
  });

function selectFeatureAtClick(state, event) {
  if (state.editing.hasGeometryTool) {
    state.editing.tap(event);
    return;
  }
  if (state.editing.hasUnappliedEdit) {
    setStatus('Apply or Cancel the current edit first.');
    return;
  }
  const [entry] = entriesUnder(state, event.point);
  if (entry) selectObject(state, entry);
  else state.editing.close();
}

function installMapListeners(state) {
  state.map.on('click', event => selectFeatureAtClick(state, event));
  state.map.on('dblclick', event => {
    if (state.editing.finishWithDoubleClick()) event.preventDefault();
  });
  state.map.on('idle', () => renderJoints(state));
}

// Mounts one nature layer as the app registers it: its behaviors, a session, the inspector and the map overlays. No
// app.js, side panel, toolbar or source table: only the elements these modules actually read.
export async function mountNatureHarness({sourceEntries, rulesConfig, appBase, layerId}) {
  const map = await createHarnessMap(appBase);
  const state = createHarnessState({sourceEntries, rulesConfig, map, layerId});
  window.editorDebug = {map};
  state.editing = createEditing(state);
  state.editing.registerActions();
  element('close-inspector').onclick = () => state.editing.close();
  element('draw-choices').replaceChildren(
    ...drawChoicesOf(state.activeLayer).map(choice => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = choice.label;
      button.onclick = () => startNewFeature(state, choice);
      return button;
    })
  );
  installMapListeners(state);
  // A moved coast moves the borders on it, and those say themselves what follows them.
  for (const behaviors of [greenBehaviors, waterBehaviors, settlementBehaviors]) registerBehaviors(behaviors);
  refreshOverlay(state);
  window.natureHarness = {
    exportChangeset: envelope =>
      buildChangeset(
        state.session,
        state.sources,
        envelope ?? {id: 'browser-test', createdAt: new Date().toISOString(), author: 'Browser Test', reason: 'Browser test'},
        state.rules
      )
  };
}
