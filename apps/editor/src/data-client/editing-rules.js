import {bundleVersion, hasEverySourceOnce, sourceFiles} from '../source-data/source-bundle.js';

// Collects the kinds the pinned rule makes editable, including record-based files.
function editableKindsFor(rule) {
  if (rule.editableKinds) return rule.editableKinds;
  const kindsWithGeometries = Object.keys(rule.geometriesForKinds ?? {});
  if (kindsWithGeometries.length > 0) return kindsWithGeometries;
  const limitedKinds = Object.keys(rule.limitedKinds ?? {});
  if (limitedKinds.length > 0) return limitedKinds;
  if (rule.properties?.kind?.enum) return rule.properties.kind.enum;
  return Object.entries(rule.records ?? {})
    .filter(([, record]) => record.operations.length > 0)
    .map(([recordKind]) => recordKind);
}

// The kinds a condition of a source schema names, or none when it asks about something else.
function kindsOfCondition(condition) {
  const {const: onlyKind, enum: kinds} = condition?.properties?.kind ?? {};
  return kinds ?? (onlyKind === undefined ? [] : [onlyKind]);
}

// The facts that the schema of a source file requires of every object, and of the objects of one kind.
function requiredFactsOf(schema) {
  const facts = schema.$defs?.feature?.properties?.properties ?? {};
  const byKind = (facts.allOf ?? []).flatMap(({if: condition, then: consequence}) =>
    (consequence?.required ?? []).flatMap(name => kindsOfCondition(condition).map(kind => ({name, kind})))
  );
  return {always: facts.required ?? [], byKind};
}

// The importer checks a finished file against its schema too, and the rules do not name every fact that it requires. A
// form that offered to clear one would let work through that the importer then refuses as a whole.
function withRequiredFacts(properties, schema) {
  const {always, byKind} = requiredFactsOf(schema);
  const completed = Object.entries(properties).map(([name, propertyRule]) => {
    if (propertyRule.required || always.includes(name)) return [name, {...propertyRule, required: true}];
    const kinds = byKind.filter(fact => fact.name === name).map(({kind}) => kind);
    if (kinds.length === 0) return [name, propertyRule];
    return [name, {...propertyRule, requiredForKinds: [...new Set([...(propertyRule.requiredForKinds ?? []), ...kinds])]}];
  });
  return Object.fromEntries(completed);
}

// Projects the pinned contract rules onto exactly the files in the canonical bundle. schemas holds the pinned schema of
// each file by its name.
export function canonicalEditingRules(manifest, contracts, schemas) {
  const bundleRules = contracts?.bundleRules?.[bundleVersion];
  if (manifest?.version !== bundleVersion || !Array.isArray(manifest.layers) || !bundleRules?.layers) {
    throw new Error('Unsupported canonical editing rules.');
  }
  if (!hasEverySourceOnce(manifest.layers.map(layer => layer?.filename))) {
    throw new Error(`The canonical bundle must contain exactly the ${sourceFiles.length} supported files.`);
  }

  const layers = Object.fromEntries(
    manifest.layers.map(({filename}) => {
      const rule = bundleRules.layers[filename];
      if (!rule) throw new Error(`Pinned editing rules do not cover ${filename}.`);
      if (!schemas?.[filename]) throw new Error(`Pinned contracts have no schema of ${filename}.`);
      const properties = withRequiredFacts(rule.properties, schemas[filename]);
      return [filename, {...rule, properties, editableKinds: editableKindsFor(rule)}];
    })
  );
  return {version: 3, bundleVersion: manifest.version, layers};
}
