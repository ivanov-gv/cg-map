import {createElement, isReducedMotionPreferred} from '../shared/dom.js';
import {RoadRouter} from './routing.js';
import {planTransit} from './transit-routing.js';
import {roadInstruction} from './route-instructions.js';
import {minimumWalkingLegMetres, routeGuidance, splitRoute} from './route-guidance.js';
import {indexStopsByEntityId} from '../shared/transit-data.js';
import {distanceKilometres} from '../shared/core.js';
import {formatDuration, formatRouteDistance} from '../shared/route-text.js';
import {transitView as loadTransitView} from '../data-client/map-data.js';
const routeCameraDurationMilliseconds = 450;
const coincidentEndpointKilometres = 0.005;
// A bus leg takes its line's own colour.
const legColour = ['coalesce', ['get', 'colour'], '#195c9e'];
const passedColour = '#8b979a';
const isRouteLine = ['!=', ['get', 'kind'], 'bus-stop'];
const connectionMessage = 'Car and walking routes need an internet connection.';
const chooseEndpointHint = 'Search or tap the map, then press From or To.';

const elementById = (elementId) => document.getElementById(elementId);
const emptyCollection = () => ({type: 'FeatureCollection', features: []});

function stepElement(instruction, measure) {
  const listItem = createElement('li');
  listItem.append(createElement('span', instruction), ' ', createElement('span', measure, 'route-step-measure'));
  return listItem;
}

// The provider and transit planner produce different confidence levels; keep that visible without
// implying that timing profiles predict departures.
function routeNote(result) {
  if (result.mode === 'car') {
    return 'Driving estimate without live traffic. Route may start or end on a nearby accessible road.';
  }
  if (result.mode !== 'transit') {
    return 'Walking route follows mapped footpaths and accessible streets. Route may start or end on a nearby path.';
  }
  const snapshotDate = new Date(result.retrievedAt).toLocaleDateString('en-GB');
  const hasApproximateWalk = result.legs.some((leg) => {
    return leg.kind === 'walk' && leg.approximate && leg.distance >= minimumWalkingLegMetres;
  });
  const hasApproximateRide = result.legs.some(leg => leg.kind === 'bus' && leg.approximate);
  const walkingExplanation = hasApproximateWalk
    ? 'Dashed walking links are approximate.'
    : 'Walking legs follow mapped paths.';
  const rideExplanation = hasApproximateRide ? 'Dashed bus lines only join stops. ' : '';
  return `Bus suggestion from the ${snapshotDate} route snapshot. Check departures. ${rideExplanation}${walkingExplanation} Waiting time is extra.`;
}

function itinerarySteps(result) {
  if (result.mode !== 'transit')
    return result.legs.flatMap(leg =>
      leg.steps.map(step => stepElement(roadInstruction(step), step.distance > 0 ? formatRouteDistance(step.distance) : ''))
    );
  return result.legs
    .filter(leg => leg.kind === 'bus' || leg.distance >= minimumWalkingLegMetres)
    .map(leg => {
      if (leg.kind === 'bus')
        return stepElement(`${leg.name}: ${leg.from} → ${leg.to}`, `${leg.stopCount} stops · ~${formatDuration(leg.duration)}`);
      return stepElement(leg.name, `~${formatRouteDistance(leg.distance)} · ${formatDuration(leg.duration)}`);
    });
}

function routeTitle({mode, duration, distance}) {
  if (mode === 'transit') return `~${formatDuration(duration)} + waiting · ${formatRouteDistance(distance)}`;
  return `${formatDuration(duration)} · ${formatRouteDistance(distance)}`;
}

const lineProperties = ({kind, approximate, colour}) => ({kind, approximate, ...(colour ? {colour} : {})});

function lineFeatures(properties, coordinates) {
  if (coordinates.length < 2) return [];
  return [{type: 'Feature', geometry: {type: 'LineString', coordinates}, properties}];
}

// A bus leg also marks where to get on and off, because its line passes stops it does not use.
function busStopFeatures(leg) {
  if (leg.kind !== 'bus') return [];
  return [leg.coordinates[0], leg.coordinates.at(-1)].map(coordinates => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: {...lineProperties(leg), kind: 'bus-stop'}
  }));
}

const routeErrorMessage = error =>
  error.name === 'TimeoutError' ? 'Routing request timed out. Try again.' : error.message;

// Owns route requests and their UI; a generation prevents cancelled results from reaching the map. framePadding returns
// how far the free map area is from each map edge, in pixels, at the moment a route is framed.
export class RoutePlanner {
  constructor(
    map,
    {
      router = new RoadRouter(),
      fetchImpl = (...argumentsList) => fetch(...argumentsList),
      transitView,
      framePadding
    }
  ) {
    Object.assign(this, {map, router, fetchImpl, framePadding});
    this.transitView = transitView ?? (options => loadTransitView({...options, request: fetchImpl}));
    this.mode = 'car';
    this.generation = 0;
    this.endpoints = {};
    // The rendered result; navigation follows exactly this route.
    this.route = null;
    this.isRouteInUse = false;
    this.transitRoutes = null;
    this.stopsByEntityId = null;
    this.installLayers();
    this.registerControls();
  }

