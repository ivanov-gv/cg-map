import {
  createMap,
  hitTest,
  installPlaces,
  registerArchiveProtocol,
  satelliteBounds,
  setSatelliteVisible,
  whenMapReady
} from '@ivanov-gv/map-core';
import {createMapDataClient} from './data-client/map-data.js';
import {createCanonicalSelection} from './data-client/selection.js';
import {createActiveLayerCommands} from './editing/active-layer-commands.js';
import {DraftKeeper} from './editing/draft-keeper.js';
import {createElementWithText, elementById} from './shared/dom.js';
import {EditSession} from './editing/edit-session.js';
import {contextEntries, editorLayers, layerEntries, layerFiles} from './layers/shared/editor-layers.js';
import {fieldItemLabel, newDeletionMark, newNote} from './editing/field-items.js';
import {finishedFieldItem, resolvesFieldItem} from './editing/field-resolution.js';
import {fileOfType, objectTypeOf} from './layers/shared/object-types.js';
import {identityText, isReferencedObject} from './source-data/object-identity.js';
import {pointOf} from './geometry/interior-point.js';
import {isLineInBounds} from './geometry/line-in-bounds.js';
import {createHandleLayer} from './map-tools/handle-layer.js';
import {createJointLayer, jointMinZoom} from './layers/shared/joint-layer.js';
import {InspectorEditing} from './inspector/inspector-editing.js';
import {installInspectorViewport} from './inspector/inspector-viewport.js';
import {installKeyboardShortcuts, updateShortcutHints} from './map-tools/keyboard-shortcuts.js';
import {layerFilters, nearestGap} from './layers/addresses/layer-addresses.js';
import {
  behaviorOf,
  createBehaviorContext,
  drawChoicesOf,
  movableSymbol
} from './layers/shared/layer-behaviors.js';
import {featureForEntry, junctionFile, junctionRule} from './layers/roads/layer-junctions.js';
import {layerJoints, levelFacts, levelsOfRoadEnds} from './layers/shared/layer-joints.js';
import {roadsJointsToShow} from './layers/roads/roads-host.js';
import {layerForSketch, sketchChoices, sketchFile, sketchRule} from './layers/shared/layer-sketches.js';
import {objectLabel} from './layers/shared/object-names.js';
import {featureCapabilities, layerLockReason, validateLayerRules} from './layers/shared/layer-rules.js';
import {renderFeatureCounts, renderLayerChoices, renderSourceTable, showActiveLayer} from './layers/shared/layers-panel.js';
import {isMagnetOn} from './map-tools/magnet-switch.js';
import {createMapPicking} from './map-tools/map-picking.js';
import {createWorkingMap} from './map-tools/working-map.js';
import {hideModeBar, showModeBar} from './map-tools/mode-bar.js';
import {writeNote} from './inspector/note-dialog.js';
import {ObjectList} from './map-tools/object-list.js';
import {objectListContents, sortedByLabel} from './map-tools/object-list-view.js';
import {bringIntoSight} from './map-tools/object-in-sight.js';
import {startOfflineCopy} from './offline/offline-install.js';
import {ReviewPanel} from './editing/review-panel.js';
import {createSourceOverlay, guideMinZoom, overlayCollection, sourceEntriesForHits} from './source-data/source-overlay.js';
import {showLevelPicker} from './layers/roads/level-picker.js';
import {hideToast, showToast} from './map-tools/toast.js';
import {
  hideInspector,
  inspectorHasFocus,
  installWorkspace,
  setPanelOpener,
  showCurrentLayer,
  showInspector,
  showPanel
} from './app/workspace-panels.js';
import {registerLayers} from './app/register-layers.js';
import {layerStatusOf} from './app/status-messages.js';

registerLayers();

const applyOrCancelMessage = 'Apply or Cancel the current edit first.';
// The width at which the workspace becomes the phone one, as in style.css.
const phoneLayout = matchMedia('(max-width: 720px)');
let map;
let sources;
let overlay;
let workingMap;
let canonicalSelection;
let picking;
let jointLayer;
let shownLevel = null;
let activeLayer = null;
// What can be selected, and with it what the active layer only picks from.
let activeEntries = [];
let shownEntries = [];
let areGuidesVisible = true;
let isSatelliteVisible = false;
let isLayerLoading = false;
let isSourceLoading = false;
let rules;
let session;
let editing;
let review;
let commands;
let drafts;
let wasEditOpen = false;
let pendingLayer = null;
let objectList;
// What one tap may have meant, to choose from: {entries, coordinate}, or null.
let clickChoice = null;
let pendingPick = null;
let pendingSourceLoad = null;
let activeFilter = null;
let pendingSelection = null;
let resolvingItem = null;
const skippedGapKeys = new Set();

// Status messages declare whether they need to be visible over the map.
function setStatus(message, needsAttention = false) {
  const status = elementById('status');
  status.textContent = message;
  status.classList.toggle('attention', needsAttention);
}

