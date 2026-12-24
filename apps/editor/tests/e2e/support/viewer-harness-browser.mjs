// Browser-side harness for the viewer cases that need a map but not app.js. The test replaces __APP_BASE__ with the
// served editor root, so this module imports the same components app.js imports and mounts only the one named by the
// test: the source overlay, the workspace panels or the object list. The basemap style is local: the fixture city fills
// GeoJSON sources, so no archive is needed.
import {
  createCanonicalEntityResolver,
  installPlaces,
  mapStyle,
  satelliteLayerIds,
  setSatelliteVisible
} from '__APP_BASE__map-core/index.js';
import {createMapDataClient} from '__APP_BASE__data-client/map-data.js';
import {createCanonicalSelection} from '__APP_BASE__data-client/selection.js';
import {browseStatus, layerStatusOf} from '__APP_BASE__app/status-messages.js';
import {
  hideInspector,
  installWorkspace,
  setPanelOpener,
  showCurrentLayer,
  showInspector,
  showPanel
} from '__APP_BASE__app/workspace-panels.js';
import {createActiveLayerCommands} from '__APP_BASE__editing/active-layer-commands.js';
import {EditSession} from '__APP_BASE__editing/edit-session.js';
import {newDeletionMark} from '__APP_BASE__editing/field-items.js';
import {buildingBehaviors} from '__APP_BASE__layers/buildings/layer-buildings.js';
import {placeBehaviors} from '__APP_BASE__layers/places/layer-places.js';
import {roadBehaviors} from '__APP_BASE__layers/roads/layer-roads.js';
import {contextEntries, editorLayers, layerEntries, layerFiles} from '__APP_BASE__layers/shared/editor-layers.js';
import {behaviorOf, createBehaviorContext, registerBehaviors} from '__APP_BASE__layers/shared/layer-behaviors.js';
import {levelFacts} from '__APP_BASE__layers/shared/layer-joints.js';
import {featureCapabilities, validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';
import {stopBehaviors} from '__APP_BASE__layers/stops/layer-stops.js';
import {createHandleLayer} from '__APP_BASE__map-tools/handle-layer.js';
import {createMapPicking} from '__APP_BASE__map-tools/map-picking.js';
import {ObjectList} from '__APP_BASE__map-tools/object-list.js';
import {objectListContents} from '__APP_BASE__map-tools/object-list-view.js';
import {InspectorEditing} from '__APP_BASE__inspector/inspector-editing.js';
import {createElementWithText} from '__APP_BASE__shared/dom.js';
import {identityText} from '__APP_BASE__source-data/object-identity.js';
import {createSourceOverlay, guideMinZoom, overlayCollection} from '__APP_BASE__source-data/source-overlay.js';

const element = id => document.getElementById(id);
const emptyCollection = () => ({type: 'FeatureCollection', features: []});
const cityCentre = [19.26, 42.44];
const applyOrCancelMessage = 'Apply or Cancel the current edit first.';
// The published style's source layers that the viewer cases read. The rest keep empty local sources, so that the style
// still loads as it is.
const tileLayerFiles = {
  buildings: 'buildings.geojson',
  green_area_labels: 'green-areas.geojson',
  land: 'surface.geojson',
  railways: 'railways.geojson',
  roads: 'roads.geojson',
  water: 'surface.geojson'
};
const placesFile = 'places.geojson';

// The places of the fixture city as the published catalog would list them.
function fixtureCatalog(catalog, placeFeatures) {
  const upstreamFacts = ['entityId', 'entityVersion', 'sourceMemberships', 'kind', 'buildingEntityId'];
  const entities = placeFeatures.map(({properties, geometry}) => ({
    entityId: properties.entityId,
    owner: placesFile,
    facts: Object.fromEntries(Object.entries(properties).filter(([name]) => !upstreamFacts.includes(name))),
    links: {},
    iconPoint: geometry.coordinates
  }));
  return {...catalog, entities};
}

const localSourceId = sourceLayer => `basemap-${sourceLayer}`;

// The published style over GeoJSON sources, so no archive is needed.
function localStyleOf(sources, appBase) {
  const published = mapStyle('pmtiles://fixture', appBase);
  const basemapLayers = published.layers.filter(layer => layer.source === 'basemap');
  const localSources = Object.fromEntries(
    [...new Set(basemapLayers.map(layer => layer['source-layer']))].map(sourceLayer => {
      const features = sources.get(tileLayerFiles[sourceLayer])?.collection.features ?? [];
      const data = {type: 'FeatureCollection', features: features.filter(({geometry}) => geometry)};
      return [localSourceId(sourceLayer), {type: 'geojson', data}];
    })
  );
  const layers = published.layers.map(layer => {
    if (layer.source !== 'basemap') return layer;
    const {'source-layer': sourceLayer, ...local} = layer;
    return {...local, source: localSourceId(sourceLayer)};
  });
  return {version: 8, glyphs: published.glyphs, sources: localSources, layers};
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

function createState({sources, rulesConfig, catalog, visibility, mount, isPhone, map}) {
  const session = new EditSession(sources);
  const state = {
    map,
    sources,
    rules: validateLayerRules(rulesConfig, [...sources.keys()]),
    session,
    activeLayer: null,
    activeEntries: [],
    shownEntries: [],
    areGuidesVisible: true,
    isSatelliteVisible: false,
    isLayerLoading: false,
    isPhone,
    clickCandidates: null,
    remembered: []
  };
  if (mount === 'workspace') return state;
  installMapParts(state, catalog, visibility);
  if (mount === 'overlay') return state;
  state.objectList = new ObjectList(entry => {
    const isSelected = selectObject(state, entry, true);
    if (isSelected && !element('objects-panel').hidden) showPanel(null);
  });
  if (mount === 'selection') installEditing(state);
  return state;
}

// The map layers and the picking of the app, over the places of the fixture city.
function installMapParts(state, catalog, visibility) {
  const {map, session, sources} = state;
  const cityCatalog = fixtureCatalog(catalog, sources.get(placesFile).collection.features);
  const resolver = createCanonicalEntityResolver(cityCatalog, visibility);
  const placeLayerIds = installPlaces(map, cityCatalog, visibility).layerIds;
  const canonicalSelection = createCanonicalSelection({map, resolver, placeLayerIds});
  state.commands = createActiveLayerCommands(session, () => state.activeLayer);
  state.overlay = createSourceOverlay(map);
  state.picking = createMapPicking({map, session, canonicalSelection});
  for (const behaviors of [buildingBehaviors, placeBehaviors, roadBehaviors, stopBehaviors]) registerBehaviors(behaviors);
}

const pickableView = state => ({
  files: layerFiles(state.activeLayer),
  layer: state.activeLayer,
  guideLayerIds: state.areGuidesVisible ? state.overlay.layerIds : [],
  interiorLayerId: state.areGuidesVisible ? state.overlay.interiorLayerId : null,
  entries: state.activeEntries,
  shownEntries: state.shownEntries,
  shownLevel: null,
  hasGuidesOnly: false
});

function behaviorContextOf(state) {
  return createBehaviorContext({
    session: state.session,
    rules: state.rules,
    map: state.map,
    layer: state.activeLayer,
    isPhone: () => state.isPhone,
    isMagnetOn: () => false,
    entriesOf: filename => state.session.workingEntries(filename),
    shownLevel: () => null,
    select: entry => selectObject(state, entry, true),
    startNew: () => {},
    pick: () => Promise.resolve(null),
    pickPoint: () => Promise.resolve(null),
    showPath: (coordinates, colour) => state.overlay.setPath(coordinates, colour)
  });
}

// The same inspector wiring app.js gives the selection path, without its field items, drafts or review panel.
function installEditing(state) {
  state.editing = new InspectorEditing({
    commands: state.commands,
    session: state.session,
    rules: state.rules,
    overlay: state.overlay,
    map: state.map,
    handles: createHandleLayer(state.map),
    isPhone: () => state.isPhone,
    behaviorContext: () => behaviorContextOf(state),
    showMarks: () => {},
    onRecorded: () => {
      refreshOverlay(state);
      setStatus(layerStatus(state));
      renderObjectList(state);
    },
    onClosed: () => clearSelection(state),
    onMarkedForDeletion: (entry, name) => {
      state.session.saveFieldItem(newDeletionMark(entry, name, state.activeLayer.id));
      renderObjectList(state);
    },
    onNoteWanted: () => {},
    isResolving: () => false,
    showInspector,
    hideInspector,
    releaseInspectorFocus: () => {
      const hadFocus =
        element('editor').contains(document.activeElement) || element('edit-actions').contains(document.activeElement);
      if (hadFocus) element('current-layer').focus({preventScroll: true});
      return hadFocus;
    },
    focusStatus: () => element('status').focus(),
    onEditStateChanged: () => {}
  });
  state.editing.registerActions();
}

function setStatus(message) {
  element('status').textContent = message;
}

const layerStatus = state =>
  layerStatusOf({layer: state.activeLayer, objectCount: state.activeEntries.length, isEditable: true});

function clearSelection(state) {
  state.editing?.close();
  hideInspector();
  state.overlay.setSelection(null);
  element('editor').hidden = true;
  element('selection-kind').textContent = '';
  element('selection-title').textContent = 'Select an object';
  element('selection-source').textContent = '';
  element('identity').textContent = '';
  element('properties').replaceChildren();
  element('selection-details').open = false;
  setStatus(layerStatus(state));
}

function showSelection(state, entry, shouldFocus = false) {
  const {filename, feature} = entry;
  const behavior = behaviorOf(filename, feature, state.activeLayer.id);
  const title = behavior.title(feature, behaviorContextOf(state));
  state.editing?.close();
  showInspector();
  element('editor').hidden = false;
  element('open-inspector').hidden = true;
  element('selection-kind').textContent = behavior.kind(feature);
  element('selection-title').textContent = title;
  element('selection-source').textContent = `${filename} · ${identityText(entry)}`;
  element('identity').textContent = `Pinned source SHA-256: ${state.sources.get(filename).metadata.sha256}`;
  element('properties').replaceChildren(
    ...Object.entries(feature.properties).flatMap(([name, value]) => [
      createElementWithText('dt', name),
      createElementWithText('dd', typeof value === 'object' ? JSON.stringify(value) : String(value))
    ])
  );
  element('selection-details').open = false;
  state.overlay.setSelection(feature.geometry ? feature : null);
  setStatus(`${state.activeLayer.name} · ${title} selected`);
  if (state.editing && featureCapabilities(feature, state.rules.layers[filename]).canModify) {
    state.editing.openExisting(entry);
  }
  if (shouldFocus) element('close-inspector').focus();
}

// The app resolves a list entry against the session before showing it, so a stale entry cannot reopen a deleted object.
function selectObject(state, entry, shouldFocus = false) {
  if (!state.activeLayer || state.isLayerLoading) return false;
  if (state.editing?.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage);
    return false;
  }
  const feature = state.session.workingFeature(entry.filename, entry.key);
  if (!feature) return false;
  showSelection(state, {...entry, feature}, shouldFocus);
  return true;
}

function refreshOverlay(state) {
  const {activeLayer, overlay, session} = state;
  if (!activeLayer) {
    overlay.setData(emptyCollection());
    setStatus(browseStatus);
    return;
  }
  const entriesOf = filename => session.workingEntries(filename);
  state.activeEntries = layerEntries(activeLayer, entriesOf, state.isPhone);
  state.shownEntries = [...state.activeEntries, ...contextEntries(activeLayer, entriesOf)];
  const changed = new Set(
    session.changedFiles().flatMap(filename => session.changes(filename).map(({after}) => after).filter(Boolean))
  );
  const stateOf = entry => (changed.has(entry.feature) ? 'applied' : 'editable');
  overlay.setData(overlayCollection(state.shownEntries, stateOf, levelFacts));
  overlay.setApplied([]);
  overlay.setGuideMinZoom(activeLayer.guideMinZoom ?? guideMinZoom, activeLayer.pointGuideMinZoom);
  overlay.setInteriorsPickable(state.areGuidesVisible);
  clearSelection(state);
}

function setActiveLayer(state, layer) {
  state.activeLayer = layer;
  state.clickCandidates = null;
  showCurrentLayer(layer.name);
  for (const option of element('layer-choices').querySelectorAll('[data-layer]')) {
    option.setAttribute('aria-pressed', String(option.dataset.layer === layer.id));
  }
  element('edit-guides').hidden = false;
  refreshOverlay(state);
  state.isLayerLoading = true;
  renderObjectList(state);
  state.map.once('idle', () => finishLoading(state));
  // Choosing a layer closes its picker, as app.js does after a successful switch.
  showPanel(null);
}

function selectFeatureAtClick(state, event) {
  if (!state.activeLayer || state.isLayerLoading) return;
  // As in the app, a stray tap must not discard a typed edit, and an empty tap closes a chooser.
  if (state.editing?.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage);
    return;
  }
  const hadCandidates = state.clickCandidates !== null;
  state.clickCandidates = null;
  if (hadCandidates && !element('objects-panel').hidden) showPanel(null);
  const candidates = state.picking.entriesAt(event.point, pickableView(state));
  if (candidates.length === 0) clearSelection(state);
  else if (candidates.length === 1 || !state.objectList) selectObject(state, candidates[0]);
  else {
    state.clickCandidates = candidates;
    showPanel('objects-panel');
    setPanelOpener(element('open-objects'));
    renderObjectList(state);
    state.objectList.focusFirst();
  }
}

