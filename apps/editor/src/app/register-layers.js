// Tells the shared editing code what each layer does differently. app.js and the tests that need every layer use this one
// list, so a test cannot run with another wiring than the app.
import {addressBehaviors, addressLayerBehaviors} from '../layers/addresses/layer-addresses.js';
import {buildingBehaviors} from '../layers/buildings/layer-buildings.js';
import {greenBehaviors} from '../layers/green/layer-green.js';
import {placeBehaviors, placesLayerBehaviors} from '../layers/places/layer-places.js';
import {reliefBehaviors} from '../layers/relief/layer-relief.js';
import {bridgeBehaviors} from '../layers/roads/layer-bridges.js';
import {junctionBehaviors} from '../layers/roads/layer-junctions.js';
import {roadBehaviors} from '../layers/roads/layer-roads.js';
import {routeBehaviors} from '../layers/routes/layer-routes.js';
import {settlementBehaviors} from '../layers/settlements/layer-settlements.js';
import {registerBehaviors} from '../layers/shared/layer-behaviors.js';
import {sketchBehaviors} from '../layers/shared/layer-sketches.js';
import {stopBehaviors} from '../layers/stops/layer-stops.js';
import {railwayBehaviors} from '../layers/transport/layer-railways.js';
import {waterBehaviors} from '../layers/water/layer-water.js';

const behaviorsOfEveryLayer = [
  buildingBehaviors,
  addressBehaviors,
  placeBehaviors,
  roadBehaviors,
  junctionBehaviors,
  bridgeBehaviors,
  greenBehaviors,
  waterBehaviors,
  reliefBehaviors,
  settlementBehaviors,
  stopBehaviors,
  routeBehaviors,
  railwayBehaviors,
  sketchBehaviors
];

export function registerLayers() {
  for (const behaviors of behaviorsOfEveryLayer) registerBehaviors(behaviors);
  registerBehaviors(addressLayerBehaviors, 'addresses');
  registerBehaviors(placesLayerBehaviors, 'places');
}
