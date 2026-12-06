import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertDirectoriesDoNotOverlap, replaceDirectory, writeStaged} from '../tools/staged-directory.mjs';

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

test('stages writes and can restore the reviewed files', t => {
  const directory = temporaryDirectory(t);
  const existingFile = path.join(directory, 'existing.txt');
  const addedFile = path.join(directory, 'added.txt');
  fs.writeFileSync(existingFile, 'before');

  const restore = writeStaged(directory, [
    ['existing.txt', Buffer.from('after')],
    ['added.txt', Buffer.from('added')]
  ]);

  assert.equal(fs.readFileSync(existingFile, 'utf8'), 'after');
  assert.equal(fs.readFileSync(addedFile, 'utf8'), 'added');
  assert.equal(restore(), '');
  assert.equal(fs.readFileSync(existingFile, 'utf8'), 'before');
  assert.equal(fs.existsSync(addedFile), false);
});

test('restores replaced files when a later staged rename fails', t => {
  const directory = temporaryDirectory(t);
  const existingFile = path.join(directory, 'existing.txt');
  const blockedFile = path.join(directory, 'blocked.txt');
  fs.writeFileSync(existingFile, 'before');
  const renameSync = fs.renameSync;
  fs.renameSync = (sourcePath, targetPath) => {
    if (sourcePath.endsWith(`.staged-${process.pid}`) && targetPath === blockedFile) {
      throw new Error('injected rename failure');
    }
    return renameSync(sourcePath, targetPath);
  };
  try {
    assert.throws(
      () => writeStaged(directory, [
        ['existing.txt', Buffer.from('after')],
        ['blocked.txt', Buffer.from('not written')]
      ]),
      error => {
        assert.match(error.message, /Changeset not applied: injected rename failure/);
        assert.equal(error.hasUnrestoredFiles, false);
        return true;
      }
    );
  } finally {
    fs.renameSync = renameSync;
  }

  assert.equal(fs.readFileSync(existingFile, 'utf8'), 'before');
  assert.deepEqual(fs.readdirSync(directory), ['existing.txt']);
});