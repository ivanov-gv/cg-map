// Browser-side harness for the version 5 relief preview. The test replaces __APP_BASE__ with the served editor root, so
// this module imports the same preview component and behavior hooks as app.js, on a small map and a small DOM. It never
// loads app.js: the map carries map-core's own published layers, and only the working relief features are added.
import {mapStyle} from '__APP_BASE__map-core/index.js';
import {installSummitIcon} from '__APP_BASE__map-core/hill-layers.js';
import {behaviorOf} from '__APP_BASE__layers/shared/layer-behaviors.js';
import {registerVersion5Behaviors} from '__APP_BASE__layers/shared/version5-behaviors.js';
import {previewLayersFromStyle} from '__APP_BASE__map-tools/basemap-layers.js';
import {WorkingMap} from '__APP_BASE__map-tools/working-map.js';

const reliefFile = 'relief.geojson';
const emptyCollection = {type: 'FeatureCollection', features: []};

// An empty source keeps every published layer in the style without fetching an archive: the preview is judged on
// MapLibre's own copies of those layers, not on a second cartography table in the harness.
function harnessStyle(assetBaseURL) {
  const style = mapStyle('pmtiles://unused', assetBaseURL);
  style.sources.basemap = {type: 'geojson', data: emptyCollection};
  style.sources['building-addresses'] = {type: 'geojson', data: emptyCollection};
  return style;
}

export async function mountReliefPreviewHarness({appBase, features}) {
  registerVersion5Behaviors();
  const map = new window.maplibregl.Map({
    container: document.getElementById('harness-map'),
    style: harnessStyle(new URL(appBase, location.href).href),
    center: [19.26, 42.44],
    zoom: 16,
    maxZoom: 20,
    fadeDuration: 0,
    attributionControl: false,
    renderWorldCopies: false
  });
  installSummitIcon(map);
  await new Promise((resolve, reject) => {
    map.once('load', resolve);
    map.once('error', ({error}) => reject(new Error(error?.message ?? String(error))));
  });

  const behavior = behaviorOf(reliefFile, null, 5);
  const workingMap = new WorkingMap({
    map,
    basemapLayers: previewLayersFromStyle(map.getStyle().layers, 5),
    publishedPlaces: [],
    previewFeaturesByFile: new Map([[reliefFile, behavior.previewFeatures]])
  });
  const show = workingFeatures => workingMap.show(new Map([[reliefFile, workingFeatures]]));

  window.reliefPreviewHarness = {
    layerIds: () => workingMap.layerIds,
    sourceFeatures: async publishedId => {
      const sourceId = `edit-preview-${reliefFile}-${publishedId}`;
      return (await map.getSource(sourceId).getData()).features;
    },
    rendered: layerIds =>
      map
        .queryRenderedFeatures({layers: layerIds})
        .map(({properties}) => [
          properties.entityId,
          properties.name ?? null,
          properties.elevation ?? null,
          properties.ele ?? null
        ])
        .sort((first, second) => first[0].localeCompare(second[0])),
    show
  };
  try {
    show(features);
  } catch (error) {
    throw new Error(error?.message ?? String(error), {cause: error});
  }
}
