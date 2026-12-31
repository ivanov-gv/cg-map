// Railways: tracks, platforms, halts and stations, in the Transport group beside stops and routes.
import {valueLabel} from '../../inspector/field-catalog.js';
import {createElementWithText} from '../../shared/dom.js';
import {bridgeControl} from '../roads/bridge-links.js';

const drawnAsByShape = {Point: 'a symbol', LineString: 'a line', Polygon: 'an area'};

function renderRailwayExtras(container, {feature}) {
  const drawnAs = drawnAsByShape[feature.geometry?.type];
  if (drawnAs) container.append(createElementWithText('p', `This railway is drawn on the map as ${drawnAs}.`));
  const note = createElementWithText('p', 'The public map draws tracks, platforms and stations from this file.');
  note.className = 'hint';
  container.append(note);
}

export const railwayBehaviors = {
  railway: {
    title: ({properties}) => properties.name || valueLabel('kind', properties.kind ?? 'rail'),
    sections: () => [
      {title: 'Railway', fields: ['name', 'kind', 'gauge', 'ref']},
      {title: 'More', fields: ['bridge', 'bridgeEntityId', 'tunnel', 'layer'], isCollapsed: true}
    ],
    controls: edit => ({bridgeEntityId: bridgeControl(edit)}),
    renderExtras: renderRailwayExtras
  }
};
