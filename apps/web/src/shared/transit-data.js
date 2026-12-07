// Indexes canonical stop features by identity without changing their published shape.
export function indexStopsByEntityId(stopsDocument) {
  return new Map(stopsDocument.features.map(feature => [feature.properties.entityId, feature]));
}
