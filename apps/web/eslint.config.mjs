import globals from 'globals';
import {
  appFunctionRules,
  appReadabilityRules,
  commonRules,
  pureModuleRules,
  recommended,
  webRuntimeImportRules
} from '../../platform/eslint-rules.mjs';

const runtimeFiles = ['src/**/*.js'];
const sourceTestFiles = ['src/**/*.test.js'];
const toolFiles = ['tools/**/*.js', 'tools/**/*.mjs'];
const nodeFiles = [...toolFiles, ...sourceTestFiles, 'tests/**/*.js', 'tests/**/*.mjs', '*.mjs'];
// Root parity: the service worker keeps its own globals and a script source type.
const serviceWorkerFile = 'src/sw.js';
// These modules stay free of browser, storage and network globals.
const pureModules = [
  'src/shared/core.js',
  'src/transport/data-mode.js',
  'src/shared/status-messages.js',
  'src/transport/live-vehicles.js',
  'src/transport/transit-lines.js'
];
// ADR 0043: a long linear test scenario does not need the production function budget.
const testFiles = [...sourceTestFiles, 'tests/**/*.test.js'];

export default [
  {ignores: ['node_modules/**', 'dist/**', '.build/**']},
  recommended,
  {files: runtimeFiles, languageOptions: {globals: {...globals.browser, maplibregl: 'readonly', pmtiles: 'readonly'}}},
  {files: [serviceWorkerFile], languageOptions: {sourceType: 'script', globals: globals.serviceworker}},
  {files: nodeFiles, languageOptions: {globals: {...globals.node, ...globals.browser}}},
  {files: ['**/*.js', '**/*.mjs'], rules: {...commonRules, ...appReadabilityRules}},
  {
    files: runtimeFiles,
    ignores: ['src/data-client/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {selector: 'Literal[value=/^data\\//]', message: 'Runtime data files are accessed through src/data-client.'},
        {
          selector: 'TemplateLiteral > TemplateElement[value.raw=/^data\\//]',
          message: 'Runtime data files are accessed through src/data-client.'
        },
        {
          selector:
            "MemberExpression[object.type='MemberExpression'][object.object.name='hit'][object.property.name='properties'][property.name=/^(entityId|streetEntityId|riverEntityId|activeIds)$/]",
          message: 'Canonical hit identities are resolved by map-core listingsAtHits().'
        },
        {
          selector:
            "MemberExpression[object.type='MemberExpression'][object.object.name='hit'][object.property.name='properties'][computed=true][property.value=/^(entityId|streetEntityId|riverEntityId|activeIds)$/]",
          message: 'Canonical hit identities are resolved by map-core listingsAtHits().'
        }
      ]
    }
  },
  {files: [...runtimeFiles, ...toolFiles], ignores: sourceTestFiles, rules: appFunctionRules},
  {files: runtimeFiles, ignores: sourceTestFiles, rules: webRuntimeImportRules},
  {files: pureModules, rules: pureModuleRules},
  {files: testFiles, rules: {'max-lines-per-function': 'off'}}
];
