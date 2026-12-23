// The orientation button: its needle always points north, and pressing it asks the app to turn the map. Its label names
// what a press does, so it has no pressed state: a label that changes and aria-pressed would contradict each other.
const compassNames = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
const compassSectorDegrees = 360 / compassNames.length;
const levelToleranceDegrees = 0.5;

// MapLibre reports bearings from -180 to 180; the label needs the direction at the top of the screen.
export function orientationLabel({bearing, isTurningWithPerson}) {
  const positiveBearing = (bearing + 360) % 360;
  const direction = compassNames[Math.round(positiveBearing / compassSectorDegrees) % compassNames.length];
  const action = isTurningWithPerson === undefined
    ? 'Turn north up'
    : isTurningWithPerson
      ? 'Keep north up'
      : 'Turn the map with me';
  const isNorthUp = Math.abs(bearing) < levelToleranceDegrees;
  const needsNoAction = isNorthUp && isTurningWithPerson === undefined;
  return `Map orientation. ${direction} is up${needsNoAction ? '' : `. ${action}`}`;
}

// While navigating, isTurningWithPerson tells which of the two camera modes is on; otherwise it is undefined.
export function installOrientationControl(map, {elementById, onPress, isTurningWithPerson}) {
  const render = () => {
    const bearing = map.getBearing();
    elementById('orientation-needle').style.transform = `rotate(${-bearing}deg)`;
    elementById('orientation-action').setAttribute(
      'aria-label',
      orientationLabel({bearing, isTurningWithPerson: isTurningWithPerson()})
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
  map.on('rotate', render);
  render();
  return {render};
}
