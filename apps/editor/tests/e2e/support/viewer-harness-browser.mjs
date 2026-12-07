// Browser-side harness for the viewer cases that need a map but not app.js. The test replaces __APP_BASE__ with the
// served editor root, so this module imports the same components app.js imports and mounts only the one named by the
// test: the source overlay, the workspace panels or the object list. The basemap style is local: fixture entries
// override canonical bundle features in GeoJSON sources, so no archive is needed.
import {
  buildPlaceMarkers,
  createCanonicalEntityResolver,
  hitTest,
  installPlaces,
  installPlaceIcons,
  mapStyle,
  markerKeys,
  placeBands,
  placeColors,
  placeLayers,
  satelliteLayerIds,
  setSatelliteVisible
} from '__APP_BASE__map-core/index.js';
import {createMapDataClient} from '__APP_BASE__data-client/map-data.js';
import {browseStatus, layerStatusOf} from '__APP_BASE__app/status-messages.js';
import {
  hideInspector,
  installWorkspace,
  setPanelOpener,
  showInspector,
  showPanel
} from '__APP_BASE__app/workspace-panels.js';
import {createActiveLayerCommands} from '__APP_BASE__editing/active-layer-commands.js';
import {EditSession} from '__APP_BASE__editing/edit-session.js';
import {newDeletionMark} from '__APP_BASE__editing/field-items.js';
import {addressBehaviors, gapBehaviors} from '__APP_BASE__layers/addresses/layer-addresses.js';
import {buildingBehaviors} from '__APP_BASE__layers/buildings/layer-buildings.js';
import {bridgeBehaviors} from '__APP_BASE__layers/roads/layer-bridges.js';
import {featureForEntry, junctionBehaviors} from '__APP_BASE__layers/roads/layer-junctions.js';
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
import {roadsClickTarget, roadsPickableEntries} from '__APP_BASE__layers/roads/roads-host.js';
import {featureCapabilities, validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';
import {ObjectList} from '__APP_BASE__map-tools/object-list.js';
import {objectListContents} from '__APP_BASE__map-tools/object-list-view.js';
import {createHandleLayer} from '__APP_BASE__map-tools/handle-layer.js';
import {InspectorEditing} from '__APP_BASE__inspector/inspector-editing.js';
import {createElementWithText} from '__APP_BASE__shared/dom.js';
import {createSourceOverlay, guideMinZoom, overlayCollection} from '__APP_BASE__source-data/source-overlay.js';

const element = id => document.getElementById(id);
const emptyCollection = () => ({type: 'FeatureCollection', features: []});
const cityCentre = [19.26, 42.44];
const applyOrCancelMessage = 'Apply or Cancel the current edit first.';
// Only the tile layers the moved cases read need fixture features. The rest keep empty local sources so the published
// style still loads and the editor derives its layer map from the real style.
const tileLayerFiles = {
  buildings: 'buildings.geojson',
  bridges: 'bridges.geojson',
  canyon_rims: 'canyon-rims.geojson',
  contours: 'relief.geojson',
  green_area_labels: 'green-areas.geojson',
  land: 'surface.geojson',
  protected_areas: 'green-areas.geojson',
  railways: 'railways.geojson',
  roads: 'roads.geojson',
  slopes: 'relief.geojson',
  summits: 'relief.geojson',
  water: 'surface.geojson'
};

function featuresOf(sourceEntries, filename) {
  return sourceEntries.find(([name]) => name === filename)?.[1].collection.features ?? [];
}

function catalogWithWorkingPlaces(catalog, session) {
  const places = session.workingEntries('places.geojson').flatMap(({feature}) => {
    if (feature.geometry?.type !== 'Point') return [];
    const facts = {...feature.properties};
    const {entityId, buildingEntityId} = facts;
    for (const name of ['entityId', 'buildingEntityId', 'entityVersion', 'sourceMemberships', 'kind']) delete facts[name];
    return [{
      entityId,
      owner: 'places.geojson',
      facts,
      links: buildingEntityId ? {buildingEntityId} : {},
      iconPoint: feature.geometry.coordinates
    }];
  });
  const placeIds = new Set(places.map(({entityId}) => entityId));
  return {
    ...catalog,
    entities: [...catalog.entities.filter(({entityId}) => !placeIds.has(entityId)), ...places]
  };
}

function placesDirectoryOf(catalog, config) {
  const resolver = createCanonicalEntityResolver(catalog, config);
  const directory = [];
  for (const entity of catalog.entities) {
    if (!entity.iconPoint) continue;
    let resolved = resolver.resolve(entity.entityId);
    if (!resolved.roles.length && entity.parts) {
      const partKeys = Object.keys(entity.parts)
        .map(Number)
        .filter(key => Number.isInteger(key) && key >= 0)
        .sort((left, right) => left - right);
      const partWithRole = partKeys.map(key => resolver.resolve(entity.entityId, key)).find(part => part.roles.length);
      if (partWithRole) resolved = partWithRole;
    }
    if (!resolved.roles.length) continue;
    directory.push({
      type: 'Feature',
      geometry: {type: 'Point', coordinates: resolved.iconPoint},
      properties: {
        ...resolved.facts,
        entityId: resolved.entityId,
        role: resolved.roles[0].value,
        visibilityLevel: resolved.visibilityLevel,
        entityPart: resolved.entityPart
      }
    });
  }
  return directory;
}

function refreshPlaces(state) {
  const catalog = catalogWithWorkingPlaces(state.catalog, state.session);
  const directory = placesDirectoryOf(catalog, state.visibility);
  const markers = buildPlaceMarkers(directory, markerKeys(directory));
  const data = {type: 'FeatureCollection', features: markers};
  const {names, icons} = placeLayers(placeBands(directory, state.visibility), state.visibility);
  const source = state.map.getSource('places');
  if (source) {
    for (const id of state.placeLayerIds) state.map.removeLayer(id);
    source.setData(data);
  } else {
    installPlaceIcons(state.map, placeColors);
    state.map.addSource('places', {type: 'geojson', data, promoteId: 'markerKey'});
  }
  for (const layer of [...names, ...icons]) state.map.addLayer(layer, 'road-labels');
  state.placeLayerIds = [...icons, ...names].map(layer => layer.id);
}

function localStyleOf(sourceEntries, appBase) {
  const published = mapStyle('pmtiles://fixture', appBase);
  const featuresByFilename = new Map(sourceEntries);
  const stopFeatures = featuresOf(sourceEntries, 'transport-stops.geojson').map((feature, index) => ({
    ...feature,
    id: index,
    properties: {...feature.properties, sourceFile: 'transport-stops.geojson'}
  }));
  const sources = {
    'harness-stops': {type: 'geojson', data: {type: 'FeatureCollection', features: stopFeatures}},
    'building-addresses': {type: 'geojson', data: {type: 'FeatureCollection', features: featuresOf(sourceEntries, 'buildings.geojson')}}
  };
  for (const tileLayer of new Set(published.layers.filter(layer => layer.source === 'basemap').map(layer => layer['source-layer']))) {
    const filename = tileLayerFiles[tileLayer];
    const sourceCollection = filename ? featuresByFilename.get(filename)?.collection ?? emptyCollection() : emptyCollection();
    const features = sourceCollection.features.map((feature, index) => ({
      ...feature,
      id: index,
      properties: {...feature.properties, sourceFile: filename}
    }));
    sources[`basemap-${tileLayer}`] = {type: 'geojson', data: {...sourceCollection, features}};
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
  return {version: 8, glyphs: published.glyphs, sources, layers};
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

function createState({sourceEntries, rulesConfig, catalog, visibilityConfig, appBase, mount, draft, isPhone, map}) {
  const sources = new Map(sourceEntries.map(([filename, source]) => [filename, source]));
  const rules = validateLayerRules(rulesConfig, [...sources.keys()]);
  const visibility = visibilityConfig;
  const session = new EditSession(sources);
  if (draft) session.restoreDraft(draft);
  const state = {
    appBase,
    mount,
    map,
    catalog,
    sources,
    rules,
    visibility,
    session,
    levels: new Set([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5]),
    commands: null,
    overlay: null,
    jointLayer: null,
    objectList: null,
    editing: null,
    activeLayer: null,
    activeEntries: [],
    areGuidesVisible: true,
    isSatelliteVisible: false,
    isLayerLoading: false,
    isPhone,
    clickCandidates: null,
    clickCount: 0,
    remembered: [],
    placeLayerIds: []
  };
  if (mount === 'workspace') return state;
  state.commands = createActiveLayerCommands(session, () => state.activeLayer);
  state.overlay = createSourceOverlay(map);
  state.jointLayer = createJointLayer(map);
  state.placeLayerIds = installPlaces(map, catalogWithWorkingPlaces(catalog, session), visibility).layerIds;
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
  if (mount === 'objects' || mount === 'selection') {
    state.objectList = new ObjectList(entry => {
      const isSelected = selectObject(state, entry, true);
      if (isSelected && !element('objects-panel').hidden) showPanel(null);
    });
  }
  if (mount === 'selection') installEditing(state);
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
    hasFile: filename => state.sources.has(filename),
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
    levels: state.levels,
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
      const hadFocus = element('editor').contains(document.activeElement) ||
        element('edit-actions').contains(document.activeElement);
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

function layerStatus(state) {
  const count = state.activeEntries.length;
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
  state.editing?.close();
  hideInspector();
  state.overlay.setSelection(null);
  element('editor').hidden = true;
  element('selection-kind').textContent = '';
  element('selection-title').textContent = 'Select an object';
  element('selection-source').textContent = '';
  element('identity').textContent = '';
  element('source-id').textContent = '';
  element('properties').replaceChildren();
  element('selection-details').open = false;
  setStatus(layerStatus(state));
}

function showSelection(state, entry, shouldFocus = false) {
  const {filename, key, feature} = entry;
  const behavior = behaviorOf(filename, state.activeLayer.id);
  state.editing?.close();
  showInspector();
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
  element('selection-details').open = false;
  state.overlay.setSelection(feature.geometry ? feature : null);
  setStatus(`${state.activeLayer.name} · feature ${key} selected`);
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
  const feature = featureForEntry(entry, state.session);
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
  state.activeEntries = activeLayer.files.flatMap(filename => session.workingEntries(filename));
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
  clearSelection(state);
}

function setActiveLayer(state, filename) {
  const layerId = layerIdOfFile(filename);
  state.activeLayer = availableLayers([...state.sources.keys()]).find(layer => layer.id === layerId);
  if (!state.activeLayer) throw new Error(`No layer for ${filename}`);
  state.clickCandidates = null;
  element('current-layer-name').textContent = state.activeLayer.name;
  for (const option of element('layer-choices').querySelectorAll('[data-layer]')) {
    option.setAttribute('aria-pressed', String(option.dataset.filename === filename));
  }
  element('edit-guides').hidden = false;
  refreshOverlay(state);
  state.isLayerLoading = true;
  renderObjectList(state);
  state.map.once('idle', () => finishLoading(state));
  // Choosing a layer closes its picker, as app.js does after a successful switch.
  showPanel(null);
}

function selectableLayerIds(state) {
  const published = state.activeLayer?.files.includes('transport-stops.geojson') ? ['harness-stops'] : [];
  return [...published, ...(state.areGuidesVisible ? state.overlay.layerIds : [])];
}

function selectFeatureAtClick(state, event) {
  try {
    if (!state.activeLayer || state.isLayerLoading) return;
    if (!state.editing) {
      const candidates = roadsPickableEntries({
        hits: hitTest(state.map, event.point, selectableLayerIds(state)),
        entries: state.activeEntries,
        layer: state.activeLayer,
        shownLevel: null
      });
      if (candidates.length > 0) showSelection(state, candidates[0]);
      else clearSelection(state);
      return;
    }
    // The selection mount follows app.js: a stray tap must not discard a typed edit, and an empty tap closes a chooser.
    if (state.editing.hasUnappliedEdit) {
      setStatus(applyOrCancelMessage);
      return;
    }
    const target = roadsClickTarget({
      point: event.point,
      jointLayer: state.jointLayer,
      layer: state.activeLayer,
      context: behaviorContextOf(state),
      entries: state.activeEntries,
      shownLevel: null,
      hitsOf: () => hitTest(state.map, event.point, selectableLayerIds(state))
    });
    if (target.entry) {
      selectObject(state, target.entry);
      return;
    }
    const hadCandidates = state.clickCandidates !== null;
    state.clickCandidates = null;
    if (hadCandidates && !element('objects-panel').hidden) showPanel(null);
    const candidates = target.candidates;
    if (candidates.length === 0) {
      clearSelection(state);
      return;
    }
    if (candidates.length === 1) {
      selectObject(state, candidates[0]);
      return;
    }
    state.clickCandidates = candidates;
    showPanel('objects-panel');
    setPanelOpener(element('open-objects'));
    renderObjectList(state);
    state.objectList.focusFirst();
  } finally {
    state.clickCount += 1;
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
    visibleEntries: () => roadsPickableEntries({
      hits: state.map.queryRenderedFeatures({layers: selectableLayerIds(state)}),
      entries: state.activeEntries,
      layer: state.activeLayer,
      shownLevel: null
    }),
    unplacedEntries: () => state.activeEntries.filter(entry => !entry.feature.geometry)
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
  const layerFiles = {
    'places.geojson': 'places.geojson',
    'roads.geojson': 'roads.geojson',
    'buildings.geojson': 'buildings.geojson',
    'surface.geojson': 'surface.geojson',
    'green-areas.geojson': 'green-areas.geojson',
    'transport-stops.geojson': 'transport-stops.geojson',
    'transit-routes.json': 'transit-routes.json'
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
    state.clickCandidates = null;
    showPanel('objects-panel', element('open-objects'));
    renderObjectList(state);
    state.objectList?.focusFirst();
  };
  element('undo').disabled = false;
  element('undo').onclick = () => {
    state.commands.undo();
    refreshPlaces(state);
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
  element('current-layer-name').textContent = 'Places & points';
  setStatus(layerStatusOf({layer: {name: 'Places & points'}, objectCount: 3, isEditable: true}));
}

export async function mountViewerHarness({sourceEntries, appBase, mount, draft, isPhone}) {
  const dataClient = createMapDataClient({baseURL: appBase});
  const [{manifest, collections, rules: rulesConfig}, catalog, visibilityConfig] = await Promise.all([
    dataClient.loadEditorBundle(),
    dataClient.loadCatalog(),
    dataClient.visibilityConfig()
  ]);
  const fixtureSources = new Map(sourceEntries);
  const canonicalSources = manifest.layers.map(metadata => [
    metadata.filename,
    fixtureSources.get(metadata.filename) ?? {metadata, collection: collections.get(metadata.filename)}
  ]);
  const style = localStyleOf(canonicalSources, appBase);
  const map = await createHarnessMap(mount === 'workspace' ? {version: 8, sources: {}, layers: [
    {id: 'harness-background', type: 'background', paint: {'background-color': '#f2efe9'}}
  ]} : style, mount);
  const state = createState({
    sourceEntries: canonicalSources,
    rulesConfig,
    catalog,
    visibilityConfig,
    appBase,
    mount,
    draft,
    isPhone,
    map
  });
  installWorkspace({
    cancelActiveGesture: () => false,
    isSwitchDialogOpen: () => false,
    closeSwitchDialog: () => {},
    leaveMode: () => false
  });
  if (mount === 'workspace') installWorkspaceHarness();
  else {
    installControls(state);
    installMapInteraction(state);
    setStatus(browseStatus);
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
      refreshPlaces(state);
      refreshOverlay(state);
    },
    undo: () => {
      state.commands.undo();
      refreshPlaces(state);
      refreshOverlay(state);
    },
    // A list entry captured before an edit lets a test prove that selection resolves the current working feature.
    rememberEntries: () => {
      state.remembered = state.activeEntries.slice();
    },
    selectRemembered: index => selectObject(state, state.remembered[index], true),
    discardAll: () => {
      state.session.discardAll();
      refreshPlaces(state);
      refreshOverlay(state);
    },
    exportDraft: () => state.session.exportDraft()
  };
}
