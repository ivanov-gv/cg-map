import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const contractsDirectory = new URL('../', import.meta.url);
const readJSON = relativePath => JSON.parse(readFileSync(new URL(relativePath, contractsDirectory)));

const ajv = new Ajv2020({strict: false, formats: {'date-time': /^\d{4}-\d{2}-\d{2}T/}});
for (const filename of [
  'entity-lineage.schema.json',
  'poi-roles.schema.json',
  'transit-routes-v2.schema.json'
]) {
  ajv.addSchema(readJSON(filename));
}

const validateCatalog = ajv.compile(readJSON('map-catalog.schema.json'));
const cases = readJSON('fixtures/map-catalog-cases.json');

test('runtime catalog accepts normalized owner roles and transit projection', () => {
  const building = cases.validCatalog.entities.find(entity => entity.kind === 'building');
  const genuineCuisine =
    'coffee_shop;pizza;regional;sandwich;burger;italian;chicken;french;cake;juice;pasta;crepe;bakery;breakfast;' +
    'italian_pizza;local;salad';
  const settlement = cases.validCatalog.entities.find(entity => entity.kind === 'settlement');
  const pivaReservoir = cases.validCatalog.entities.find(entity => entity.entityId === 'relation/11538700');
  const tailingsBasin = cases.validCatalog.entities.find(entity => entity.entityId === 'way/153735974');
  const storageTankReservoir = cases.validCatalog.entities.find(entity => entity.entityId === 'way/212703561');
  const clarifier = cases.validCatalog.entities.find(entity => entity.entityId === 'way/1304538452');
  const lake = cases.validCatalog.entities.find(entity => entity.entityId === 'way/708');
  const river = cases.validCatalog.entities.find(entity => entity.entityId === 'way/716');
  const address = cases.validCatalog.entities.find(entity => entity.kind === 'address');
  const place = cases.validCatalog.entities.find(entity => entity.entityId === 'node/711');
  const busStop = cases.validCatalog.entities.find(entity => entity.entityId === 'epodgorica:1');
  const localizedPlace = cases.validCatalog.entities.find(entity => entity.entityId === 'node/11445836869');
  const pond = cases.validCatalog.entities.find(entity => entity.entityId === 'way/1170590404');

  assert.equal(genuineCuisine.length, 131);
  assert.ok(building);
  assert.equal(building.facts.cuisine, genuineCuisine);
  assert.ok(settlement);
  assert.equal(settlement.facts.wikidata, 'Q123');
  assert.equal(settlement.facts.capital, 'yes');
  assert.equal(settlement.facts.admin_level, 8);
  assert.ok(pivaReservoir);
  assert.equal(pivaReservoir.kind, 'reservoir');
  assert.equal(pivaReservoir.facts.wikidata, 'Q2097502');
  assert.equal(pivaReservoir.facts.wikipedia, 'sr:Пивско језеро');
  assert.ok(lake);
  assert.equal(lake.facts.wikidata, 'Q1234');
  assert.ok(river);
  assert.equal(river.facts.wikipedia, 'en:Example_River');
  assert.ok(busStop);
  assert.equal(busStop.owner, 'places.geojson');
  assert.equal(busStop.kind, 'place');
  assert.equal(busStop.facts.highway, 'bus_stop');
  assert.ok(place);
  assert.equal(Object.hasOwn(place.facts, 'name'), false);
  assert.deepEqual(place.facts, {
    leisure: 'fitness_centre',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000',
    'addr:flats': '1',
    'addr:floor': '2'
  });
  assert.ok(localizedPlace);
  assert.equal(Object.hasOwn(localizedPlace.facts, 'name'), false);
  assert.equal(localizedPlace.facts['name:en'], 'Gloria Jean’s Coffee Podgorica');
  assert.ok(address);
  assert.equal(address.owner, 'buildings.geojson');
  assert.deepEqual(address.facts, {
    'addr:housenumber': '42',
    'addr:city': 'Podgorica',
    'addr:postcode': '81000',
    'addr:flats': '1',
    'addr:floor': '2'
  });
  assert.deepEqual(address.links, {
    'addr:streetEntityId': 'way/202',
    buildingEntityId: 'way/101'
  });
  assert.ok(pond);
  assert.equal(pond.kind, 'pond');
  assert.equal(pond.facts.amenity, 'watering_place');
  assert.ok(tailingsBasin);
  assert.equal(tailingsBasin.facts.man_made, 'tailings_pond');
  assert.ok(storageTankReservoir);
  assert.equal(storageTankReservoir.facts.man_made, 'storage_tank');
  assert.ok(clarifier);
  assert.equal(clarifier.facts.man_made, 'clarifier');
  assert.equal(validateCatalog(cases.validCatalog), true, JSON.stringify(validateCatalog.errors));
});

