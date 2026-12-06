import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertDirectoriesDoNotOverlap, replaceDirectory} from '../tools/staged-directory.mjs';

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'map-data-staged-directory-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

test('rejects a symlink alias to the input before replacing the actual input', t => {
  const directory = temporaryDirectory(t);
  const inputDirectory = path.join(directory, 'input');
  fs.mkdirSync(inputDirectory);
  const inputFile = path.join(inputDirectory, 'source.txt');
  fs.writeFileSync(inputFile, 'preserved input');

  const inputAlias = path.join(directory, 'input-alias');
  fs.symlinkSync(inputDirectory, inputAlias, 'dir');
  let writeStarted = false;

  assert.throws(() => {
    assertDirectoriesDoNotOverlap(inputAlias, inputDirectory, 'Test assembly');
    replaceDirectory(inputDirectory, stagedDirectory => {
      writeStarted = true;
      fs.writeFileSync(path.join(stagedDirectory, 'replacement.txt'), 'replacement');
    });
  }, /input and output directories must not overlap/);

  assert.equal(writeStarted, false);
  assert.equal(fs.lstatSync(inputAlias).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(inputDirectory), ['source.txt']);
  assert.equal(fs.readFileSync(inputFile, 'utf8'), 'preserved input');
});

test('rejects ancestor and descendant aliases, including a missing output below a symlink', t => {
  const directory = temporaryDirectory(t);
  const actualRoot = path.join(directory, 'actual-root');
  const inputDirectory = path.join(actualRoot, 'source');
  fs.mkdirSync(inputDirectory, {recursive: true});
  const inputFile = path.join(inputDirectory, 'source.txt');
  fs.writeFileSync(inputFile, 'preserved input');

  const rootAlias = path.join(directory, 'root-alias');
  fs.symlinkSync(actualRoot, rootAlias, 'dir');
  const outputDirectory = path.join(rootAlias, 'source', 'assembled');
  let writeStarted = false;

  assert.throws(() => {
    assertDirectoriesDoNotOverlap(inputDirectory, outputDirectory, 'Test assembly');
    replaceDirectory(outputDirectory, stagedDirectory => {
      writeStarted = true;
      fs.writeFileSync(path.join(stagedDirectory, 'replacement.txt'), 'replacement');
    });
  }, /input and output directories must not overlap/);

  assert.equal(writeStarted, false);
  assert.equal(fs.existsSync(outputDirectory), false);
  assert.deepEqual(fs.readdirSync(inputDirectory), ['source.txt']);
  assert.equal(fs.readFileSync(inputFile, 'utf8'), 'preserved input');
  assert.throws(
    () => assertDirectoriesDoNotOverlap(rootAlias, inputDirectory, 'Test assembly'),
    /input and output directories must not overlap/
  );
  assert.throws(
    () => assertDirectoriesDoNotOverlap(inputDirectory, rootAlias, 'Test assembly'),
    /input and output directories must not overlap/
  );
});