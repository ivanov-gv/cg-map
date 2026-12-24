// Browser-side harness for roads and junctions. The test replaces __APP_BASE__ with the served editor root, so this
// module imports the same component modules as app.js and mounts only those, on a small map and a small DOM.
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
import {behaviorOf, createBehaviorContext, registerBehaviors} from '__APP_BASE__layers/shared/layer-behaviors.js';
import {featureForEntry, junctionBehaviors, junctionFile, junctionRule} from '__APP_BASE__layers/roads/layer-junctions.js';
import {bridgeBehaviors} from '__APP_BASE__layers/roads/layer-bridges.js';
import {roadBehaviors} from '__APP_BASE__layers/roads/layer-roads.js';
import {layerJoints, levelFacts, levelsOfRoadEnds} from '__APP_BASE__layers/shared/layer-joints.js';
import {validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';
import {createSourceOverlay, overlayCollection} from '__APP_BASE__source-data/source-overlay.js';
import {showLevelPicker} from '__APP_BASE__layers/roads/level-picker.js';
import {roadsJointsToShow, roadsPickableEntries} from '__APP_BASE__layers/roads/roads-host.js';

const changesetEnvelope = {
  id: 'browser-test',
  createdAt: '2026-12-01T10:00:00.000Z',
  author: 'Browser Test',
  reason: 'Browser test'
};
const element = id => document.getElementById(id);
const setStatus = message => {
  element('status').textContent = message;
};

// A local style gives the production overlays a symbol layer to sit under without loading the basemap archive.
// The map is a bare engine instance: map-core's createMap installs its own style and assets, which this harness avoids.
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

function createHarnessState({sourceEntries, rulesConfig, map}) {
  const sources = new Map(sourceEntries);
  let rules = validateLayerRules(rulesConfig, [...sources.keys()]);
  rules = {...rules, layers: {...rules.layers, [junctionFile]: junctionRule}};
  const session = new EditSession(sources);
  const activeLayer = editorLayers.find(layer => layer.id === 'roads');
  const state = {
    map,
    sources,
    rules,
    session,
    activeLayer,
    commands: createActiveLayerCommands(session, () => activeLayer),
    overlay: createSourceOverlay(map),
    // This map has no cartography of its own, so there is nothing to pick but the guides.
    picking: createMapPicking({map, session, canonicalSelection: {entriesAt: () => [], entriesInView: () => []}}),
    jointLayer: createJointLayer(map),
    handles: createHandleLayer(map),
    activeEntries: [],
    shownLevel: null,
    clickCount: 0
  };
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
    entriesOf: filename => state.session.workingEntries(filename),
    shownLevel: () => state.shownLevel,
    select: entry => selectObject(state, entry),
    startNew: ({filename, shape, properties, geometry}) => {
      const localId = `local:${crypto.randomUUID()}`;
      state.editing.openNew(filename, localId, shape, {properties, geometry});
    },
    pick: () => Promise.resolve(null),
    pickPoint: () => Promise.resolve(null),
    showPath: (coordinates, colour) => state.overlay.setPath(coordinates, colour)
  });
}

function selectObject(state, entry) {
  if (state.editing.hasUnappliedEdit) {
    setStatus('Apply or Cancel the current edit first.');
    return false;
  }
  const feature = featureForEntry(entry, state.session);
  if (!feature) return false;
  state.editing.close();
  const behavior = behaviorOf(entry.filename, feature, state.activeLayer.id);
  element('selection-kind').textContent = behavior.kind(feature);
  element('selection-title').textContent = behavior.title(feature, state.context());
  state.overlay.setSelection(feature.geometry ? feature : null);
  state.editing.openExisting({...entry, feature});
  return true;
}

function updateChangeCount(state) {
  const count = state.session.changeCount();
  element('change-count').textContent = String(count);
  element('change-count').hidden = count === 0;
}

function showStatus(state) {
  setStatus(`Roads · ${state.activeEntries.length} objects · editable`);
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
      }});
      else hideToast();
    },
    onClosed: () => refreshOverlay(state),
    onMarkedForDeletion: () => {},
    onNoteWanted: () => {},
    isResolving: () => false,
    showInspector: () => {
      element('editor').hidden = false;
    },
    hideInspector: () => {
      element('editor').hidden = true;
    },
    releaseInspectorFocus: () => false,
    focusStatus: () => {},
    onEditStateChanged: () => updateChangeCount(state)
  });
}