test('runtime catalog rejects transport-stops as an owner', () => {
  const catalog = {
    version: 1,
    entities: [{
      entityId: 'epodgorica:stop_1',
      owner: 'transport-stops.geojson',
      facts: {name: 'Central'},
      links: {}
    }],
    transitRoutes: cases.validCatalog.transitRoutes
  };

  assert.equal(validateCatalog(catalog), false, 'stops are represented as places, not a separate owner');
});

test('runtime catalog restricts highway=bus_stop facts to places', () => {
  const busStopCatalog = structuredClone(cases.validCatalog);
  const busStop = busStopCatalog.entities.find(entity => entity.entityId === 'epodgorica:1');

  assert.ok(busStop);
  assert.equal(validateCatalog(busStopCatalog), true, 'places may own highway=bus_stop');

  const greenAreaCatalog = structuredClone(cases.validCatalog);
  const greenArea = greenAreaCatalog.entities.find(entity => entity.owner === 'green-areas.geojson');
  assert.ok(greenArea);
  greenArea.facts.highway = 'bus_stop';
  assert.equal(validateCatalog(greenAreaCatalog), false, 'green areas cannot own highway');

  const otherHighwayCatalog = structuredClone(cases.validCatalog);
  const placeWithOtherHighway = otherHighwayCatalog.entities.find(entity => entity.entityId === 'epodgorica:1');
  assert.ok(placeWithOtherHighway);
  placeWithOtherHighway.facts.highway = 'residential';
  assert.equal(validateCatalog(otherHighwayCatalog), false, 'places accept only highway=bus_stop');
});

test('runtime catalog accepts ePodgorica car-park references only on places as positive decimal strings', () => {
  for (const validValue of ['5', '123456789012345678']) {
    const catalogWithReference = structuredClone(cases.validCatalog);
    const placeWithReference = catalogWithReference.entities.find(entity => entity.entityId === 'node/711');
    assert.ok(placeWithReference);
    placeWithReference.facts['ref:epodgorica'] = validValue;

    assert.equal(
      validateCatalog(catalogWithReference),
      true,
      `a place may link positive decimal car-park ID ${validValue}`
    );
  }

  for (const invalidValue of ['', '0', '05', 'abc', 5, '1234567890123456789']) {
    const catalogWithInvalidReference = structuredClone(cases.validCatalog);
    const placeWithInvalidReference = catalogWithInvalidReference.entities.find(
      entity => entity.entityId === 'node/711'
    );
    assert.ok(placeWithInvalidReference);
    placeWithInvalidReference.facts['ref:epodgorica'] = invalidValue;

    assert.equal(
      validateCatalog(catalogWithInvalidReference),
      false,
      `invalid ePodgorica car-park reference: ${JSON.stringify(invalidValue)}`
    );
  }

  const catalogWithOtherOwnerReference = structuredClone(cases.validCatalog);
  const buildingWithReference = catalogWithOtherOwnerReference.entities.find(entity => entity.kind === 'building');
  assert.ok(buildingWithReference);
  buildingWithReference.facts['ref:epodgorica'] = '5';
  assert.equal(validateCatalog(catalogWithOtherOwnerReference), false, 'only places may own this fact');
});

test('runtime catalog accepts typed bridge owner links from road and railway records', () => {
  const catalog = structuredClone(cases.validCatalog);
  const road = catalog.entities.find(entity => entity.owner === 'roads.geojson' && entity.kind !== 'street');
  const railway = {
    entityId: 'way/10004',
    owner: 'railways.geojson',
    kind: 'rail',
    facts: {},
    links: {bridgeEntityId: 'way/9001'}
  };

  assert.ok(road);
  road.links.bridgeEntityId = 'relation/3085030';
  catalog.entities.push(railway);
  assert.equal(validateCatalog(catalog), true, JSON.stringify(validateCatalog.errors));

  road.links.bridgeEntityId = 'not-an-entity-id';
  assert.equal(validateCatalog(catalog), false, 'bridge owner links keep the entity-ID contract');
});

