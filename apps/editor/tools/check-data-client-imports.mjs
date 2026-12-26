import fileSystem from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parse} from 'espree';

const sourceDirectories = ['src', 'tools', 'tests', 'e2e'];
const standaloneSources = ['eslint.config.mjs', 'playwright.config.mjs'];
const sourceFilePattern = /\.(?:js|mjs)$/;

// Returns JavaScript files under a directory, including its nested source folders.
function sourceFiles(directory) {
  if (!fileSystem.existsSync(directory)) return [];

  return fileSystem.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(filename);
    return entry.isFile() && sourceFilePattern.test(entry.name) ? [filename] : [];
  });
}

function parseModule(filename) {
  return parse(fileSystem.readFileSync(filename, 'utf8'), {ecmaVersion: 'latest', sourceType: 'module', loc: true});
}

function declarationNames(declaration) {
  if (declaration?.id?.name) return [declaration.id.name];
  if (declaration?.type !== 'VariableDeclaration') return [];
  return declaration.declarations
    .filter(variable => variable.id.type === 'Identifier')
    .map(variable => variable.id.name);
}

function exportedNames(filename) {
  const names = new Set();
  for (const statement of parseModule(filename).body) {
    if (statement.type === 'ExportDefaultDeclaration') names.add('default');
    if (statement.type !== 'ExportNamedDeclaration') continue;

    for (const name of declarationNames(statement.declaration)) names.add(name);
    for (const specifier of statement.specifiers) names.add(specifier.exported.name);
  }
  return names;
}

function clientModulePath(importer, specifier, clientDirectory) {
  if (!specifier.startsWith('.')) return null;
  const filename = path.resolve(path.dirname(importer), specifier);
  return filename.startsWith(`${clientDirectory}${path.sep}`) ? filename : null;
}

function importErrorsInFile(importer, applicationRoot, clientDirectory) {
  const errors = [];
  for (const statement of parseModule(importer).body) {
    if (statement.type !== 'ImportDeclaration') continue;
    const importedModule = clientModulePath(importer, statement.source.value, clientDirectory);
    if (!importedModule) continue;

    const exports = exportedNames(importedModule);
    for (const specifier of statement.specifiers) {
      const importedName = specifier.type === 'ImportDefaultSpecifier' ? 'default' : specifier.imported?.name;
      if (!importedName || exports.has(importedName)) continue;

      const {line, column} = specifier.loc.start;
      const importerName = path.relative(applicationRoot, importer).split(path.sep).join('/');
      const moduleName = path.relative(applicationRoot, importedModule).split(path.sep).join('/');
      errors.push(`${importerName}:${line}:${column + 1}: "${importedName}" is not exported by "${moduleName}"`);
    }
  }
  return errors;
}

// Returns named data-client imports that the referenced module does not export.
export function checkDataClientImports(applicationRoot) {
  const clientDirectory = path.resolve(applicationRoot, 'src/data-client');
  const sourceDirectoriesPaths = sourceDirectories.map(directory => path.join(applicationRoot, directory));
  const standaloneSourcePaths = standaloneSources.map(filename => path.join(applicationRoot, filename));
  const files = [...sourceDirectoriesPaths.flatMap(sourceFiles), ...standaloneSourcePaths.filter(fileSystem.existsSync)];
  return files.flatMap(importer => importErrorsInFile(importer, applicationRoot, clientDirectory));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const applicationRoot = fileURLToPath(new URL('../', import.meta.url));
  const errors = checkDataClientImports(applicationRoot);
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  }
}