  // Route lines stay below endpoint markers in every mode.
  installLayers() {
    this.map.addSource('planned-route', {type: 'geojson', data: emptyCollection()});
    this.map.addLayer(
      {
        id: 'planned-route-casing',
        type: 'line',
        source: 'planned-route',
        filter: isRouteLine,
        layout: {'line-cap': 'round', 'line-join': 'round'},
        paint: {'line-color': '#ffffff', 'line-width': 10, 'line-opacity': 0.9}
      },
      'route-point-circles'
    );
    this.map.addLayer(
      {
        id: 'planned-route-street',
        type: 'line',
        source: 'planned-route',
        filter: ['all', isRouteLine, ['==', ['get', 'approximate'], false]],
        layout: {'line-cap': 'round', 'line-join': 'round'},
        paint: {'line-color': legColour, 'line-width': 6}
      },
      'route-point-circles'
    );
    this.map.addLayer(
      {
        id: 'planned-route-suggestion',
        type: 'line',
        source: 'planned-route',
        filter: ['all', isRouteLine, ['==', ['get', 'approximate'], true]],
        paint: {'line-color': legColour, 'line-width': 4, 'line-dasharray': [2, 1]}
      },
      'route-point-circles'
    );
    this.map.addLayer(
      {
        id: 'planned-route-stops',
        type: 'circle',
        source: 'planned-route',
        filter: ['!', isRouteLine],
        paint: {
          'circle-radius': 6,
          'circle-color': '#ffffff',
          'circle-stroke-color': legColour,
          'circle-stroke-width': 3
        }
      },
      'route-point-circles'
    );
  }

  // Controls read current endpoints and mode, even after an earlier request was cancelled.
  registerControls() {
    for (const button of elementById('route-modes').querySelectorAll('button'))
      button.addEventListener('click', () => {
        this.mode = button.dataset.mode;
        for (const otherButton of elementById('route-modes').querySelectorAll('button'))
          otherButton.setAttribute('aria-pressed', String(otherButton === button));
        this.calculate();
      });
    elementById('route-retry').addEventListener('click', () => this.calculate());
    addEventListener('offline', () => {
      // A route in use is complete in memory, so losing the connection must not take it away.
      if (this.mode !== 'transit' && !this.isRouteInUse) this.invalidate(connectionMessage);
    });
  }

  // The answer of a running request is dropped, however late it comes; the rendered route stays.
  cancelRequest() {
    this.generation++;
    this.controller?.abort();
  }

  // Cancel before clearing the view so late responses cannot restore stale geometry.
  invalidate(message = 'Choose where to go') {
    this.cancelRequest();
    this.route = null;
    this.map.getSource('planned-route').setData(emptyCollection());
    elementById('route-status').textContent = message;
    elementById('route-status').dataset.state = 'idle';
    elementById('route-steps').replaceChildren();
    elementById('start-navigation').hidden = true;
    elementById('route-retry').hidden = true;
    elementById('route-note').textContent = '';
  }

  // The message says which endpoint is missing; a complete pair starts a calculation instead.
  setEndpoints(endpoints, missingEndpointMessage) {
    this.endpoints = structuredClone(endpoints);
    this.invalidate(missingEndpointMessage);
    const hasBothEndpoints = !!endpoints.from && !!endpoints.to;
    for (const button of elementById('route-modes').querySelectorAll('button'))
      button.disabled = !hasBothEndpoints;
    if (hasBothEndpoints) this.calculate();
    else elementById('route-note').textContent = chooseEndpointHint;
  }

  // Calculate only complete, distinct endpoints, then render the current generation.
  async calculate() {
    this.invalidate();
    const {from, to} = this.endpoints;
    if (!from || !to) return;
    if (distanceKilometres(from.coordinates, to.coordinates) < coincidentEndpointKilometres) {
      elementById('route-status').textContent =
        'From and To are at the same point. Choose another destination.';
      return;
    }
    if (this.mode !== 'transit' && !navigator.onLine) {
      elementById('route-status').textContent = connectionMessage;
      return;
    }
    const generation = this.generation;
    const modeName = {transit: 'public transport', car: 'car', walk: 'walking'}[this.mode];
    elementById('route-status').textContent = `Finding ${modeName} route…`;
    elementById('route-status').dataset.state = 'loading';
    try {
      const result = await this.requestRoute(from, to, generation);
      if (generation !== this.generation) return;
      this.render(result);
    } catch (error) {
      if (generation !== this.generation) return;
      elementById('route-status').textContent = routeErrorMessage(error);
      elementById('route-status').dataset.state = 'error';
      elementById('route-retry').hidden = false;
    }
  }