test('runtime catalog validates optional owner icon points and WGS84 coordinates', () => {
  const catalog = structuredClone(cases.validCatalog);
  const building = catalog.entities.find(entity => entity.kind === 'building');
  const unclassifiedBuilding = catalog.entities.find(entity => entity.entityId === 'way/102');
  const place = catalog.entities.find(entity => entity.entityId === 'node/711');

  assert.deepEqual(unclassifiedBuilding.iconPoint, [19.25, 42.43]);
  const poiRoleFields = ['amenity', 'shop', 'tourism', 'historic', 'craft', 'office', 'healthcare', 'man_made', 'leisure'];
  assert.equal(poiRoleFields.some(field => Object.hasOwn(unclassifiedBuilding.facts, field)), false);

  building.iconPoint = [19.25, 42.43];
  place.iconPoint = [19.26, 42.44];
  assert.equal(validateCatalog(catalog), true, JSON.stringify(validateCatalog.errors));

  const roadWithIconPoint = structuredClone(catalog);
  roadWithIconPoint.entities.find(entity => entity.entityId === 'way/303').iconPoint = [19.27, 42.45];
  assert.equal(validateCatalog(roadWithIconPoint), false, 'road geometry is not an owner icon point');

  const invalidIconPoints = [
    [181, 42.43],
    [19.25, -91],
    [19.25, 42.43, 1],
    ['19.25', 42.43]
  ];
  for (const iconPoint of invalidIconPoints) {
    const invalidCatalog = structuredClone(catalog);
    invalidCatalog.entities.find(entity => entity.kind === 'building').iconPoint = iconPoint;

    assert.equal(validateCatalog(invalidCatalog), false, `invalid iconPoint ${JSON.stringify(iconPoint)}`);
  }
});

test('runtime catalog retains raw crossing facts only on junctions', () => {
  const informalCrossing = cases.validCatalog.entities.find(entity => entity.entityId === 'node/14');

  assert.ok(informalCrossing);
  assert.deepEqual(informalCrossing.facts, {crossing: 'informal', junctionKind: 'crossing'});

  for (const entity of cases.validCatalog.entities.filter(entity => entity.owner === 'roads.geojson')) {
    if (entity.entityId === informalCrossing.entityId) continue;

    assert.equal(Object.hasOwn(entity.facts, 'crossing'), false, `${entity.entityId} cannot copy a junction crossing`);
    for (const part of Object.values(entity.parts ?? {})) {
      assert.equal(Object.hasOwn(part.facts, 'crossing'), false, `${entity.entityId} part cannot copy a junction crossing`);
    }
  }

  const crossingOnRoad = structuredClone(cases.validCatalog);
  const road = crossingOnRoad.entities.find(entity => entity.entityId === 'way/303');
  road.facts.crossing = 'informal';

  assert.equal(validateCatalog(crossingOnRoad), false, 'road line records cannot own junction crossing facts');
});

test('runtime catalog keeps lake-only surface facts on lake owners', () => {
  const catalogTemplate = structuredClone(cases.validCatalog);
  const lake = catalogTemplate.entities.find(entity => entity.entityId === 'way/708');
  const pond = catalogTemplate.entities.find(entity => entity.entityId === 'way/1170590404');
  const lakeOnlyFactNames = [
    'phone', 'website', 'email', 'opening_hours', 'wheelchair', 'level', 'cuisine'
  ];

  assert.ok(lake);
  assert.ok(pond);
  pond.parts = {
    '0': {facts: {}, links: {}},
    '1': {facts: {}, links: {}}
  };
  assert.equal(validateCatalog(catalogTemplate), true, JSON.stringify(validateCatalog.errors));

  for (const factName of lakeOnlyFactNames) {
    const commonFactCatalog = structuredClone(catalogTemplate);
    const commonFactPond = commonFactCatalog.entities.find(entity => entity.entityId === pond.entityId);
    commonFactPond.facts[factName] = lake.facts[factName];
    assert.equal(validateCatalog(commonFactCatalog), false, `non-lake common facts cannot own ${factName}`);

    const partFactCatalog = structuredClone(catalogTemplate);
    const partFactPond = partFactCatalog.entities.find(entity => entity.entityId === pond.entityId);
    partFactPond.parts['0'].facts[factName] = lake.facts[factName];
    assert.equal(validateCatalog(partFactCatalog), false, `non-lake part facts cannot own ${factName}`);
  }
});

