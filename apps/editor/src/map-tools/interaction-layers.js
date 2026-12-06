// Every layer the Editor adds draws an interaction, never map content (ADR 0051). Map core draws the map; core's
// entity-highlight-* layers are installed by installEntityHighlight and belong to it. A new layer needs its purpose
// added here and in interaction-layers.test.js, so map content cannot creep back into the Editor.
export const interactionLayerIds = [
  // The working objects of the active layer, and the selection outline around one object.
  'editor-source-fill',
  'editor-source-line',
  'editor-source-point',
  'editor-source-selection-fill',
  'editor-source-selection-line',
  'editor-source-selection-point',
  // Edit handles and the joints where lines meet.
  'editor-handles-point',
  'editor-joints-dot',
  'editor-joints-warning',
  'editor-marks-dot',
  'editor-marks-letter',
  // Road levels, and what has been done to an object.
  'editor-below-ground',
  'editor-level-labels',
  'editor-missing',
  'editor-applied-line',
  'editor-applied-point',
  'editor-deletion-line',
  'editor-deletion-cross',
  // Stored positions and the geometry of an edit in progress.
  'editor-path',
  'editor-target',
  'editor-following-line',
  'editor-following-point',
  'editor-overlap',
  'editor-sketch-fill',
  'editor-sketch-line',
  'editor-sketch-pin',
  'editor-ghost',
  'editor-drawing',
  'editor-rubber-band'
];

// Core's selection highlight draws the selected entity; the Editor installs it and adds no map-content layer.
export const coreHighlightLayerIdPrefix = 'entity-highlight-';

export const isInteractionLayer = layerId =>
  interactionLayerIds.includes(layerId) || layerId.startsWith(coreHighlightLayerIdPrefix);
