import {bundleFilesByVersion} from '../source-data/source-bundle.js';

export const canonicalEditableFilenames = bundleFilesByVersion[6];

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

// Projects the pinned contract rules onto exactly the files in the canonical bundle.
export function canonicalEditingRules(manifest, contracts) {
  const bundleRules = contracts?.bundleRules?.[manifest?.version];
  if (manifest?.version !== 6 || !Array.isArray(manifest.layers) || !bundleRules?.layers) {
    throw new Error('Unsupported canonical editing rules.');
  }

  const filenames = manifest.layers.map(layer => layer?.filename);
  const expectedFilenames = [...canonicalEditableFilenames].sort();
  const actualFilenames = [...filenames].sort();
  if (JSON.stringify(actualFilenames) !== JSON.stringify(expectedFilenames)) {
    throw new Error('The canonical bundle must contain exactly the 13 supported files.');
  }
  if (!contracts.localPlaceSource) throw new Error('Pinned editing rules need a local place source.');

  const layers = Object.fromEntries(
    manifest.layers.map(({filename}) => {
      const rule = bundleRules.layers[filename];
      if (!rule) throw new Error(`Pinned editing rules do not cover ${filename}.`);
      return [filename, {...rule, stableIdField: 'entityId', editableKinds: editableKindsFor(rule)}];
    })
  );

  return {
    version: 3,
    bundleVersion: manifest.version,
    proposal: 'next map-contracts editor-layers release',
    localPlaceSource: contracts.localPlaceSource,
    layers
  };
}