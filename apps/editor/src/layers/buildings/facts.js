// An object with other values for some of its facts. undefined takes a fact away.
export function withFacts(feature, facts) {
  const properties = {...feature.properties};
  for (const [name, value] of Object.entries(facts)) {
    if (value === undefined) delete properties[name];
    else properties[name] = value;
  }
  return {...feature, properties};
}

// What has a house number cannot also say that it has none.
export const withoutContradiction = feature =>
  feature.properties.nohousenumber === 'yes' ? withFacts(feature, {'addr:housenumber': undefined}) : feature;