function renderObjectList(state) {
  const list = state.objectList;
  if (!list || element('objects-panel').hidden) return;
  const {heading, entries, message} = objectListContents({
    activeLayer: state.activeLayer,
    isLoading: state.isLayerLoading,
    isMoving: state.map.isMoving(),
    candidates: state.clickCandidates,
    visibleEntries: () => state.picking.entriesInView(pickableView(state)),
    shapelessEntries: () => state.activeEntries.filter(entry => !entry.feature.geometry)
  });
  list.render(entries, heading, message);
}

function finishLoading(state) {
  if (!state.isLayerLoading) return;
  state.isLayerLoading = false;
  renderObjectList(state);
}

function toggleGuides(state) {
  state.areGuidesVisible = !state.areGuidesVisible;
  state.overlay.setGuidesVisible(state.areGuidesVisible);
  state.overlay.setInteriorsPickable(state.areGuidesVisible);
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
    state.clickCandidates = null;
    showCurrentLayer(null);
    for (const option of element('layer-choices').querySelectorAll('[data-layer]')) {
      option.setAttribute('aria-pressed', 'false');
    }
    element('edit-guides').hidden = true;
    clearSelection(state);
    showPanel(null);
  };
  element('close-inspector').onclick = () => {
    element('editor').hidden = true;
    element('open-inspector').hidden = false;
  };
  element('open-inspector').onclick = () => {
    showInspector();
    element('close-inspector').focus();
  };
  for (const layer of editorLayers) {
    const button = createElementWithText('button', layer.name);
    button.type = 'button';
    button.dataset.layer = layer.id;
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => setActiveLayer(state, layer);
    element('layer-choices').append(button);
  }
  element('satellite').disabled = false;
  element('satellite').onclick = () => toggleSatellite(state);
  element('edit-guides').onclick = () => toggleGuides(state);
  element('open-objects').disabled = false;
  element('open-objects').onclick = () => {
    state.clickCandidates = null;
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
    state.clickCandidates = null;
    state.isLayerLoading = true;
    renderObjectList(state);
  });
  state.map.on('idle', () => finishLoading(state));
}