  // Requests a route in the current mode. The caller compares generations before it uses the result.
  requestRoute(from, to, generation) {
    this.controller = new AbortController();
    const {signal} = this.controller;
    if (this.mode === 'transit') return this.calculateTransit(from, to, signal, generation);
    return this.router.route(this.mode, from.coordinates, to.coordinates, signal);
  }

  // Replaces a route in use with one from another start. The old route stays on the map until the new one arrives, and
  // stays in use when the request fails. Returns null on success, a message on failure, and undefined when the request
  // was cancelled or something newer replaced it.
  async replanFrom(from) {
    if (this.mode !== 'transit' && !navigator.onLine) return connectionMessage;
    this.cancelRequest();
    const generation = this.generation;
    try {
      const result = await this.requestRoute(from, this.endpoints.to, generation);
      if (generation !== this.generation) return undefined;
      this.endpoints.from = structuredClone(from);
      this.renderItinerary(result);
      return null;
    } catch (error) {
      return generation === this.generation ? routeErrorMessage(error) : undefined;
    }
  }

  // An obsolete network response may finish, but must never replace the current snapshot or route.
  async calculateTransit(from, to, signal, generation) {
    if (!this.transitRoutes) {
      const {routes, stops} = await this.transitView({signal});
      if (generation !== this.generation) return;
      this.transitRoutes = routes;
      this.stopsByEntityId = indexStopsByEntityId(stops);
    }
    const result = planTransit(this.transitRoutes, this.stopsByEntityId, from.coordinates, to.coordinates);
    if (navigator.onLine) await this.refineWalkingLegs(result, signal, generation);
    result.duration = result.legs.reduce((total, leg) => total + leg.duration, 0);
    result.distance = result.legs.reduce((total, leg) => total + leg.distance, 0);
    return result;
  }

  // A failed foot route retains its explicitly approximate straight link; cancellation still aborts.
  async refineWalkingLegs(result, signal, generation) {
    for (let index = 0; index < result.legs.length; index++) {
      const leg = result.legs[index];
      if (leg.kind !== 'walk' || leg.distance < minimumWalkingLegMetres) continue;
      try {
        const routed = await this.router.route('walk', leg.coordinates[0], leg.coordinates.at(-1), signal);
        if (generation !== this.generation) return;
        result.legs[index] = {...leg, ...routed.legs[0], name: leg.name};
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
  }

  // Call only for the current request with complete endpoints; replace the itinerary and frame its geometry.
  render(result) {
    this.renderItinerary(result);
    this.frameRoute(result);
  }

  // Shows a result without moving the camera, which navigation controls while a route is in use.
  renderItinerary(result) {
    this.route = result;
    elementById('route-status').textContent = routeTitle(result);
    elementById('route-status').dataset.state = 'ready';
    elementById('route-note').textContent = routeNote(result);
    elementById('route-steps').replaceChildren(...itinerarySteps(result));
    elementById('start-navigation').hidden = false;
    this.renderGeometry(result);
  }

  // Returns the rendered route as navigation follows it: one path with every action placed along it.
  guidance() {
    return routeGuidance(this.route, this.endpoints.to);
  }

  // Each leg carries its approximation flag so rendering never implies a mapped road where there is none. Features are
  // drawn in this order, so on a street the route uses twice the part still ahead covers the grey one.
  renderGeometry(result, passedMetres = 0) {
    const {passedCoordinates, remainingLegCoordinates} = splitRoute(result, passedMetres);
    const passedPart = {kind: 'passed', approximate: false, colour: passedColour};
    const features = [
      ...lineFeatures(passedPart, passedCoordinates),
      ...result.legs.flatMap((leg, legIndex) => lineFeatures(lineProperties(leg), remainingLegCoordinates[legIndex])),
      ...result.legs.flatMap(busStopFeatures)
    ];
    this.map.getSource('planned-route').setData({type: 'FeatureCollection', features});
  }

  // Greys out the part of a followed route that lies behind the person.
  showPassedPart(passedMetres) {
    this.renderGeometry(this.route, passedMetres);
  }

  // Include selected endpoints even when the provider snapped its path to a nearby street. The orientation is only given
  // to leave a tilted or turned map; otherwise the person's own stays, which MapLibre would reset to north.
  frameRoute(result = this.route, orientation = {}) {
    const points = [
      ...result.legs.flatMap((leg) => leg.coordinates),
      this.endpoints.from.coordinates,
      this.endpoints.to.coordinates
    ];
    const bounds = points.reduce(
      (bounds, point) => [
        [Math.min(bounds[0][0], point[0]), Math.min(bounds[0][1], point[1])],
        [Math.max(bounds[1][0], point[0]), Math.max(bounds[1][1], point[1])]
      ],
      [
        [180, 90],
        [-180, -90]
      ]
    );
    this.map.resize();
    this.map.fitBounds(bounds, {
      bearing: this.map.getBearing(),
      ...orientation,
      padding: this.framePadding(),
      maxZoom: 17,
      duration: isReducedMotionPreferred() ? 0 : routeCameraDurationMilliseconds
    });
  }
}