// Errors stay on screen even when part of the map rendered successfully.
function showError(error) {
  drafts?.forgetShownProblem();
  elementById('error').textContent = error.message;
  elementById('error').hidden = false;
  setStatus('Editor needs attention', true);
}

function clearError() {
  elementById('error').hidden = true;
  setStatus(layerStatus());
}

// The status for what the map shows, with nothing selected and fully rendered.
function layerStatus() {
  const objectCount = activeEntries.length;
  const files = activeLayer ? layerFiles(activeLayer) : [];
  const isEditable = files.some(filename => !layerLockReason(rules.layers[filename]));
  return layerStatusOf({
    layer: activeLayer,
    objectCount,
    isEditable,
    filterHeading: activeFilter?.heading ?? null
  });
}

// The working objects of a source file. A sketch belongs to no source file, so it has no neighbours to read.
const entriesOf = filename => (session.hasFile(filename) ? session.workingEntries(filename) : []);

// What a layer's behavior may read, never a way around the commands.
function behaviorContext() {
  return createBehaviorContext({
    session,
    rules,
    map,
    layer: activeLayer,
    isPhone: () => phoneLayout.matches,
    isMagnetOn,
    entriesOf,
    // The one level of the road graph that is shown, or null for all.
    shownLevel: () => shownLevel,
    select: entry => selectObject(entry, true),
    startNew: startNewFeature,
    pick: pickObject,
    pickPoint,
    saveSketch,
    showPath: (coordinates, colour) => overlay.setPath(coordinates, colour),
    showNextGap
  });
}

function appendProperty(name, value) {
  const valueText = typeof value === 'object' ? JSON.stringify(value) : String(value);
  elementById('properties').append(createElementWithText('dt', name), createElementWithText('dd', valueText));
}

function showLockReason(reason) {
  elementById('lock-reason').textContent = reason ?? '';
  elementById('lock-reason').hidden = !reason;
}

function setHeading(kind, title) {
  elementById('selection-kind').textContent = kind;
  elementById('selection-title').textContent = title;
  elementById('open-inspector').textContent = `Selection: ${title}`;
}

// What stands for several objects, such as a junction, has no source of its own.
function showIdentity(entry) {
  const hash = sources.get(entry.filename)?.metadata.sha256;
  elementById('selection-source').textContent = hash ? `${entry.filename} · ${identityText(entry)}` : '';
  elementById('identity').textContent = hash ? `Pinned source SHA-256: ${hash}` : '';
}

// The inspector covers a part of the map, and what it is about must not be there. Of an object that is too large to be
// seen whole, the place that someone tapped matters most, and otherwise its symbol.
function keepSelectionInSight(tappedCoordinate = null) {
  const {geometry, symbol} = overlay.selected();
  if (geometry) bringIntoSight(map, geometry, tappedCoordinate ?? symbol);
}

// Objects are selected from full source geometry, never clipped tile coordinates.
function showFeature(entry) {
  const {filename, feature} = entry;
  editing.close();
  showInspector();
  const behavior = behaviorOf(filename, feature, activeLayer.id);
  const title = behavior.title(feature, behaviorContext());
  setHeading(behavior.kind(feature), title);
  showIdentity(entry);
  elementById('properties').replaceChildren();
  for (const [name, value] of Object.entries(feature.properties)) appendProperty(name, value);
  elementById('selection-details').open = false;
  setStatus(`${activeLayer.name} · ${title} selected`);
  overlay.setSelection(feature.geometry ? feature : null, movableSymbol(entry, activeLayer.id));
  const {canModify, lockReason} = featureCapabilities(feature, rules.layers[filename]);
  showLockReason(lockReason);
  if (canModify) editing.openExisting(entry);
}

// Returns the inspector to its empty state for the active layer.
function clearSelection() {
  cancelPick();
  editing.close();
  hideInspector();
  elementById('selection-details').open = false;
  showLockReason(null);
  setHeading('', 'Select an object');
  elementById('selection-source').textContent = '';
  elementById('properties').replaceChildren();
  elementById('identity').textContent = '';
  setStatus(layerStatus());
}

// A filter shows other objects over the map as it is, in place of those of its layer.
function readEntries() {
  if (activeFilter) return {active: activeFilter.entries(behaviorContext()), context: []};
  if (!activeLayer) return {active: [], context: []};
  return {
    active: layerEntries(activeLayer, entriesOf, phoneLayout.matches),
    context: contextEntries(activeLayer, entriesOf)
  };
}

const changedFeatures = () =>
  session.changedFiles().flatMap(filename => session.changes(filename).map(({after}) => after).filter(Boolean));

// Sketches with their outline, notes with a pin where they were left.
function sketchFeatures() {
  return session.fieldItems().flatMap(({type, geometry}) => {
    if (type === 'deletion' || !geometry) return [];
    const pin = {type: 'Feature', properties: {type}, geometry: {type: 'Point', coordinates: centreOf(geometry)}};
    return type === 'sketch' ? [{type: 'Feature', properties: {type}, geometry}, pin] : [pin];
  });
}

