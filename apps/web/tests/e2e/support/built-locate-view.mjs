import {readFileSync} from 'node:fs';

const locateView = JSON.parse(
  readFileSync(new URL('../../../../../dist/web/data/locate-view.json', import.meta.url), 'utf8')
);

export function locateBounds(entityId) {
  return locateView.entities[entityId].bounds;
}