export function parseJsonProperty(property) {
  return typeof property === 'string' ? JSON.parse(property) : property;
}

export function entityIdsInFeature(properties) {
  const entityId = properties?.entityId;
  const entityIds = entityId ? [entityId] : [];
  try {
    const activeIds = parseJsonProperty(properties?.activeIds ?? '[]');
    if (Array.isArray(activeIds)) return [...entityIds, ...activeIds];
    return typeof activeIds === 'string' ? [...entityIds, activeIds] : entityIds;
  } catch {
    return entityIds;
  }
}