// Objects marked in the field, drawn as "to delete" until the desk confirms them.
function markedFeatures() {
  return session
    .fieldItems()
    .filter(({type, geometry}) => type === 'deletion' && geometry)
    .map(({geometry}) => ({type: 'Feature', properties: {}, geometry}));
}

function refreshOverlay() {
  clickChoice = null;
  const {active, context} = readEntries();
  activeEntries = active;
  shownEntries = [...active, ...context];
  const changed = new Set(changedFeatures());
  const contextFeatures = new Set(context.map(({feature}) => feature));
  const stateOf = ({feature}) => {
    if (activeFilter) return activeFilter.state;
    if (changed.has(feature)) return 'applied';
    return contextFeatures.has(feature) ? 'context' : 'editable';
  };
  const levelOfNode = levelsOfRoadEnds(behaviorContext());
  const factsOf = entry => levelFacts(entry, levelOfNode);
  const symbolOf = entry => movableSymbol(entry, activeLayer?.id);
  overlay.setData(overlayCollection(shownEntries, stateOf, factsOf, symbolOf));
  overlay.setInteriorsPickable(areGuidesVisible || Boolean(activeFilter));
  const shownFeatures = new Set(activeFilter ? [] : shownEntries.map(({feature}) => feature));
  overlay.setApplied([...changed].filter(feature => feature.geometry && !shownFeatures.has(feature)));
  overlay.setDeletions(markedFeatures());
  overlay.setSketches(sketchFeatures());
  overlay.setGuideMinZoom(activeLayer?.guideMinZoom ?? guideMinZoom, activeLayer?.pointGuideMinZoom);
  renderLevels();
  renderJoints();
}

// Where lines of the layer join, end or only touch, in the view. On one level, only its own. They are guides too.
function renderJoints() {
  if (activeFilter || !areGuidesVisible) {
    jointLayer.show([]);
    return;
  }
  jointLayer.show(
    roadsJointsToShow({
      layer: activeLayer,
      bounds: viewBounds(),
      context: behaviorContext(),
      shownLevel,
      zoom: map.getZoom()
    })
  );
}

// The levels in the view, and always the shown one, so that it can be left.
function renderLevelPicker() {
  const levelsOfLayer = layerJoints[activeLayer?.id]?.levels;
  const isShown = levelsOfLayer && !activeFilter && map.getZoom() >= jointMinZoom;
  const viewLevels = isShown ? levelsOfLayer(viewBounds(), behaviorContext()) : [];
  const shownLevels = shownLevel === null ? [] : [shownLevel];
  showLevelPicker([...new Set([...viewLevels, ...shownLevels])], shownLevel, showLevel);
}

function renderLevels() {
  overlay.setShownLevel(shownLevel);
  renderLevelPicker();
}

function renderView() {
  renderLevelPicker();
  renderJoints();
}

const viewBounds = () => {
  const bounds = map.getBounds();
  return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
};

function showLevel(level) {
  shownLevel = level;
  renderLevels();
  renderJoints();
}

// Toggling presentation preserves the open edit; clicks wait until the new visibility has rendered.
function toggleGuides() {
  areGuidesVisible = !areGuidesVisible;
  clickChoice = null;
  overlay.setGuidesVisible(areGuidesVisible);
  overlay.setInteriorsPickable(areGuidesVisible || Boolean(activeFilter));
  renderJoints();
  elementById('edit-guides').setAttribute('aria-pressed', String(areGuidesVisible));
  if (!isSourceLoading) setStatus(layerStatus());
  deferInteractionUntilRender();
}

// A source worker signals content before the next paint. The visible status follows that signal, while clicks, the
// object list and selection keep waiting for the rendered layer, which a slow device may paint much later.
function showLoadingStatus() {
  isLayerLoading = activeLayer !== null;
  isSourceLoading = isLayerLoading;
  if (isLayerLoading) {
    setStatus(`Loading ${activeLayer.name}…`, true);
    watchSourceLoad('editor-source');
  } else {
    stopWatchingSourceLoad();
    setStatus(layerStatus());
  }
  renderObjectList();
}

// A presentation change has no new source content, so only its rendered state gates further interaction.
function deferInteractionUntilRender() {
  if (!activeLayer) return;
  isLayerLoading = true;
  renderObjectList();
}

function watchSourceLoad(sourceId) {
  stopWatchingSourceLoad();
  const source = map.getSource(sourceId);
  if (!source || map.isSourceLoaded(sourceId)) return finishSourceLoading();
  const handler = event => {
    if (event.sourceDataType !== 'content') return;
    finishSourceLoading();
  };
  pendingSourceLoad = {source, handler};
  source.on('data', handler);
}

function stopWatchingSourceLoad() {
  if (!pendingSourceLoad) return;
  pendingSourceLoad.source.off('data', pendingSourceLoad.handler);
  pendingSourceLoad = null;
}

function finishSourceLoading() {
  if (!isSourceLoading) return;
  stopWatchingSourceLoad();
  isSourceLoading = false;
  setStatus(layerStatus());
}

