// One picker layer for each canonical file; the data-client view supplies each file's editing rules.
export const editorLayers = [
  {
    id: 'administrative',
    group: 'Map',
    name: 'Administrative',
    summary: 'Countries and municipalities',
    files: ['administrative.geojson']
  },
  {
    id: 'settlements',
    group: 'Map',
    name: 'Settlements',
    summary: 'Towns and settlement areas',
    files: ['settlements.geojson']
  },
  {
    id: 'buildings',
    group: 'Map',
    name: 'Buildings',
    summary: 'Buildings, entrances and addresses',
    files: ['buildings.geojson']
  },
  {
    id: 'places',
    group: 'Map',
    name: 'Places',
    summary: 'Shops, cafés, monuments and points of interest',
    files: ['places.geojson']
  },
  {
    id: 'roads',
    group: 'Map',
    name: 'Roads',
    summary: 'Roads, streets, junctions and restrictions',
    files: ['roads.geojson']
  },
  {
    id: 'bridges',
    group: 'Map',
    name: 'Bridges',
    summary: 'Bridge outlines',
    files: ['bridges.geojson']
  },
  {
    id: 'railways',
    group: 'Transport',
    name: 'Railways',
    summary: 'Tracks, platforms and stations',
    files: ['railways.geojson']
  },
  {
    id: 'surface',
    group: 'Map',
    name: 'Surface & water',
    summary: 'Land cover and water bodies',
    files: ['surface.geojson']
  },
  {
    id: 'green-areas',
    group: 'Map',
    name: 'Green areas',
    summary: 'Parks, woods and protected areas',
    files: ['green-areas.geojson']
  },
  {
    id: 'relief',
    group: 'Map',
    name: 'Relief',
    summary: 'Contours and summits',
    files: ['relief.geojson'],
    guideMinZoom: 13
  },
  {
    id: 'canyon-rims',
    group: 'Map',
    name: 'Canyon rims',
    summary: 'Canyon rim lines',
    files: ['canyon-rims.geojson'],
    guideMinZoom: 13
  },
  {
    id: 'transport-stops',
    group: 'Transport',
    name: 'Transport stops',
    summary: 'Bus stops and the lines they serve',
    files: ['transport-stops.geojson'],
    guideMinZoom: 13
  },
  {
    id: 'transit-routes',
    group: 'Transport',
    name: 'Transit routes',
    summary: 'Lines as stop sequences',
    files: ['transit-routes.json'],
    guideMinZoom: 13
  }
];

// Keeps the picker aligned with the files in the loaded bundle.
export function availableLayers(filenames) {
  return editorLayers.filter(({files}) => filenames.includes(files[0]));
}

export function layerIdOfFile(filename) {
  const owner = editorLayers.find(({files}) => files.includes(filename));
  return owner?.id ?? filename;
}

export const layerFiles = layer => layer.files;
