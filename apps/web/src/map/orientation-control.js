import {isNorthUpAndFlat} from '../shared/core.js';

// The orientation button: its needle always points north. A press turns the map north up, and the next one turns it
// back. Its label names what a press does, so it has no aria-pressed: a label that changes would contradict it.
const compassNames = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
const compassSectorDegrees = 360 / compassNames.length;

// MapLibre reports bearings from -180 to 180; the label needs the direction at the top of the screen.
export function orientationLabel({bearing, pitch, isNorthUpHeld, isThirdPerson}) {
  const positiveBearing = (bearing + 360) % 360;
  const direction = compassNames[Math.round(positiveBearing / compassSectorDegrees) % compassNames.length];
  const action = pressAction({bearing, pitch, isNorthUpHeld, isThirdPerson});
  return `Map orientation. ${direction} is up${action && `. ${action}`}`;
}

function pressAction({bearing, pitch, isNorthUpHeld, isThirdPerson}) {
  if (isNorthUpHeld) return isThirdPerson ? 'Turn the map with me' : 'Turn the map back';
  if (isThirdPerson) return 'Keep north up';
  if (isNorthUpAndFlat({bearing, pitch})) return '';
  const isOnlyTilted = isNorthUpAndFlat({bearing, pitch: 0});
  return isOnlyTilted ? 'Lay the map flat' : 'Turn north up';
}

// readState returns whether the button holds the map north up and whether the third-person view is on.
export function installOrientationControl(map, {elementById, onPress, readState}) {
  const render = () => {
    const bearing = map.getBearing();
    const {isNorthUpHeld, isThirdPerson} = readState();
    elementById('orientation-badge').dataset.northUpHeld = String(isNorthUpHeld);
    elementById('orientation-needle').style.transform = `rotate(${-bearing}deg)`;
    elementById('orientation-action').setAttribute(
      'aria-label',
      orientationLabel({bearing, pitch: map.getPitch(), isNorthUpHeld, isThirdPerson})
    );
  };
  map.addControl(
    {
      onAdd() {
        const control = elementById('orientation-badge');
        control.classList.add('maplibregl-ctrl', 'maplibregl-ctrl-group');
        return control;
      },
      onRemove() {
        elementById('orientation-badge')?.remove();
      }
    },
    'bottom-right'
  );
  elementById('orientation-action').addEventListener('click', onPress);
  for (const eventType of ['rotate', 'pitch']) map.on(eventType, render);
  render();
  return {render};
}