function finishLayerLoading() {
  isLayerLoading = false;
  if (pendingSelection) {
    const entry = pendingSelection;
    pendingSelection = null;
    selectObject(entry, true);
  }
  renderObjectList();
}

function renderChangeCount() {
  const count = session.changeCount() + session.fieldItems().length;
  elementById('change-count').textContent = String(count);
  elementById('change-count').hidden = count === 0;
}

// Browse has no objects to edit, so only the marks of applied changes are left to switch off there.
function renderGuidesSwitch() {
  const hasGuides = activeLayer !== null || session.changeCount() > 0;
  elementById('edit-guides').hidden = !hasGuides;
  elementById('edit-guides-hint').hidden = !hasGuides;
}

// History or a new feature would replace an open edit, so they wait, as export, import and discarding do.
function renderCommandAvailability() {
  const isIdleInLayer = activeLayer && !editing.hasUnappliedEdit;
  elementById('undo').disabled = !isIdleInLayer || !session.canUndo(activeLayer.id);
  elementById('redo').disabled = !isIdleInLayer || !session.canRedo(activeLayer.id);
  for (const button of elementById('draw-choices').children) button.disabled = !isIdleInLayer;
  // A sketch belongs to no layer, so it can be made at any time.
  for (const button of elementById('sketch-choices').children) button.disabled = editing.hasUnappliedEdit;
  // Updating reloads the page, which would lose an edit not applied yet, or applied edits that could not be saved.
  elementById('update-app').disabled = editing.hasUnappliedEdit || drafts.hasOnlyInMemoryChanges();
  elementById('update-hint').hidden = !session.hasChanges();
  renderGuidesSwitch();
  renderChangeCount();
  review.render();
}

function drawButton(choice) {
  const button = createElementWithText('button', choice.label);
  button.type = 'button';
  button.onclick = () => startNewFeature(choice);
  return button;
}

function renderTools() {
  const choices = drawChoicesOf(activeLayer).filter(({isDesktopOnly}) => !isDesktopOnly || !phoneLayout.matches);
  const buttons = choices.map(drawButton);
  const filterButtons = (layerFilters[activeLayer?.id] ?? []).map(filter => {
    const button = createElementWithText('button', filter.label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(activeFilter?.id === filter.id));
    button.onclick = () => toggleFilter(filter);
    return button;
  });
  elementById('draw-choices').replaceChildren(...buttons, ...filterButtons);
  const sketchButtons = sketchChoices.map(drawButton);
  elementById('sketch-choices').replaceChildren(...sketchButtons);
  showResolving();
}

// Shows other objects of the layer's work, such as the buildings without a number, or its own again.
function toggleFilter(filter) {
  clearSelection();
  skippedGapKeys.clear();
  activeFilter = activeFilter?.id === filter.id ? null : filter;
  refreshOverlay();
  showLoadingStatus();
  renderTools();
  renderCommandAvailability();
  if (activeFilter) showPanel(null);
}

// Selects once the layer has drawn, bringing the object into view.
function selectWhenReady(entry) {
  const {geometry} = entry.feature;
  if (geometry && !map.getBounds().contains(centreOf(geometry))) map.jumpTo({center: centreOf(geometry)});
  if (isLayerLoading || map.isMoving()) pendingSelection = entry;
  else selectObject(entry, true);
}

// The nearest building without a number, after one was saved or skipped.
function showNextGap(feature, skippedKey = null) {
  if (!activeFilter) return;
  if (skippedKey) skippedGapKeys.add(skippedKey);
  const next = nearestGap(activeEntries, pointOf(feature.geometry), skippedGapKeys);
  if (next) selectWhenReady(next);
  else showToast('No more buildings without a number');
}

// Everything that depends on the session, after any recorded change.
function showSessionChange() {
  drafts.persist();
  workingMap.show(session);
  refreshOverlay();
  clearSelection();
  showLoadingStatus();
  renderCommandAvailability();
  renderFeatureCounts(filename => session.workingEntries(filename).length);
}

// After Apply the map shows the result at once, and one tap takes it back.
function showApplied(message, entry = null) {
  const resolvedItem = finishedFieldItem({item: resolvingItem, entry, activeLayerId: activeLayer?.id, message});
  if (resolvedItem) {
    session.removeFieldItem(resolvedItem.id);
    stopResolving();
  }
  showSessionChange();
  const restoreItem = () => {
    if (resolvedItem) session.saveFieldItem(resolvedItem);
  };
  if (message) {
    const undo = () => travelHistory(commands.undo, restoreItem);
    showToast(resolvedItem ? `${message} · resolved` : message, {action: undo});
  } else if (resolvedItem) {
    showToast('Note resolved', {action: () => whenNoEditIsOpen(restoreItem)});
  }
}

// Redrawing closes the inspector, so a typed edit waits for its own decision first.
function whenNoEditIsOpen(change) {
  if (editing.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage, true);
    return;
  }
  change();
  showSessionChange();
}

function travelHistory(travel, afterTravel = () => {}) {
  if (!activeLayer) return;
  if (editing.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage, true);
    return;
  }
  if (travel() === null) return;
  afterTravel();
  showSessionChange();
}