function installWorkspaceHarness() {
  showCurrentLayer('Places & points');
  setStatus(layerStatusOf({layer: {name: 'Places & points'}, objectCount: 3, isEditable: true}));
}

const emptyStyle = {
  version: 8,
  sources: {},
  layers: [{id: 'harness-background', type: 'background', paint: {'background-color': '#f2efe9'}}]
};

export async function mountViewerHarness({sourceEntries, rulesConfig, appBase, mount, isPhone}) {
  const dataClient = createMapDataClient({baseURL: appBase});
  const [catalog, visibility] = await Promise.all([dataClient.loadCatalog(), dataClient.visibilityConfig()]);
  const sources = new Map(sourceEntries);
  const map = await createHarnessMap(mount === 'workspace' ? emptyStyle : localStyleOf(sources, appBase), mount);
  const state = createState({sources, rulesConfig, catalog, visibility, mount, isPhone, map});
  installWorkspace({
    cancelActiveGesture: () => false,
    isSwitchDialogOpen: () => false,
    closeSwitchDialog: () => {},
    leaveMode: () => false,
    onInspectorOpened: () => {}
  });
  if (mount === 'workspace') installWorkspaceHarness();
  else {
    installControls(state);
    installMapInteraction(state);
    setStatus(browseStatus);
  }
  window.viewerHarness = {
    recordEdit: (filename, entityId, properties) => {
      const [{key, feature}] = state.session.entriesOfEntity(filename, entityId);
      const after = {...feature, properties: {...feature.properties, ...properties}};
      state.commands.recordEdits([{filename, key, after}]);
      refreshOverlay(state);
    },
    // A list entry captured before an edit lets a test prove that selection resolves the current working feature.
    rememberEntries: () => {
      state.remembered = state.activeEntries.slice();
    },
    selectRemembered: index => selectObject(state, state.remembered[index], true)
  };
}
