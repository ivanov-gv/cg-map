import test from 'node:test';
import assert from 'node:assert/strict';
import {roadInstruction} from './route-instructions.js';

test('provider manoeuvres read as instructions, with or without a street name', () => {
  const cases = [
    [{type: 'depart', street: 'Main Road'}, 'Start on Main Road'],
    [{type: 'depart', street: ''}, 'Start on the route'],
    [{type: 'turn', modifier: 'slight left', street: 'Main Road'}, 'Bear left onto Main Road'],
    [{type: 'end of road', modifier: 'right', street: ''}, 'At the end of the road, turn right'],
    [{type: 'roundabout', modifier: 'right', exit: 2, street: 'Main Road'}, 'At the roundabout, take exit 2 onto Main Road'],
    [{type: 'rotary', exit: null, street: ''}, 'At the roundabout, take your exit'],
    [{type: 'fork', modifier: 'sharp right', street: ''}, 'Keep right at the fork'],
    [{type: 'arrive', modifier: 'left', street: 'Main Road'}, 'Arrive at your destination']
  ];
  for (const [step, instruction] of cases) assert.equal(roadInstruction(step), instruction);
});

test('an unknown manoeuvre still tells the person to continue', () => {
  assert.equal(roadInstruction({type: 'new kind', modifier: 'unheard of', street: 'Main Road'}), 'Continue onto Main Road');
});