// Field items have no history of their own, so each change of them carries its way back.
function changeFieldItems(change, message, undoChange) {
  change();
  showSessionChange();
  showToast(message, {action: () => whenNoEditIsOpen(undoChange)});
}

function markForDeletion(entry, name) {
  const item = newDeletionMark(entry, name, activeLayer.id);
  changeFieldItems(
    () => session.saveFieldItem(item),
    'Marked for deletion',
    () => session.removeFieldItem(item.id)
  );
}

function saveSketch(sketch) {
  // Something of another kind is finished where it was drawn, if anything can be drawn there.
  const canDrawHere = drawChoicesOf(activeLayer).length > 0;
  const layerId = layerForSketch(sketch.what, canDrawHere ? activeLayer.id : 'places');
  const item = {...sketch, layer: layerId};
  changeFieldItems(
    () => session.saveFieldItem(item),
    'Sketch saved',
    () => session.removeFieldItem(item.id)
  );
}

function leaveNote(entry, name) {
  writeNote(name, note => {
    const item = newNote(entry, name, activeLayer.id, note);
    // The object stays open, with whatever is typed in its form.
    const changeNote = change => {
      change();
      drafts.persist();
      overlay.setSketches(sketchFeatures());
      renderCommandAvailability();
    };
    changeNote(() => session.saveFieldItem(item));
    showToast('Note saved', {action: () => changeNote(() => session.removeFieldItem(item.id))});
  });
}

function dismissFieldItem(item) {
  if (resolvingItem?.id === item.id) stopResolving();
  changeFieldItems(
    () => session.removeFieldItem(item.id),
    'Dismissed',
    () => session.saveFieldItem(item)
  );
}

function centreOf(geometry) {
  const flat = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates.flat(Infinity);
  if (geometry.type === 'Point') return flat[0];
  const longitudes = flat.filter((_value, index) => index % 2 === 0);
  const latitudes = flat.filter((_value, index) => index % 2 === 1);
  const middle = values => (Math.min(...values) + Math.max(...values)) / 2;
  return [middle(longitudes), middle(latitudes)];
}

// What is being finished stays in sight until it is resolved or put back.
function showResolving() {
  elementById('resolve-bar').hidden = !resolvingItem;
  if (!resolvingItem) return;
  const {title, detail} = fieldItemLabel(resolvingItem);
  elementById('resolve-title').textContent = `From the field: ${title}`;
  elementById('resolve-detail').textContent = detail;
  const choices = resolvingItem.type === 'sketch' ? drawChoicesOf(activeLayer) : [];
  const buttons = choices.map(drawButton);
  elementById('resolve-choices').replaceChildren(...buttons);
}

function stopResolving() {
  resolvingItem = null;
  showResolving();
}

// The desk goes to the object on its own layer, over satellite imagery, where it decides.
function openFieldItem(item) {
  const layer = editorLayers.find(({id}) => id === item.layer);
  if (!layer) {
    showToast('This Editor has no such layer.');
    return;
  }
  if (layer.id !== activeLayer?.id && !setLayer(layer)) return;
  // A filter hides the objects of the layer, and the item names one of them.
  if (activeFilter) toggleFilter(activeFilter);
  resolvingItem = item;
  showResolving();
  showPanel(null);
  showSatellite(true);
  if (item.geometry) map.jumpTo({center: centreOf(item.geometry), zoom: Math.max(map.getZoom(), guideMinZoom + 1)});
  const entry = item.target && activeEntries.find(candidate =>
    candidate.filename === item.target.filename && isReferencedObject(candidate, item.target.reference)
  );
  if (entry) selectWhenReady(entry);
  else if (item.target) showToast(`${item.target.name} is no longer on this layer.`);
}

// New objects get a local identity and no upstream claims, which is what the importer requires of them.
function startNewFeature({label, filename, shape, properties, geometry, recordKind}) {
  clearSelection();
  showPanel(null);
  const localId = `local:${crypto.randomUUID()}`;
  setHeading('New', label);
  elementById('selection-source').textContent = filename === sketchFile ? '' : `${filename} · new feature`;
  if (geometry || shape === 'None') showInspector();
  editing.openNew(filename, localId, shape, {recordKind, geometry, properties: {entityId: localId, ...properties}});
  if (geometry) keepSelectionInSight();
}

// Exactly one layer is active, or none. The map keeps its position and zoom.
function setLayer(layer) {
  if (editing.hasUnappliedEdit) {
    pendingLayer = {layer};
    elementById('layer-switch-dialog').showModal();
    return false;
  }
  cancelPick();
  editing.close();
  hideToast();
  activeFilter = null;
  pendingSelection = null;
  stopResolving();
  activeLayer = activeLayer?.id === layer?.id ? null : layer;
  shownLevel = null;
  showCurrentLayer(activeLayer?.name ?? null);
  refreshOverlay();
  clearSelection();
  showLoadingStatus();
  renderTools();
  renderCommandAvailability();
  showActiveLayer(activeLayer);
  return true;
}

