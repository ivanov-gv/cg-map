// The roads seeder and the version-5 file checker use the same roads rules. This name keeps the seeder's call site
// readable while the implementation lives with the other pending file checks.
export {validateVersion5Roads as validateSeededRoads} from '../v5/roads-checks.mjs';
