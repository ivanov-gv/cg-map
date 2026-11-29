import {checkVersion5Layer} from '../v5/checks.mjs';

export {validateV5Layer} from '../v5/checks.mjs';

// A seeder keeps every produced fact. A shared-rule failure is recorded in the seed report; the checks CLI stays the
// gate that decides whether a version-5 file set is publishable.
export function auditVersion5Layer(filename, collection, contractsDirectory, options = {}) {
  const problems = checkVersion5Layer(filename, collection, contractsDirectory, options);
  return {
    status: problems.length ? 'problems' : 'passed',
    rules: problems,
    problems: problems.map(message => ({filename, message}))
  };
}
