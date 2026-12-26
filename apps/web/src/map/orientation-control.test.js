import test from 'node:test';
import assert from 'node:assert/strict';
import {orientationLabel} from './orientation-control.js';

test('the orientation label names the direction on top and what pressing does', () => {
  const cases = [
    [{bearing: 0}, 'Map orientation. North is up'],
    [{bearing: -90}, 'Map orientation. West is up. Turn north up'],
    [{bearing: 359}, 'Map orientation. North is up. Turn north up'],
    [{bearing: 0, pitch: 40}, 'Map orientation. North is up. Lay the map flat'],
    [{bearing: 0, isNorthUpHeld: true}, 'Map orientation. North is up. Turn the map back'],
    [{bearing: 45, isTurningWithPerson: true}, 'Map orientation. North-east is up. Keep north up'],
    [{bearing: 0, isTurningWithPerson: true}, 'Map orientation. North is up. Keep north up'],
    [{bearing: 0, isTurningWithPerson: true, isNorthUpHeld: true}, 'Map orientation. North is up. Turn the map with me']
  ];
  for (const [orientation, label] of cases) assert.equal(orientationLabel({pitch: 0, ...orientation}), label);
});
