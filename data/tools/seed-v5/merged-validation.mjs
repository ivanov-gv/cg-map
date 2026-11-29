// The four merged seeders and the version-5 file checker use one layer validator. This wrapper keeps the seeders'
// options while the implementation lives with the other pending file checks.
import {validateV5Layer as validateVersion5Layer} from '../v5/checks.mjs';

export const validateV5Layer = validateVersion5Layer;
