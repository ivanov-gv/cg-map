import {readFileSync} from 'node:fs';

let locateView;

function loadLocateView() {
  locateView ??= JSON.parse(
    readFileSync(new URL('../../../../../dist/web/data/locate-view.json', import.meta.url), 'utf8')
  );
  return locateView;
}

export function locateBounds(entityId) {
  return loadLocateView().entities[entityId].bounds;
}