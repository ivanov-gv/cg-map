import test from 'node:test';
import assert from 'node:assert/strict';
import {readContractJSON} from '../contracts-root.mjs';

// Data's importer and the Editor read these rules when they seed and edit a version-5 bundle.
const buildingCases = [
  {name: 'reviewed grandstand building', value: 'grandstand', accepted: true},
  {name: 'invented building value', value: 'grand_stand', accepted: false}
];
const geometryCases = [
  {name: 'river area', kind: 'river', geometry: 'Polygon', role: 'area', accepted: true},
  {name: 'canal area', kind: 'canal', geometry: 'MultiPolygon', role: 'area', accepted: true},
  {name: 'stream line', kind: 'stream', geometry: 'LineString', role: 'line', accepted: true},
  {name: 'river line as an area', kind: 'river', geometry: 'LineString', role: 'area', accepted: false},
  {name: 'canal area as a line', kind: 'canal', geometry: 'Polygon', role: 'line', accepted: false},
  {name: 'stream point', kind: 'stream', geometry: 'Point', role: 'area', accepted: false}
];
const linkCases = [
  {
    name: 'river area to stream line',
    sourceKind: 'river',
    sourceGeometry: 'Polygon',
    targetKind: 'stream',
    targetGeometry: 'LineString',
    accepted: true
  },
  {
    name: 'canal area to river line',
    sourceKind: 'canal',
    sourceGeometry: 'MultiPolygon',
    targetKind: 'river',
    targetGeometry: 'LineString',
    accepted: true
  },
  {
    name: 'stream area to canal line',
    sourceKind: 'stream',
    sourceGeometry: 'Polygon',
    targetKind: 'canal',
    targetGeometry: 'LineString',
    accepted: true
  },
  {
    name: 'river line as the source',
    sourceKind: 'river',
    sourceGeometry: 'LineString',
    targetKind: 'river',
    targetGeometry: 'LineString',
    accepted: false
  },
  {
    name: 'lake area as the source',
    sourceKind: 'lake',
    sourceGeometry: 'Polygon',
    targetKind: 'river',
    targetGeometry: 'LineString',
    accepted: false
  },
  {
    name: 'ditch line as the target',
    sourceKind: 'river',
    sourceGeometry: 'Polygon',
    targetKind: 'ditch',
    targetGeometry: 'LineString',
    accepted: false
  },
  {
    name: 'river area as the target',
    sourceKind: 'canal',
    sourceGeometry: 'Polygon',
    targetKind: 'river',
    targetGeometry: 'Polygon',
    accepted: false
  }
];

function version5Rules() {
  return readContractJSON('editor-layers.json').bundleRules['5'].layers;
}

function releasedRules() {
  return readContractJSON('editor-layers.json').layers;
}

// A geometry with no role under its kind cannot use a role-limited property.
function roleOfGeometry(kindGeometries, geometryType) {
  for (const [role, geometryTypes] of Object.entries(kindGeometries ?? {})) {
    if (geometryTypes.includes(geometryType)) return role;
  }
  return undefined;
}

function riverLinkAccepted(rule, kindGeometries, linkCase) {
  if (!rule.allowedForKinds?.includes(linkCase.sourceKind)) return false;
  const sourceRole = roleOfGeometry(kindGeometries?.[linkCase.sourceKind], linkCase.sourceGeometry);
  if (sourceRole !== rule.allowedGeometryRole) return false;
  const targetRole = roleOfGeometry(kindGeometries?.[linkCase.targetKind], linkCase.targetGeometry);
  return rule.referenceKinds?.[targetRole]?.includes(linkCase.targetKind) ?? false;
}

test('version 5 admits the reviewed grandstand building value and refuses an invented one', () => {
  const rule = version5Rules()['buildings.geojson'].properties.building;
  for (const buildingCase of buildingCases) {
    assert.equal(Boolean(rule.enum?.includes(buildingCase.value)), buildingCase.accepted, buildingCase.name);
  }
  const releasedEnum = releasedRules()['buildings.geojson'].properties.building.enum;
  assert.equal(releasedEnum.includes('grandstand'), false, 'released rules stay frozen');
});

test('version 5 gives river, canal and stream their area and line geometries', () => {
  const kindGeometries = version5Rules()['surface.geojson'].geometriesForKinds;
  for (const geometryCase of geometryCases) {
    const role = roleOfGeometry(kindGeometries?.[geometryCase.kind], geometryCase.geometry);
    assert.equal(role === geometryCase.role, geometryCase.accepted, geometryCase.name);
  }
});

test('version 5 links a water area only to a waterway line of an accepted kind', () => {
  const surface = version5Rules()['surface.geojson'];
  const rule = surface.properties.riverEntityId;
  assert.equal(rule.reference, 'surface.geojson');
  for (const linkCase of linkCases) {
    assert.equal(riverLinkAccepted(rule, surface.geometriesForKinds, linkCase), linkCase.accepted, linkCase.name);
  }
});
