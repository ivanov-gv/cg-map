import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcesDirectory = path.join(dataDirectory, 'sources');
const release = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'artifacts/release.json'), 'utf8'));
const provenance = JSON.parse(fs.readFileSync(path.join(sourcesDirectory, 'provenance.json'), 'utf8'));
const sourceDocuments = fs.readdirSync(sourcesDirectory).filter(filename =>
  filename.endsWith('.geojson') || filename === 'transit-routes.json'
);
const memberships = sourceDocuments.flatMap(filename => {
  const document = JSON.parse(fs.readFileSync(path.join(sourcesDirectory, filename), 'utf8'));
  const records = document.features ?? Object.values(document).filter(Array.isArray).flat();
  return records.flatMap(record => (record.properties ?? record).sourceMemberships ?? [])
    .map(record => record.sourceEntityId);
});

const expectedSourceAttributions = {
  openStreetMap: '© OpenStreetMap contributors · ODbL',
  naturalEarth: 'Natural Earth public domain',
  ePodgorica: 'ePodgorica (https://epodgorica.me/javniprevoz/mapa; No explicit reuse license found; attribution retained. Not covered by the code MIT license.)',
  copernicus: 'produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved'
};
const expectedMembershipPrefixes = {
  openStreetMap: ['node/', 'way/', 'relation/'],
  naturalEarth: ['ne:'],
  ePodgorica: ['epodgorica:'],
  copernicus: ['derived:slope-shaded-']
};
const derivedShadePrefix = 'derived:slope-shaded-';

test('every canonical source membership has one explicit provenance owner and attribution', () => {
  assert.deepEqual(Object.keys(provenance.sources), Object.keys(expectedSourceAttributions));
  for (const [sourceName, source] of Object.entries(provenance.sources)) {
    assert.deepEqual(source.membershipPrefixes ?? [], expectedMembershipPrefixes[sourceName]);
    assert.equal(source.attribution, expectedSourceAttributions[sourceName]);
  }

  const unmappedMembershipIds = [...new Set(memberships)].filter(membershipId => {
    const matchingSources = Object.values(provenance.sources).filter(source =>
      source.membershipPrefixes?.some(prefix => membershipId.startsWith(prefix))
    );
    return matchingSources.length !== 1;
  });
  assert.deepEqual(unmappedMembershipIds, []);
  assert.equal(
    memberships.filter(membershipId => membershipId.startsWith(derivedShadePrefix)).length,
    58
  );
  assert.equal(
    provenance.sources.copernicus.membershipNotes[derivedShadePrefix],
    'Copernicus-derived shade geometry; each shade polygon is locally owned.'
  );
  assert.equal(release.attribution, Object.values(expectedSourceAttributions).join('; '));
});

test('provenance retains the upstream OSM and Copernicus acquisition details', () => {
  assert.deepEqual(
    [provenance.sources.openStreetMap.inputUrl, provenance.sources.openStreetMap.inputSha256],
    [
      'https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf',
      '70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b'
    ]
  );
  assert.deepEqual(provenance.sources.copernicus.tiles, {
    'Copernicus_DSM_COG_10_N41_00_E019_00_DEM.tif': '51faf559c4de2ded1a6d9a5e98b24b8e708bdcc6d91fe4815e552ef7569b6270',
    'Copernicus_DSM_COG_10_N42_00_E018_00_DEM.tif': '38c4a938faaf6f66cfdb3872a292b3ef6258ac46b288e8a141eefa4a6e59fd7a',
    'Copernicus_DSM_COG_10_N42_00_E019_00_DEM.tif': '841296595124b9e97f84c9b3f5d583d84990c7a7890f88b24737f6040fd17b46',
    'Copernicus_DSM_COG_10_N42_00_E020_00_DEM.tif': 'b13b40faf245461acca2025fbcdc0b11c16a2a5f9a6d2f4f6b15f21b536dc770',
    'Copernicus_DSM_COG_10_N43_00_E018_00_DEM.tif': '0af258e5e75f77b7063ad4c43b6339dacb179d46998e8498bf9ac073a2d66241',
    'Copernicus_DSM_COG_10_N43_00_E019_00_DEM.tif': '022bf283c9f3e2c226182fd65463a93b1864fb62d77796138acc1c5bed1b5275',
    'Copernicus_DSM_COG_10_N43_00_E020_00_DEM.tif': '3b1b4a297590d5dfddbeb5549b95b981e860a225c9817e46edc3eba077b9caf4'
  });
  assert.equal(provenance.sources.copernicus.bucket, 'https://copernicus-dem-30m.s3.amazonaws.com/');
  assert.equal(
    provenance.sources.copernicus.eulaUrl,
    'https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N42_00_E019_00_DEM/INFO/eula_F.pdf'
  );
  assert.equal(
    provenance.sources.copernicus.collectionUrl,
    'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM'
  );
  assert.equal(
    provenance.sources.copernicus.article6aNotice,
    '© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved'
  );
  assert.equal(
    provenance.sources.ePodgorica.attribution,
    'ePodgorica (https://epodgorica.me/javniprevoz/mapa; No explicit reuse license found; attribution retained. Not covered by the code MIT license.)'
  );
});

test('provenance retains the Copernicus relief derivation parameters', () => {
  assert.deepEqual(provenance.sources.copernicus.buildParameters, {
    canyonRimHeightRounding: 'nearest metre, halves upward',
    canyonRimHeightStatistic: 'median of sampled bank rise',
    canyonRimJoinGapMetres: 60,
    canyonRimMinimumBankRiseMetres: 8,
    canyonRimMinimumLengthMetres: 100,
    canyonRimSearchDistanceMetres: 60,
    canyonRimSearchStepMetres: 10,
    contourIndexIntervalMetres: 100,
    contourIntervalMetres: 20,
    greenKinds: [
      'park', 'garden', 'woods', 'meadow', 'grass', 'scrub', 'sports',
      'cemetery', 'playground'
    ],
    greenKindsPresentInLand: [
      'cemetery', 'grass', 'meadow', 'park', 'playground', 'scrub', 'sports',
      'woods'
    ],
    minimumAreaSquareMetres: 2500,
    ridgeMinimumLengthMetres: 100,
    ridgeSimplificationToleranceDegrees: 0.00001,
    summitLinkDistanceMetres: 50
  });
});