function viewBounds(state) {
  const bounds = state.map.getBounds();
  return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
}

function renderJoints(state) {
  state.jointLayer.show(
    roadsJointsToShow({
      layer: state.activeLayer,
      bounds: viewBounds(state),
      context: state.context(),
      shownLevel: state.shownLevel,
      zoom: state.map.getZoom()
    })
  );
}

function renderLevels(state) {
  state.overlay.setShownLevel(state.shownLevel);
  const levelsInView = layerJoints.roads.levels(viewBounds(state), state.context());
  const levels = new Set(levelsInView);
  if (state.shownLevel !== null) levels.add(state.shownLevel);
  showLevelPicker([...levels], state.shownLevel, level => {
    state.shownLevel = level;
    refreshOverlay(state);
  });
}

function refreshOverlay(state) {
  const {activeLayer, overlay, session} = state;
  const context = state.context();
  state.activeEntries = layerEntries(activeLayer, context.entriesOf);
  const changedFeatures = new Set(
    session.changedFiles().flatMap(filename => session.changes(filename).map(({after}) => after).filter(Boolean))
  );
  const levelOfNode = levelsOfRoadEnds(context);
  const collection = overlayCollection(
    state.activeEntries,
    entry => (changedFeatures.has(entry.feature) ? 'applied' : 'editable'),
    entry => levelFacts(entry, levelOfNode)
  );
  overlay.setData(collection);
  overlay.setApplied([]);
  overlay.setInteriorsPickable(true);
  renderLevels(state);
  renderJoints(state);
  showStatus(state);
}

const pickableView = state => ({
  layer: state.activeLayer,
  files: layerFiles(state.activeLayer),
  guideLayerIds: state.overlay.layerIds,
  interiorLayerId: state.overlay.interiorLayerId,
  entries: state.activeEntries,
  shownEntries: state.activeEntries,
  shownLevel: state.shownLevel,
  levelOfNode: levelsOfRoadEnds(state.context()),
  hasGuidesOnly: true
});

// As in the app, a joint is picked before the roads under it.
function selectFeatureAtClick(state, event) {
  try {
    if (state.editing.hasGeometryTool) {
      state.editing.tap(event);
      return;
    }
    if (state.editing.hasUnappliedEdit) {
      setStatus('Apply or Cancel the current edit first.');
      return;
    }
    const joint = state.jointLayer.jointAt(event.point);
    const [target] = joint ? [layerJoints.roads.entry(joint)] : state.picking.entriesAt(event.point, pickableView(state));
    if (target) selectObject(state, target);
    else state.editing.close();
  } finally {
    state.clickCount += 1;
  }
}

function installMapListeners(state) {
  state.map.on('click', event => selectFeatureAtClick(state, event));
  state.map.on('dblclick', event => {
    if (state.editing.finishWithDoubleClick()) event.preventDefault();
  });
  state.map.on('moveend', () => renderLevels(state));
  state.map.on('idle', () => renderJoints(state));
}

// Mounts the roads layer as the app registers it: two behaviors, a session, the inspector and the map overlays. No
// app.js, side panel, toolbar or source table: only the elements these modules actually read.
export async function mountRoadsHarness({sourceEntries, rulesConfig, appBase}) {
  const map = await createHarnessMap(appBase);
  const state = createHarnessState({sourceEntries, rulesConfig, map});
  window.editorDebug = {map};
  state.editing = createEditing(state);
  state.editing.registerActions();
  element('close-inspector').onclick = () => {
    state.editing.close();
  };
  installMapListeners(state);
  for (const behaviors of [roadBehaviors, junctionBehaviors, bridgeBehaviors]) registerBehaviors(behaviors);
  refreshOverlay(state);
  // The overlay hides objects off the shown level, so a click can only prove what is hit-testable. Checking the shared
  // candidate filter with one synthetic hit per entry proves the off-level object is not selectable even if it stays in
  // the working entries.
  const candidateIdsAtShownLevel = () =>
    roadsPickableEntries({
      hits: state.activeEntries.map((entry, id) => ({id, properties: {sourceFile: entry.filename}})),
      entries: state.activeEntries,
      shownLevel: state.shownLevel,
      levelOfNode: levelsOfRoadEnds(state.context())
    }).map(({feature}) => feature.properties.entityId);
  window.roadsHarness = {
    candidateIdsAtShownLevel,
    clickCount: () => state.clickCount,
    exportChangeset: () => buildChangeset(state.session, state.sources, changesetEnvelope, state.rules)
  };
}
