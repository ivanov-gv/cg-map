// Turns the road provider's manoeuvres into sentences a person can follow. Pure: no DOM, storage or network.

const turnPhrases = {
  uturn: 'make a U-turn',
  'sharp right': 'turn sharp right',
  right: 'turn right',
  'slight right': 'bear right',
  straight: 'continue straight',
  'slight left': 'bear left',
  left: 'turn left',
  'sharp left': 'turn sharp left'
};

const capitalized = sentence => sentence[0].toUpperCase() + sentence.slice(1);

// A fork or a merge only needs a side, however sharp the provider calls it.
function sideOf(modifier) {
  if (modifier?.includes('left')) return ' left';
  if (modifier?.includes('right')) return ' right';
  return '';
}

export function roadInstruction({type, modifier, exit, street}) {
  const onto = street ? ` onto ${street}` : '';
  const turn = (turnPhrases[modifier] ?? 'continue') + onto;
  switch (type) {
    case 'depart':
      return street ? `Start on ${street}` : 'Start on the route';
    case 'arrive':
      return 'Arrive at your destination';
    case 'roundabout':
    case 'rotary':
      return `At the roundabout, take ${exit ? `exit ${exit}` : 'your exit'}${onto}`;
    case 'exit roundabout':
    case 'exit rotary':
      return `Leave the roundabout${onto}`;
    case 'fork':
      return `Keep${sideOf(modifier) || ' straight'} at the fork${onto}`;
    case 'merge':
      return `Merge${sideOf(modifier)}${onto}`;
    case 'on ramp':
      return `Take the ramp${onto}`;
    case 'off ramp':
      return `Take the exit${onto}`;
    case 'end of road':
      return `At the end of the road, ${turn}`;
    default:
      return capitalized(turn);
  }
}