// Choosing a layer closes its picker only after the switch succeeds.
function chooseLayer(layer) {
  if (setLayer(layer)) afterLayerSwitch();
}

function afterLayerSwitch() {
  showPanel(null);
  elementById('current-layer').focus();
  const hasOnlyRecords = activeEntries.length > 0 && activeEntries.every(({feature}) => !feature.geometry);
  if (!hasOnlyRecords) return;
  // Lines have no place of their own on the map, so they are picked from their list.
  showPanel('objects-panel', elementById('open-objects'));
  renderObjectList();
}

// What can be tapped now. A filter shows its own shapes, whether the guides of the layer are visible or not.
function pickableView() {
  const hasGuides = areGuidesVisible || Boolean(activeFilter);
  return {
    layer: activeLayer,
    files: layerFiles(activeLayer),
    guideLayerIds: hasGuides ? overlay.layerIds : [],
    interiorLayerId: hasGuides ? overlay.interiorLayerId : null,
    entries: activeEntries,
    shownEntries,
    shownLevel,
    levelOfNode: levelsOfRoadEnds(behaviorContext()),
    hasGuidesOnly: Boolean(activeFilter)
  };
}

// An object without a shape is where it runs, as a line of buses does. One that runs nowhere yet is listed everywhere,
// because it can be picked in no other way.
function isShapelessInView({filename, feature}) {
  if (feature.geometry) return false;
  const lines = behaviorOf(filename, feature, activeLayer.id).course(feature, behaviorContext());
  return lines.length === 0 || lines.some(line => isLineInBounds(line, viewBounds()));
}

const labelInList = entry => objectLabel(entry, behaviorContext());

// Rendered hits limit the directory to visible objects in the current map view.
function renderObjectList() {
  if (!objectList || elementById('objects-panel').hidden) return;
  const {heading, entries, message} = objectListContents({
    activeLayer,
    isLoading: isLayerLoading,
    isMoving: map.isMoving(),
    candidates: clickChoice?.entries ?? null,
    visibleEntries: () => picking.entriesInView(pickableView()),
    shapelessEntries: () => sortedByLabel(activeEntries.filter(isShapelessInView), labelInList)
  });
  objectList.render(entries, heading, message);
}

// Returns whether selection succeeded, preserving unrelated panels and any unfinished edit. The map stays where it is.
function openObject(entry, shouldFocus) {
  if (!activeLayer || isLayerLoading) return false;
  if (editing.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage, true);
    return false;
  }
  const feature = featureForEntry(entry, session);
  if (!feature) return false;
  showFeature({...entry, feature});
  if (shouldFocus) elementById('close-inspector').focus();
  return true;
}

function selectObject(entry, shouldFocus = false, tappedCoordinate = null) {
  const isOpened = openObject(entry, shouldFocus);
  if (isOpened) keepSelectionInSight(tappedCoordinate);
  return isOpened;
}

// Asks for one object of a type on the map, of any layer. Gives its entry, or null when someone cancels or leaves the
// layer. Without a type it gives the place that was tapped.
function pickObject(type, prompt, cancelLabel = 'Cancel') {
  hideInspector();
  return new Promise(resolve => {
    pendingPick = {type, resolve};
    const cancel = {id: 'mode-cancel', label: cancelLabel, run: () => finishPick(null)};
    showModeBar({title: prompt, hint: 'Tap it on the map', buttons: [cancel]});
  });
}

// The object with a guide there, or the one that the map draws there.
function entryUnderPick(event) {
  const {type} = pendingPick;
  if (type === null) {
    return {feature: {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: event.lngLat.toArray()}}};
  }
  const guided = sourceEntriesForHits(hitTest(map, event.point, pickableView().guideLayerIds), shownEntries);
  const shown = guided.find(({filename, feature}) => objectTypeOf(filename, feature) === type);
  if (shown) return shown;
  const entries = behaviorContext().entriesOfType(type);
  return canonicalSelection.entriesAt([fileOfType(type)], event.point, entries)[0] ?? null;
}

// Asks for a place on the map. Gives its coordinate, or null when someone cancels.
async function pickPoint(prompt) {
  const picked = await pickObject(null, prompt);
  return picked?.feature.geometry.coordinates ?? null;
}

// Whoever asked gets no object, so the question does not outlive the edit that asked it. Returns whether one was open.
function cancelPick() {
  if (!pendingPick) return false;
  finishPick(null);
  return true;
}

function finishPick(entry) {
  const {resolve} = pendingPick;
  pendingPick = null;
  hideModeBar();
  // Whatever the edit does with the answer, its refusals and its buttons are in the inspector.
  showInspector();
  resolve(entry);
}

