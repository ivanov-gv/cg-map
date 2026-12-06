// Wording for the status line. Kept free of DOM and session state so the same text is available before startup and in
// browser-free tests. A failed source load is reported separately in #error; it never changes what the status describes.
export const browseStatus = 'Browse · choose a layer to edit';

// What the map shows with nothing selected and fully rendered. A filter substitutes its own heading for the layer name,
// because its objects can come from several files.
export function layerStatusOf({layer, objectCount, isEditable = false, filterHeading = null}) {
  if (!layer) return browseStatus;
  if (filterHeading) return `${filterHeading} · ${objectCount} objects`;
  return `${layer.name} · ${objectCount} objects · ${isEditable ? 'editable' : 'read-only'}`;
}