test('runtime catalog rejects unprojected fields and malformed projected shapes', () => {
  const catalogTemplate = structuredClone(cases.validCatalog);
  const building = catalogTemplate.entities.find(entity => entity.kind === 'building');
  const settlement = catalogTemplate.entities.find(entity => entity.kind === 'settlement');

  // Keep this base valid before the new facts so each rejection is about its own mutation.
  delete building.facts.cuisine;
  settlement.facts = {name: 'Example settlement', place: 'village'};
  assert.equal(validateCatalog(catalogTemplate), true, JSON.stringify(validateCatalog.errors));

  for (const invalidCase of cases.invalidCases) {
    const catalog = structuredClone(catalogTemplate);
    let target = catalog;

    for (const pathSegment of invalidCase.path.slice(0, -1)) {
      target = target[pathSegment];
    }
    target[invalidCase.path.at(-1)] = invalidCase.value;

    assert.equal(validateCatalog(catalog), false, invalidCase.name);
    if (invalidCase.expectedError) {
      assert.ok(
        validateCatalog.errors.some(error => error.keyword === invalidCase.expectedError),
        `${invalidCase.name} fails its ${invalidCase.expectedError} rule`
      );
    }
  }

  for (const invalidCase of cases.invalidAddressCases) {
    const catalog = structuredClone(catalogTemplate);
    const address = catalog.entities.find(entity => entity.kind === 'address');
    const addressSection = address[invalidCase.section ?? 'facts'];

    if (invalidCase.remove) {
      delete addressSection[invalidCase.property];
    } else {
      addressSection[invalidCase.property] = invalidCase.value;
    }

    assert.equal(validateCatalog(catalog), false, invalidCase.name);
  }

  const addressWithPlaceholderPart = structuredClone(catalogTemplate);
  addressWithPlaceholderPart.entities.find(entity => entity.kind === 'address').parts = {
    '0': {facts: {'addr:housenumber': 'bb'}, links: {}},
    '1': {facts: {}, links: {}}
  };
  assert.equal(validateCatalog(addressWithPlaceholderPart), false, 'address part facts cannot hide a house-number placeholder');

  const placeWithBlankName = structuredClone(catalogTemplate);
  placeWithBlankName.entities.find(entity => entity.entityId === 'node/711').facts.name = '';
  assert.equal(validateCatalog(placeWithBlankName), false, 'supplied place names must not be blank');

  const whitespaceOnlyName = ' \t\n';
  const placeWithWhitespaceOnlyName = structuredClone(catalogTemplate);
  placeWithWhitespaceOnlyName.entities.find(entity => entity.entityId === 'node/711').facts.name = whitespaceOnlyName;
  const commonNameIsAccepted = validateCatalog(placeWithWhitespaceOnlyName);

  const placeWithWhitespaceOnlyPartName = structuredClone(catalogTemplate);
  placeWithWhitespaceOnlyPartName.entities.find(entity => entity.entityId === 'node/711').parts = {
    '0': {facts: {leisure: 'fitness_centre', name: whitespaceOnlyName}, links: {}},
    '1': {facts: {leisure: 'fitness_centre'}, links: {}}
  };
  const partNameIsAccepted = validateCatalog(placeWithWhitespaceOnlyPartName);
  assert.deepEqual(
    {commonNameIsAccepted, partNameIsAccepted},
    {commonNameIsAccepted: false, partNameIsAccepted: false},
    'common and part place names must contain non-whitespace text'
  );

  const placeWithRawStreet = structuredClone(catalogTemplate);
  placeWithRawStreet.entities.find(entity => entity.entityId === 'node/711').facts['addr:street'] = 'Ulica 6';
  assert.equal(validateCatalog(placeWithRawStreet), false, 'raw street names are not canonical place facts');

  const placeWithoutRole = structuredClone(catalogTemplate);
  delete placeWithoutRole.entities.find(entity => entity.entityId === 'node/711').facts.leisure;
  assert.equal(validateCatalog(placeWithoutRole), false, 'a primary or localized name cannot replace a source role');

  const invalidIdentifiers = [
    {name: 'surface Wikidata facts remain strings', property: 'wikidata', value: 123},
    {name: 'surface Wikipedia facts remain strings', property: 'wikipedia', value: 123},
    {name: 'surface Wikidata facts keep their maximum length', property: 'wikidata', value: 'a'.repeat(65)},
    {name: 'surface Wikipedia facts keep their maximum length', property: 'wikipedia', value: 'a'.repeat(129)}
  ];
  for (const {name, property, value} of invalidIdentifiers) {
    const catalog = structuredClone(catalogTemplate);
    const reservoir = catalog.entities.find(entity => entity.entityId === 'relation/11538700');
    reservoir.facts[property] = value;

    assert.equal(validateCatalog(catalog), false, name);
  }
});