// Clicks wait for the layer to finish loading.
function selectFeatureAtClick(event) {
  if (editing.hasGeometryTool && !isLayerLoading && !pendingPick) {
    editing.tap(event);
    return;
  }
  if (!activeLayer || isLayerLoading) return;
  if (pendingPick) {
    const picked = entryUnderPick(event);
    if (picked) finishPick(picked);
    return;
  }
  // A stray tap must not silently throw away typed details.
  if (editing.hasUnappliedEdit) {
    setStatus(applyOrCancelMessage, true);
    return;
  }
  const joint = jointLayer.jointAt(event.point);
  const jointEntry = joint && layerJoints[activeLayer.id]?.entry?.(joint, behaviorContext());
  if (jointEntry) {
    selectObject(jointEntry);
    return;
  }
  const hadClickChoice = clickChoice !== null;
  clickChoice = null;
  const coordinate = event.lngLat.toArray();
  const entries = picking.entriesAt(event.point, pickableView());
  if (hadClickChoice && !elementById('objects-panel').hidden) showPanel(null);
  if (entries.length === 0) {
    clearSelection();
    return;
  }
  if (entries.length === 1) {
    selectObject(entries[0], false, coordinate);
    return;
  }
  clickChoice = {entries, coordinate};
  showPanel('objects-panel');
  setPanelOpener(elementById('open-objects'));
  renderObjectList();
  objectList.focusFirst();
}

// Only on the change itself: this runs on every pointer move of a drag, and rendering the review panel each time would
// be slow and collapse the sections someone is reading.
function renderCommandsWhenEditOpensOrCloses() {
  if (!review || editing.hasUnappliedEdit === wasEditOpen) return;
  wasEditOpen = editing.hasUnappliedEdit;
  renderCommandAvailability();
}

function createInspectorEditing() {
  return new InspectorEditing({
    commands,
    session,
    rules,
    overlay,
    map,
    handles: createHandleLayer(map),
    isPhone: () => phoneLayout.matches,
    behaviorContext,
    showMarks: marks => jointLayer.showMarks(marks),
    onRecorded: showApplied,
    onClosed: clearSelection,
    onMarkedForDeletion: markForDeletion,
    onNoteWanted: leaveNote,
    isResolving: entry => resolvesFieldItem({item: resolvingItem, entry, activeLayerId: activeLayer?.id}),
    showInspector() {
      showInspector();
      keepSelectionInSight();
    },
    hideInspector,
    releaseInspectorFocus: () => {
      const hadFocus = inspectorHasFocus();
      if (hadFocus) elementById('current-layer').focus({preventScroll: true});
      return hadFocus;
    },
    focusStatus: () => elementById('status').focus(),
    onEditStateChanged: renderCommandsWhenEditOpensOrCloses
  });
}

function startEditing(dataClient) {
  session = new EditSession(sources);
  picking = createMapPicking({map, canonicalSelection});
  commands = createActiveLayerCommands(session, () => activeLayer);
  editing = createInspectorEditing();
  review = new ReviewPanel({
    session,
    sources,
    rules,
    dataClient,
    hasOpenEdit: () => editing.hasUnappliedEdit,
    onChanged: showSessionChange,
    onFieldItemChosen: openFieldItem,
    onFieldItemDismissed: dismissFieldItem
  });
  drafts = new DraftKeeper({
    session,
    sources,
    showError,
    clearError,
    onRestored: () => review.showMessage('Restored your saved draft.'),
    onSettled: renderCommandAvailability
  });
  editing.registerActions();
  review.registerActions();
  elementById('undo').onclick = () => travelHistory(commands.undo);
  elementById('redo').onclick = () => travelHistory(commands.redo);
  installKeyboardShortcuts();
  updateShortcutHints();
  drafts.restore();
  workingMap.show(session);
  review.render();
}

function showSatellite(isVisible) {
  isSatelliteVisible = isVisible;
  setSatelliteVisible(map, isVisible);
  elementById('satellite').setAttribute('aria-pressed', String(isVisible));
}

function toggleSatellite() {
  showSatellite(!isSatelliteVisible);
  if (isSatelliteVisible) map.fitBounds(satelliteBounds, {duration: 0, padding: 20});
}

function closeLayerSwitchDialog() {
  elementById('layer-switch-dialog').close();
  pendingLayer = null;
}

function completeLayerSwitch() {
  const {layer} = pendingLayer;
  closeLayerSwitchDialog();
  setLayer(layer);
  afterLayerSwitch();
}

function installLayerSwitchDialog() {
  elementById('layer-switch-apply').onclick = () => {
    if (editing.applyEdit().success) {
      completeLayerSwitch();
      return;
    }
    // Validation failed: close the dialog and show the inspector with the problem visible.
    closeLayerSwitchDialog();
    showInspector();
    elementById('edit-problem').focus();
  };
  elementById('layer-switch-discard').onclick = () => {
    editing.discardEdit();
    completeLayerSwitch();
  };
  elementById('layer-switch-keep').onclick = closeLayerSwitchDialog;
  // Escape means "Keep editing".
  elementById('layer-switch-dialog').addEventListener('cancel', event => {
    event.preventDefault();
    closeLayerSwitchDialog();
  });
}

