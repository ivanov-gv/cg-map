// The editing rules as the app reads them, projected from the exact contracts version that this app pins.
import {bundleVersion, sourceFiles} from '../src/source-data/source-bundle.js';
import {readEditingRules} from '../tools/data-client/pinned-editing-rules.mjs';
import {pinnedContractsRoot} from './pinned-contracts.mjs';

const manifest = {version: bundleVersion, layers: sourceFiles.map(filename => ({filename}))};

export const pinnedRules = readEditingRules(manifest, pinnedContractsRoot);
