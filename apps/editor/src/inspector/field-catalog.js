import {lineColours} from './usual-values.js';

// What each property is called in a form, and its values in plain words. Attributes come from the layer rules; the
// catalog only names them.
const fieldLabels = {
  name: 'Name',
  'name:en': 'Name in English',
  'name:sr-Latn': 'Name in Latin script',
  kind: 'Kind',
  'addr:streetEntityId': 'Street',
  'addr:housenumber': 'House number',
  'addr:city': 'Town in the address',
  'addr:postcode': 'Postcode',
  'addr:flats': 'Flats',
  'addr:floor': 'Floor in the address',
  nohousenumber: 'Building has no number',
  building: 'Building type',
  'building:levels': 'Levels',
  'building:material': 'Material',
  start_date: 'Year built',
  'roof:levels': 'Roof levels',
  labelBearing: 'Turn of the number',
  visibilityOverride: 'Shown from',
  entrance: 'Type',
  opens_onto: 'Opens onto',
  wheelchair: 'Step-free',
  ref: 'Number',
  level: 'Level',
  door: 'Door',
  amenity: 'What it is',
  shop: 'Shop',
  tourism: 'Sight or lodging',
  historic: 'Historic place',
  craft: 'Craft',
  office: 'Office',
  healthcare: 'Health care',
  man_made: 'Structure',
  leisure: 'Leisure',
  phone: 'Phone',
  website: 'Website',
  email: 'E-mail',
  opening_hours: 'Opening hours',
  cuisine: 'Cuisine',
  wikidata: 'Wikidata',
  wikipedia: 'Wikipedia',
  maxspeed: 'Speed limit',
  oneway: 'Direction',
  motor_vehicle: 'Cars',
  foot: 'Pedestrians',
  bicycle: 'Bicycles',
  access: 'Access',
  surface: 'Surface',
  lit: 'Street light',
  smoothness: 'Smoothness',
  sac_scale: 'Hiking difficulty',
  bridge: 'Bridge',
  tunnel: 'Tunnel',
  layer: 'Layer',
  junction: 'Junction',
  junctionKind: 'Kind',
  traffic_signals: 'Traffic lights',
  streetEntityId: 'Street',
  settlementEntityId: 'Town',
  bridgeEntityId: 'Bridge outline',
  pathClass: 'Path class',
  'parking:left': 'Parking on the left',
  'parking:right': 'Parking on the right',
  'parking:both': 'Parking on both sides',
  'parking:lane:left': 'Parking lane on the left',
  'parking:lane:right': 'Parking lane on the right',
  'parking:lane:both': 'Parking lanes on both sides',
  destination: 'A place to go to',
  intermittent: 'Dry part of the year',
  riverEntityId: 'River',
  elevation: 'Height',
  ele: 'Elevation',
  height: 'Drop',
  width: 'Width of the wall',
  bank: 'Bank of the river',
  place: 'Type',
  population: 'People',
  'ISO3166-2': 'Country code',
  admin_level: 'Administrative level',
  number: 'Number',
  headsign: 'Goes to',
  network: 'Network',
  colour: 'Colour',
  gauge: 'Gauge',
  osmTag: 'Type'
};

const accessLabels = {yes: 'Allowed', no: 'Not allowed', designated: 'Meant for it', use_sidepath: 'Only beside the road'};

const valueLabels = {
  wheelchair: {yes: 'No steps or a ramp', limited: 'Partly', no: 'Steps'},
  bank: {left: 'Left', right: 'Right'},
  network: {bus: 'Bus', intercity: 'Intercity'},
  opens_onto: {street: 'Street', courtyard: 'Courtyard', passage: 'Passage', parking: 'Parking'},
  junctionKind: {traffic_signals: 'Traffic lights', stop: 'Stop sign', give_way: 'Give way sign'},
  visibilityOverride: {
    1: 'Landmark · city view',
    2: 'District view',
    3: 'Neighbourhood view',
    4: 'Street level',
    5: 'Close up'
  },
  oneway: {yes: 'One way, as drawn', '-1': 'One way, against the drawing', no: 'Both ways', reversible: 'Changes by time'},
  crossing: {uncontrolled: 'Marked, without lights', traffic_signals: 'With lights'},
  maxspeed: {walk: 'Walking speed', none: 'No limit'},
  layer: {0: '0 · on the ground'},
  junction: {circular: 'Circular, without priority', roundabout: 'Roundabout'},
  access: accessLabels,
  motor_vehicle: accessLabels,
  foot: accessLabels,
  bicycle: accessLabels,
  colour: lineColours,
  osmTag: {
    'leisure=nature_reserve': 'Nature reserve',
    'boundary=national_park': 'National park',
    'boundary=protected_area': 'Protected area'
  },
  bridge: {yes: 'Bridge', no: 'No bridge'},
  tunnel: {yes: 'Tunnel', no: 'No tunnel'}
};

const capitalized = text => text.charAt(0).toUpperCase() + text.slice(1);
const inWords = text => capitalized(String(text).replaceAll('_', ' '));

export const fieldLabel = name => fieldLabels[name] ?? inWords(name);

// What an optional field means while nothing is chosen.
const noValueLabels = {visibilityOverride: '— decided by the map', colour: '— the colour of its network'};
export const noValueLabel = name => noValueLabels[name] ?? '— not recorded';

export const valueLabel = (name, value) => valueLabels[name]?.[value] ?? inWords(value);

// Names of facts a form shows beside the editable ones, such as the stop ID from the transport import.
export const fieldUnits = {elevation: 'm', ele: 'm', maxspeed: 'km/h'};