function installWorkspaceControls() {
  installWorkspace({
    cancelActiveGesture: () => Boolean(editing?.cancelActiveGesture()),
    isSwitchDialogOpen: () => elementById('layer-switch-dialog').open,
    closeSwitchDialog: closeLayerSwitchDialog,
    onInspectorOpened: () => keepSelectionInSight(),
    leaveMode: () => cancelPick() || Boolean(editing?.leaveModeOnEscape())
  });
  installLayerSwitchDialog();
  installInspectorViewport();
}

// Software WebGL spends seconds compiling and rasterising shaders, which delays every map move. Draw at quarter scale
// there so an edit still appears at once; a hardware renderer keeps its normal resolution.
function softwareRendererPixelRatio() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2');
  const info = context?.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return /swiftshader|llvmpipe|software/i.test(renderer) ? 0.25 : null;
}

async function createEditorMap(archiveURL) {
  registerArchiveProtocol(maplibregl, pmtiles);
  const basemapURL = 'pmtiles://' + archiveURL;
  const pixelRatio = softwareRendererPixelRatio();
  map = createMap({engine: maplibregl, container: 'map', basemapURL, assetBaseURL: location.href});
  if (pixelRatio) map.setPixelRatio(pixelRatio);
  // Exposed for browser tests and manual inspection, like the public app's kompasDebug.
  window.editorDebug = {
    get map() {
      return map;
    }
  };
  let isReady = false;
  map.on('error', event => {
    showError(event.error ?? new Error('Map asset failed.'));
    // MapLibre 6 can count a failed source as loaded without repainting, and only a repaint announces the loaded map.
    if (!isReady && map.loaded()) map.triggerRepaint();
  });
  await whenMapReady(map);
  isReady = true;
  // MapLibre opens compact attribution at startup; keep its details and class in sync when collapsing it.
  const attribution = document.querySelector('.maplibregl-ctrl-attrib');
  if (attribution instanceof HTMLDetailsElement) {
    attribution.open = false;
    attribution.classList.remove('maplibregl-compact-show');
  }
}

function installMapLayers(catalog, visibilityConfig) {
  const {directory: releasedPlaces} = installPlaces(map, catalog, visibilityConfig);
  workingMap = createWorkingMap({map, releasedPlaces, visibilityConfig});
  canonicalSelection = createCanonicalSelection({map});
  overlay = createSourceOverlay(map);
  jointLayer = createJointLayer(map);
}

function installMapInteraction() {
  const selectFromList = choice => {
    const tappedCoordinate = clickChoice?.coordinate;
    if (!openObject(choice, true)) return;
    if (!elementById('objects-panel').hidden) showPanel(null);
    // The list no longer covers the map now.
    keepSelectionInSight(tappedCoordinate);
  };
  objectList = new ObjectList(selectFromList, labelInList);
  map.on('movestart', () => {
    clickChoice = null;
    renderObjectList();
  });
  map.on('click', selectFeatureAtClick);
  map.on('dblclick', event => {
    if (editing.finishWithDoubleClick()) event.preventDefault();
  });
  map.on('moveend', renderView);
  map.on('idle', finishLayerLoading);
}

function enableControls() {
  elementById('browse').disabled = false;
  elementById('browse').onclick = () => {
    if (activeLayer) chooseLayer(activeLayer);
    else showPanel(null);
  };
  elementById('satellite').disabled = false;
  elementById('satellite').onclick = toggleSatellite;
  elementById('edit-guides').onclick = toggleGuides;
  elementById('resolve-close').onclick = stopResolving;
  elementById('open-objects').disabled = false;
  elementById('open-objects').onclick = event => {
    clickChoice = null;
    showPanel('objects-panel', event.currentTarget);
    renderObjectList();
    objectList.focusFirst();
  };
}

// Sources come from the pinned canonical editor bundle; editing rules are the data-client view for that bundle.
async function start() {
  installWorkspaceControls();
  const canReloadNow = () => !editing?.hasUnappliedEdit && !drafts?.hasOnlyInMemoryChanges();
  startOfflineCopy(canReloadNow, () => Boolean(map?.loaded()));
  const dataClient = createMapDataClient();
  const [editorBundle, catalog, mapAssets, visibilityConfig] = await Promise.all([
    dataClient.loadEditorBundle(),
    dataClient.loadCatalog(),
    dataClient.mapAssets(),
    dataClient.visibilityConfig()
  ]);
  const sourceEntries = editorBundle.manifest.layers.map(metadata => {
    const collection = editorBundle.collections.get(metadata.filename);
    return [metadata.filename, {metadata, collection}];
  });
  sources = new Map(sourceEntries);
  rules = validateLayerRules(editorBundle.rules, [...sources.keys()]);
  rules = {...rules, layers: {...rules.layers, [sketchFile]: sketchRule}};
  rules = {...rules, layers: {...rules.layers, [junctionFile]: junctionRule}};
  await createEditorMap(mapAssets.archiveURL);
  installMapLayers(catalog, visibilityConfig);
  startEditing(dataClient);
  installMapInteraction();
  renderLayerChoices(editorLayers, chooseLayer);
  renderSourceTable(sources);
  renderFeatureCounts(filename => session.workingEntries(filename).length);
  enableControls();
  setLayer(null);
}

start().catch(showError);
