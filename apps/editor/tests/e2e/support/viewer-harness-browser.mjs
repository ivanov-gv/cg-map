// Browser-side harness for the viewer cases that need a map but not app.js. The test replaces __APP_BASE__ with the
// served editor root, so this module imports the same components app.js imports and mounts only the one named by the
// test: the source overlay, the workspace panels or the object list. The basemap style is local: published layers carry
// fixture-city features in GeoJSON sources, so no archive or network is needed.
import {
  hitTest,
  installPlaces,
  mapStyle,
  parseVisibilityConfig,
  satelliteLayerIds,
  setSatelliteVisible
} from '__APP_BASE__map-core/index.js';
import {browseStatus, layerStatusOf} from '__APP_BASE__app/status-messages.js';
import {installWorkspace, showPanel} from '__APP_BASE__app/workspace-panels.js';
import {createActiveLayerCommands} from '__APP_BASE__editing/active-layer-commands.js';
import {EditSession} from '__APP_BASE__editing/edit-session.js';
import {addressBehaviors, gapBehaviors} from '__APP_BASE__layers/addresses/layer-addresses.js';
import {buildingBehaviors} from '__APP_BASE__layers/buildings/layer-buildings.js';
import {bridgeBehaviors} from '__APP_BASE__layers/roads/layer-bridges.js';
import {junctionBehaviors} from '__APP_BASE__layers/roads/layer-junctions.js';
import {greenBehaviors} from '__APP_BASE__layers/green/layer-green.js';
import {placeBehaviors} from '__APP_BASE__layers/places/layer-places.js';
import {reliefBehaviors} from '__APP_BASE__layers/relief/layer-relief.js';
import {roadBehaviors} from '__APP_BASE__layers/roads/layer-roads.js';
import {routeBehaviors} from '__APP_BASE__layers/routes/layer-routes.js';
import {railwayBehaviors} from '__APP_BASE__layers/transport/layer-railways.js';
import {settlementBehaviors} from '__APP_BASE__layers/settlements/layer-settlements.js';
import {sketchBehaviors} from '__APP_BASE__layers/shared/layer-sketches.js';
import {stopBehaviors} from '__APP_BASE__layers/stops/layer-stops.js';
import {waterBehaviors} from '__APP_BASE__layers/water/layer-water.js';
import {availableLayers, layerIdOfFile} from '__APP_BASE__layers/shared/editor-layers.js';
import {behaviorOf, createBehaviorContext, registerBehaviors} from '__APP_BASE__layers/shared/layer-behaviors.js';
import {levelFacts} from '__APP_BASE__layers/shared/layer-joints.js';
import {createJointLayer} from '__APP_BASE__layers/shared/joint-layer.js';
import {isPickableEntry, roadsPickableEntries} from '__APP_BASE__layers/roads/roads-host.js';
import {validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';
import {ObjectList} from '__APP_BASE__map-tools/object-list.js';
import {basemapLayersFromStyle} from '__APP_BASE__map-tools/basemap-layers.js';
import {WorkingMap} from '__APP_BASE__map-tools/working-map.js';
import {createElementWithText} from '__APP_BASE__shared/dom.js';
import {createSourceOverlay, guideMinZoom, overlayCollection} from '__APP_BASE__source-data/source-overlay.js';

const element = id => document.getElementById(id);
const emptyCollection = () => ({type: 'FeatureCollection', features: []});
const cityCentre = [19.26, 42.44];
// Only the tile layers the moved cases read need fixture features. The rest keep empty local sources so the published
// style still loads and the editor derives its layer map from the real style.
const tileLayerFiles = {
  buildings: 'buildings.geojson',
  bridges: 'bridges.geojson',
  canyon_rims: 'canyon-rims.geojson',
  contours: 'contours.geojson',
  green_area_labels: 'protected-areas.geojson',
  land: 'land.geojson',
  protected_areas: 'protected-areas.geojson',
  railways: 'railways.geojson',
  roads: 'roads.geojson',
  slopes: 'slopes.geojson',
  summits: 'summits.geojson',
  water: 'water.geojson'
};

function featuresOf(sourceEntries, filename) {
  return sourceEntries.find(([name]) => name === filename)?.[1].collection.features ?? [];
}

function localStyleOf(sourceEntries, appBase) {
  const published = mapStyle('pmtiles://fixture', appBase);
  const featuresByFilename = new Map(sourceEntries);
  const sources = {
    'harness-stops': {type: 'geojson', data: {type: 'FeatureCollection', features: featuresOf(sourceEntries, 'transport-stops.geojson')}},
    'building-addresses': {type: 'geojson', data: {type: 'FeatureCollection', features: featuresOf(sourceEntries, 'building-labels.geojson')}}
  };
  for (const tileLayer of new Set(published.layers.filter(layer => layer.source === 'basemap').map(layer => layer['source-layer']))) {
    const filename = tileLayerFiles[tileLayer];
    const collection = filename ? featuresByFilename.get(filename)?.collection ?? emptyCollection() : emptyCollection();
    sources[`basemap-${tileLayer}`] = {type: 'geojson', data: collection};
  }
  const layers = published.layers.map(layer => {
    if (layer.source === 'basemap') {
      const local = {...layer, source: `basemap-${layer['source-layer']}`};
      delete local['source-layer'];
      return local;
    }
    return layer;
  });
  // Stops have no vector tile layer in this style, but they are normal cartography for the guide-off hit case.
  layers.push({
    id: 'harness-stops',
    type: 'circle',
    source: 'harness-stops',
    paint: {'circle-radius': 8, 'circle-color': '#193f36'}
  });
  return {
    original: published,
    style: {version: 8, glyphs: published.glyphs, sources, layers}
  };
}

async function createHarnessMap(style, mount) {
  const map = new window.maplibregl.Map({
    container: element('map'),
    style,
    center: cityCentre,
    zoom: 16,
    maxZoom: 24,
    fadeDuration: 0,
    attributionControl: false,
    renderWorldCopies: false
  });
  await new Promise((resolve, reject) => {
    map.once('load', resolve);
    map.once('error', reject);
  });
  if (mount !== 'workspace') {
    // The satellite toggle only changes visibility in the app; these stand in for the two local imagery layers.
    // Add them on top so hiding the basemap leaves imagery visible, as in the app.
    for (const id of satelliteLayerIds) {
      map.addLayer({id, type: 'background', layout: {visibility: 'none'}, paint: {'background-color': '#8b8b8b'}});
    }
  }
  window.editorDebug = {map};
  return map;
}

function createState({sourceEntries, rulesConfig, visibilityConfig, appBase, mount, draft, map, publishedStyle}) {
  const sources = new Map(sourceEntries.map(([filename, source]) => [filename, source]));
  const rules = validateLayerRules(rulesConfig, [...sources.keys()]);
  const visibility = parseVisibilityConfig(visibilityConfig);
  const session = new EditSession(sources);
  if (draft) session.restoreDraft(draft);
  const state = {
    appBase,
    mount,
    map,
    sources,
    rules,
    visibility,
    session,
    levels: new Set([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5]),
    commands: null,
    overlay: null,
    workingMap: null,
    jointLayer: null,
    objectList: null,
    activeLayer: null,
    activeEntries: [],
    areGuidesVisible: true,
    isSatelliteVisible: false,
    isLayerLoading: false,
    clickCount: 0
  };
  if (mount === 'workspace') return state;
  state.commands = createActiveLayerCommands(session, () => state.activeLayer);
  state.overlay = createSourceOverlay(map);
  state.jointLayer = createJointLayer(map);
  state.workingMap = new WorkingMap({
    map,
    basemapLayers: basemapLayersFromStyle(publishedStyle.layers),
    visibilityConfig: visibility,
    publishedPlaces: featuresOf(sourceEntries, 'places.geojson'),
    sharedSource: 'editor-source'
  });
  installPlaces(map, featuresOf(sourceEntries, 'places.geojson'), visibility);
  // The same behaviours app.js registers, so a picked feature reads and titles as it does in the app.
  for (const behaviors of [
    buildingBehaviors,
    addressBehaviors,
    placeBehaviors,
    roadBehaviors,
    bridgeBehaviors,
    greenBehaviors,
    waterBehaviors,
    reliefBehaviors,
    settlementBehaviors,
    stopBehaviors,
    routeBehaviors,
    railwayBehaviors,
    sketchBehaviors,
    junctionBehaviors
  ]) registerBehaviors(behaviors);
  registerBehaviors(gapBehaviors, 'addresses');
  if (mount === 'objects') {
    state.objectList = new ObjectList(entry => showSelection(state, entry));
  }
  return state;
}

function behaviorContextOf(state) {
  return createBehaviorContext({
    session: state.session,
    rules: state.rules,
    levels: state.levels,
    map: state.map,
    layer: state.activeLayer,
    isPhone: () => false,
    entriesOf: filename => (state.sources.has(filename) ? state.session.workingEntries(filename) : []),
    shownLevel: () => null,
    select: entry => showSelection(state, entry),
    startNew: () => {},
    pick: () => Promise.resolve(null),
    pickPoint: () => Promise.resolve(null),
    showPath: (coordinates, colour) => state.overlay.setPath(coordinates, colour)
  });
}

function setStatus(message) {
  element('status').textContent = message;
}

// A draft problem stays on screen while the layer that was chosen afterwards remains usable.
function showError(message) {
  const error = element('error');
  error.textContent = message;
  error.hidden = false;
  setStatus('Editor needs attention');
}

function layerStatus(state) {
  const count = state.activeEntries.filter(entry => isPickableEntry(entry, state.activeLayer)).length;
  const isEditable = state.activeLayer?.files.some(filename => !isReadOnly(state.rules, filename)) ?? false;
  return layerStatusOf({
    layer: state.activeLayer,
    objectCount: count,
    isEditable,
    filterHeading: null
  });
}

// The rule test is the same one app.js makes: a file with operations can be edited.
function isReadOnly(rules, filename) {
  const operations = rules.layers[filename]?.operations ?? [];
  return operations.length === 0;
}

function clearSelection(state) {
  state.overlay.setSelection(null);
  element('editor').hidden = true;
  element('selection-kind').textContent = '';
  element('selection-title').textContent = 'Select an object';
  element('selection-source').textContent = '';
  element('identity').textContent = '';
  element('source-id').textContent = '';
  element('properties').replaceChildren();
  setStatus(layerStatus(state));
}

function showSelection(state, entry) {
  const {filename, key, feature} = entry;
  const behavior = behaviorOf(filename, state.activeLayer.id);
  element('editor').hidden = false;
  element('open-inspector').hidden = true;
  element('selection-kind').textContent = behavior.kind(feature);
  element('selection-title').textContent = behavior.title(feature, behaviorContextOf(state));
  element('selection-source').textContent = `${filename} · feature ${key}`;
  element('identity').textContent = `Pinned source SHA-256: ${state.sources.get(filename).metadata.sha256}. Feature indices are revision-bound.`;
  element('source-id').textContent = feature.id === undefined ? '' : `Source feature ID: ${feature.id}`;
  element('properties').replaceChildren(
    ...Object.entries(feature.properties).flatMap(([name, value]) => [
      createElementWithText('dt', name),
      createElementWithText('dd', typeof value === 'object' ? JSON.stringify(value) : String(value))
    ])
  );
  state.overlay.setSelection(feature.geometry ? feature : null);
  setStatus(`${state.activeLayer.name} · feature ${key} selected`);
}

function refreshOverlay(state) {
  const {activeLayer, overlay, session} = state;
  if (!activeLayer) {
    overlay.setData(emptyCollection());
    setStatus(browseStatus);
    return;
  }
  state.activeEntries = activeLayer.files.flatMap(filename =>
    session.workingEntries(filename).filter(entry => isPickableEntry(entry, activeLayer))
  );
  const changed = new Set(
    session.changedFiles().flatMap(filename => session.changes(filename).map(({after}) => after).filter(Boolean))
  );
  const collection = overlayCollection(
    state.activeEntries,
    entry => (changed.has(entry.feature) ? 'applied' : 'editable'),
    entry => levelFacts(entry)
  );
  overlay.setData(collection);
  overlay.setApplied([]);
  overlay.setGuideMinZoom(activeLayer.guideMinZoom ?? guideMinZoom, activeLayer.pointGuideMinZoom);
  // WorkingMap draws features, not overlay entries, and groups them by sourceFile as app.js does.
  const featuresByFile = new Map(
    activeLayer.files.map(filename => [filename, collection.features.filter(feature => feature.properties.sourceFile === filename)])
  );
  try {
    state.workingMap.show(featuresByFile, new Set(activeLayer.files));
  } catch (error) {
    showError(`Drawing the changes failed: ${error.message}`);
  }
  clearSelection(state);
}

// A resumed draft is checked before a layer is chosen, as it is at startup. A bad feature is reported without
// preventing the layer and its inspector from working.
function showRestoredDraftProblem(state) {
  const changedFeatures = new Map(
    state.session.changedFiles().map(filename => [
      filename,
      state.session.changes(filename).map(({after}) => after).filter(Boolean)
    ])
  );
  if (changedFeatures.size === 0) return;
  try {
    state.workingMap.show(changedFeatures, new Set(changedFeatures.keys()));
  } catch (error) {
    showError(`Drawing the changes failed: ${error.message}`);
  }
}

function setActiveLayer(state, filename) {
  const layerId = layerIdOfFile(filename);
  state.activeLayer = availableLayers([...state.sources.keys()]).find(layer => layer.id === layerId);
  if (!state.activeLayer) throw new Error(`No layer for ${filename}`);
  element('current-layer-name').textContent = state.activeLayer.name;
  for (const option of element('layer-choices').querySelectorAll('[data-layer]')) {
    option.setAttribute('aria-pressed', String(option.dataset.filename === filename));
  }
  element('edit-guides').hidden = false;
  refreshOverlay(state);
}

function selectableLayerIds(state) {
  const published = state.activeLayer?.files.includes('transport-stops.geojson') ? ['harness-stops'] : [];
  return [
    ...published,
    ...state.workingMap.layerIds,
    ...state.overlay.inspectionLayerIds,
    ...(state.areGuidesVisible ? state.overlay.layerIds : [])
  ];
}

function selectFeatureAtClick(state, event) {
  try {
    if (!state.activeLayer || state.isLayerLoading) return;
    const candidates = roadsPickableEntries({
      hits: hitTest(state.map, event.point, selectableLayerIds(state)),
      entries: state.activeEntries,
      layer: state.activeLayer,
      shownLevel: null
    });
    if (candidates.length > 0) showSelection(state, candidates[0]);
    else clearSelection(state);
  } finally {
    state.clickCount += 1;
  }
}

function renderObjectList(state) {
  const list = state.objectList;
  if (!list || element('objects-panel').hidden) return;
  const heading = 'Objects in view';
  if (!state.activeLayer || state.isLayerLoading || state.map.isMoving()) {
    list.render([], heading, state.activeLayer ? 'Loading objects…' : 'Choose a layer to list its objects.');
    return;
  }
  const hits = state.map.queryRenderedFeatures({layers: selectableLayerIds(state)});
  list.render(roadsPickableEntries({hits, entries: state.activeEntries, layer: state.activeLayer, shownLevel: null}), heading, '');
}

function finishLoading(state) {
  if (!state.isLayerLoading) return;
  state.isLayerLoading = false;
  renderObjectList(state);
}

function toggleGuides(state) {
  state.areGuidesVisible = !state.areGuidesVisible;
  state.overlay.setGuidesVisible(state.areGuidesVisible);
  element('edit-guides').setAttribute('aria-pressed', String(state.areGuidesVisible));
  setStatus(layerStatus(state));
  // A presentation change holds clicks and the list until the next render, as it does in the app.
  state.isLayerLoading = true;
  renderObjectList(state);
  state.map.once('idle', () => finishLoading(state));
  state.map.triggerRepaint();
}

function toggleSatellite(state) {
  state.isSatelliteVisible = !state.isSatelliteVisible;
  setSatelliteVisible(state.map, state.isSatelliteVisible);
  element('satellite').setAttribute('aria-pressed', String(state.isSatelliteVisible));
}

function installControls(state) {
  element('browse').disabled = false;
  element('browse').onclick = () => {
    state.activeLayer = null;
    for (const option of element('layer-choices').querySelectorAll('[data-layer]')) {
      option.setAttribute('aria-pressed', 'false');
    }
    element('edit-guides').hidden = true;
    clearSelection(state);
  };
  element('close-inspector').onclick = () => {
    element('editor').hidden = true;
    element('open-inspector').hidden = false;
  };
  element('open-inspector').onclick = () => {
    element('editor').hidden = false;
    element('open-inspector').hidden = true;
  };
  const layerFiles = {
    'places.geojson': 'places.geojson',
    'roads.geojson': 'roads.geojson',
    'buildings.geojson': 'buildings.geojson',
    'land.geojson': 'land.geojson',
    'water.geojson': 'water.geojson',
    'building-labels.geojson': 'building-labels.geojson',
    'transport-stops.geojson': 'transport-stops.geojson'
  };
  for (const filename of Object.values(layerFiles)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.layer = layerIdOfFile(filename);
    button.dataset.filename = filename;
    button.setAttribute('aria-pressed', 'false');
    button.textContent = filename;
    button.onclick = () => setActiveLayer(state, filename);
    element('layer-choices').append(button);
  }
  element('satellite').disabled = false;
  element('satellite').onclick = () => toggleSatellite(state);
  element('edit-guides').onclick = () => toggleGuides(state);
  element('open-objects').disabled = false;
  element('open-objects').onclick = () => {
    showPanel('objects-panel', element('open-objects'));
    renderObjectList(state);
    state.objectList?.focusFirst();
  };
  element('undo').disabled = false;
  element('undo').onclick = () => {
    state.commands.undo();
    refreshOverlay(state);
  };
}

function installMapInteraction(state) {
  state.map.on('click', event => selectFeatureAtClick(state, event));
  state.map.on('movestart', () => {
    state.isLayerLoading = true;
    renderObjectList(state);
  });
  state.map.on('idle', () => finishLoading(state));
}

function installWorkspaceHarness() {
  installWorkspace({
    cancelActiveGesture: () => false,
    isSwitchDialogOpen: () => false,
    closeSwitchDialog: () => {},
    leaveMode: () => false
  });
  element('current-layer-name').textContent = 'Places & points';
  setStatus(layerStatusOf({layer: {name: 'Places & points'}, objectCount: 3, isEditable: true}));
}

export async function mountViewerHarness({sourceEntries, rulesConfig, visibility, appBase, mount, draft}) {
  const {original, style} = localStyleOf(sourceEntries, appBase);
  const map = await createHarnessMap(mount === 'workspace' ? {version: 8, sources: {}, layers: [
    {id: 'harness-background', type: 'background', paint: {'background-color': '#f2efe9'}}
  ]} : style, mount);
  const state = createState({sourceEntries, rulesConfig, visibilityConfig: visibility, appBase, mount, draft, map, publishedStyle: original});
  if (mount === 'workspace') installWorkspaceHarness();
  else {
    installControls(state);
    installMapInteraction(state);
    setStatus(browseStatus);
    if (draft) showRestoredDraftProblem(state);
  }
  window.viewerHarness = {
    activeLayerId: () => state.activeLayer?.id ?? null,
    clickCount: () => state.clickCount,
    isLoading: () => state.isLayerLoading,
    recordPlacesEdit: (index, properties) => {
      const places = state.session.workingEntries('places.geojson');
      const before = places[index].feature;
      const after = {...before, properties: {...before.properties, ...properties}};
      state.commands.recordEdits([{filename: 'places.geojson', key: String(index), after}]);
      refreshOverlay(state);
    },
    undo: () => {
      state.commands.undo();
      refreshOverlay(state);
    },
    // Discarding a resumed draft is what the whole-app case did: restore the published map, including its bands.
    discardAll: () => {
      state.session.discardAll();
      refreshOverlay(state);
      // With Browse active the app draws no working files, so restoring the published map removes its extra bands.
      if (!state.activeLayer) state.workingMap.hide();
    },
    exportDraft: () => state.session.exportDraft()
  };
}
