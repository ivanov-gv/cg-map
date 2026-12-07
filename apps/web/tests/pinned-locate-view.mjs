import {readPinnedArtifact, readPinnedSource} from './pinned-data.mjs';
import {buildLocateView, locateSourceFilenames} from '../tools/data-client/locate-view.mjs';

export function pinnedLocateView() {
  const documentsByName = new Map(
    locateSourceFilenames.map(filename => [filename, JSON.parse(readPinnedSource(filename))])
  );
  documentsByName.set('map-catalog.json', JSON.parse(readPinnedArtifact('map-catalog.json')));
  return {documentsByName, view: buildLocateView(documentsByName)};
}