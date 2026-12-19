import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import {pinnedContractsRoot} from '../../tests/pinned-contracts.mjs';
import {readPinnedBusStopView, readPinnedSource} from '../../tests/pinned-data.mjs';
import {pinnedLocateView} from '../../tests/pinned-locate-view.mjs';
import {loadLocateView, stopsView, transitView, visibilityPolicy} from './map-data.js';

test('data-client views validate against every view schema', async () => {
  const sourceDocuments = new Map([
    ['locate-view.json', pinnedLocateView().view],
    ['transit-routes.json', JSON.parse(readPinnedSource('transit-routes.json'))],
    ['bus-stops.geojson', readPinnedBusStopView()],
    ['place-visibility-policy.json', JSON.parse(readPinnedSource('place-visibility-policy.json'))]
  ]);
  const request = async url => {
    const filename = new URL(url).pathname.split('/').at(-1);
    const document = sourceDocuments.get(filename);
    assert.ok(document, `pinned data must include ${filename}`);
    return {ok: true, json: async () => document};
  };
  const options = {baseURL: 'https://kompas.example/app/', request};
  const views = new Map([
    ['locate-view.schema.json', await loadLocateView(options)],
    ['transit-view.schema.json', await transitView(options)],
    ['stops-view.schema.json', await stopsView(options)],
    ['visibility-policy.schema.json', await visibilityPolicy(options)]
  ]);
  const ajv = new Ajv2020({strict: false, validateFormats: false});
  for (const filename of ['entity-lineage.schema.json', 'transit-routes-v2.schema.json']) {
    const schemaText = await readFile(path.join(pinnedContractsRoot, filename), 'utf8');
    ajv.addSchema(JSON.parse(schemaText));
  }

  const schemaFiles = (await readdir(new URL('./', import.meta.url)))
    .filter(filename => filename.endsWith('.schema.json'))
    .sort();
  const schemas = new Map(
    await Promise.all(
      schemaFiles.map(async filename => {
        const schemaText = await readFile(new URL(filename, import.meta.url), 'utf8');
        return [filename, JSON.parse(schemaText)];
      })
    )
  );
  for (const schema of schemas.values()) ajv.addSchema(schema);

  for (const filename of schemaFiles) {
    const view = views.get(filename);
    assert.ok(view, `no client view is checked against ${filename}`);
    const schema = schemas.get(filename);
    const validate = ajv.getSchema(schema.$id);
    assert.ok(validate(view), `${filename}: ${ajv.errorsText(validate.errors)}`);
    views.delete(filename);
  }
  assert.equal(views.size, 0, 'every client view must have a schema');
});