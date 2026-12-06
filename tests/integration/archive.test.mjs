import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {PMTiles,TileType} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {mapStyle} from '../../dist/web/map-core/map-style.js';
import {pinnedDataRoot} from '../../apps/web/tests/pinned-data.mjs';
const web=path.resolve('dist/web'),manifest=JSON.parse(fs.readFileSync(path.join(web,'data/manifest.json'))),bytes=fs.readFileSync(path.join(web,manifest.archive.path));
const source={getKey:()=>manifest.archive.path,getBytes:async(offset,length)=>({data:bytes.buffer.slice(bytes.byteOffset+offset,bytes.byteOffset+Math.min(offset+length,bytes.length))})};
const archive=new PMTiles(source);const xy=(lon,lat,z)=>[Math.floor((lon+180)/360*2**z),Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)];
test('published archive is a valid vector archive with a verified content hash',async()=>{const h=await archive.getHeader();assert.equal(h.tileType,TileType.Mvt);assert.equal(h.minZoom,0);assert.equal(h.maxZoom,16);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),manifest.archive.sha256);assert.equal(bytes.length,manifest.archive.bytes);assert.ok(h.numAddressedTiles>100000);});
test('dense Podgorica tile decodes real roads and buildings at native zoom',async()=>{const [x,y]=xy(19.26,42.437,16);const tile=await archive.getZxy(16,x,y);assert.ok(tile);const decoded=new VectorTile(new Pbf(tile.data));for(const name of ['land','roads','buildings']){assert.ok(decoded.layers[name]?.length>0,name);assert.equal(decoded.layers[name].extent,8192);}const building=decoded.layers.buildings.feature(0);assert.equal(building.type,3);assert.ok(building.loadGeometry()[0].length>=4);});
test('country overview and coast remain decodable across representative zooms',async()=>{for(const [lon,lat,z] of [[19.26,42.437,7],[18.77,42.424,14],[19.12,43.15,16],[19.26,42.437,18]]){const [x,y]=xy(lon,lat,z),tile=await archive.getZxy(z,x,y);if(z>16){assert.equal(tile,undefined);continue;}assert.ok(tile,`${z}/${x}/${y}`);const decoded=new VectorTile(new Pbf(tile.data));assert.ok(Object.keys(decoded.layers).length);}});
test('style is valid and uses vector sources, including unescaped glyph tokens', () => {
  const assetBaseURL = 'http://localhost:8080/';
  const basemapURL = `pmtiles://${assetBaseURL}${manifest.archive.path}`;
  const style = mapStyle(basemapURL, assetBaseURL);
  assert.equal(style.sources.basemap.url, basemapURL);
  const serverStyle = mapStyle(`${assetBaseURL}api/v1/layers`, assetBaseURL);
  assert.deepEqual(validateStyleMin(serverStyle).map(error => error.message), []);
  assert.deepEqual(validateStyleMin(style).map(error => error.message), []);
  assert.ok(style.glyphs.includes('{fontstack}/{range}'));
  assert.ok(Object.values(style.sources).every(source => source.type !== 'raster'));
});
const collectTextGlyphRanges = (rangeStarts, text) => {
  for (const character of String(text)) {
    const codePoint = character.codePointAt(0);
    if (codePoint > 31) rangeStarts.add(Math.floor(codePoint / 256) * 256);
  }
};

const collectFeatureGlyphRanges = (rangeStarts, feature) => {
  for (const [propertyName, propertyValue] of Object.entries(feature.properties)) {
    if (['name', 'name:en'].includes(propertyName)) collectTextGlyphRanges(rangeStarts, propertyValue);
  }
};

const namedGlyphRangeStarts = filePaths => {
  const rangeStarts = new Set([0]);
  for (const filePath of filePaths) {
    const collection = JSON.parse(fs.readFileSync(filePath));
    for (const feature of collection.features) collectFeatureGlyphRanges(rangeStarts, feature);
  }
  return rangeStarts;
};

test('every required offline asset exists and the glyph ranges cover names', () => {
  for (const shellFile of manifest.shell) {
    const assetPath = path.join(web, shellFile);
    assert.ok(fs.statSync(assetPath).size > 0, shellFile);
  }

  const publishedPlaces = JSON.parse(fs.readFileSync(path.join(web, 'data/places.geojson')));
  // This is Web's pinned release, so a data migration at HEAD cannot alter its offline inventory.
  const provenance = JSON.parse(fs.readFileSync(path.join(pinnedDataRoot, 'sources/provenance.json')));
  assert.equal(publishedPlaces.features.length, provenance.places_count);

  const namedFilePaths = [
    'dist/web/data/places.geojson',
    path.join(pinnedDataRoot, 'sources/roads.geojson')
  ];
  for (const rangeStart of namedGlyphRangeStarts(namedFilePaths)) {
    const fontFile = path.join(web, 'fonts/Open Sans Semibold', `${rangeStart}-${rangeStart + 255}.pbf`);
    assert.ok(fs.existsSync(fontFile), String(rangeStart));
  }
});

test('public artifact includes the shared runtime and excludes editor source bundles', () => {
  for (const filename of ['index.js', 'map.js', 'map-style.js', 'satellite.js', 'place-visibility.js']) {
    assert.ok(manifest.shell.includes(`map-core/${filename}`), filename);
  }
  assert.ok(manifest.shell.every(filename => !filename.startsWith('sources/') && !filename.includes('editor')));
  // The offline manifest lists cached files, so also check what the deployment uploads.
  assert.equal(fs.existsSync(path.join(web, 'sources')), false);
  const publishedData = fs.readdirSync(path.join(web, 'data'));
  const publishedSources = publishedData.filter(filename => filename.endsWith('.geojson')).sort();
  assert.deepEqual(publishedSources, ['building-labels.geojson', 'places.geojson', 'transport-stops.geojson']);
});

test('address footprint indices match polygon IDs and locations in the published archive',async()=>{
 const labels=JSON.parse(fs.readFileSync(path.join(web,'data/building-labels.geojson')));
 const tiles=new Map();
 const inside=(p,ring)=>{let hit=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])hit=!hit;
 }return hit;};
 for(const label of labels.features){
  const [lon,lat]=label.geometry.coordinates,[x,y]=xy(lon,lat,16),key=`${x}/${y}`;
  if(!tiles.has(key)){
   const tile=await archive.getZxy(16,x,y);assert.ok(tile,key);
   const layer=new VectorTile(new Pbf(tile.data)).layers.buildings;
   tiles.set(key,Array.from({length:layer.length},(_,i)=>layer.feature(i)));
  }
  const matches=tiles.get(key).filter(f=>f.id===label.properties.footprintIndex);
  assert.ok(matches.some(f=>{
   const g=f.toGeoJSON(x,y,16).geometry;
   const polygons=g.type==='Polygon'?[g.coordinates]:g.coordinates;
   return polygons.some(rings=>inside([lon,lat],rings[0])&&!rings.slice(1).some(r=>inside([lon,lat],r)));
  }),`${label.id}: address must join its actual footprint, not another polygon`);
 }
});
