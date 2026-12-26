// How an object is named outside this session. An entity that is stored in several pieces, such as a river cut where its
// facts change, needs its part too. A new object has only the local ID it was given here.
export const isLocalKey = key => key.startsWith('local:');

export const entityKey = ({entityId, entityPart}) => `${entityId}#${entityPart ?? ''}`;

export function referenceTo({key, feature}) {
  if (isLocalKey(key)) return {localId: key};
  const {entityId, entityPart} = feature.properties;
  return entityPart === undefined ? {entityId} : {entityId, entityPart};
}

// The same for people: what a change file and the sources call this object.
export function identityText({key, feature}) {
  const {entityId, entityPart} = feature.properties;
  if (isLocalKey(key)) return key;
  return entityPart === undefined ? entityId : `${entityId}, part ${entityPart}`;
}

// Whether this object is the one a reference names.
export const isReferencedObject = (entry, reference) =>
  JSON.stringify(referenceTo(entry)) === JSON.stringify(reference);

// The properties that say which object it is and where it came from. They are no facts that an edit could change.
export const identityFields = ['entityId', 'entityPart', 'entityVersion', 'sourceMemberships'];
