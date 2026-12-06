import fs from 'node:fs';
import path from 'node:path';

function isWithinDirectory(relativePath) {
  return relativePath === '' || (
    relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath)
  );
}

// Resolves the nearest existing ancestor so missing outputs below symlinked parents use their real location.
function canonicalFilesystemPath(directory) {
  let currentPath = path.resolve(directory);
  const missingSegments = [];

  while (true) {
    try {
      const realPath = fs.realpathSync(currentPath);
      return path.join(realPath, ...missingSegments.reverse());
    } catch (error) {
      const isMissingPath = error.code === 'ENOENT' || error.code === 'ENOTDIR';
      if (!isMissingPath) throw error;

      try {
        fs.lstatSync(currentPath);
      } catch (statError) {
        const isStatPathMissing = statError.code === 'ENOENT' || statError.code === 'ENOTDIR';
        if (!isStatPathMissing) throw statError;

        const parentPath = path.dirname(currentPath);
        if (parentPath === currentPath) throw error;

        missingSegments.push(path.basename(currentPath));
        currentPath = parentPath;
        continue;
      }

      throw error;
    }
  }
}

// Keeps staged outputs outside the validated input directories they consume.
export function assertDirectoriesDoNotOverlap(firstDirectory, secondDirectory, context) {
  const firstPath = canonicalFilesystemPath(firstDirectory);
  const secondPath = canonicalFilesystemPath(secondDirectory);
  const firstIsInsideSecond = isWithinDirectory(path.relative(secondPath, firstPath));
  const secondIsInsideFirst = isWithinDirectory(path.relative(firstPath, secondPath));
  if (firstIsInsideSecond || secondIsInsideFirst) {
    throw new Error(`${context}: input and output directories must not overlap`);
  }
}

// Through a staged file and a rename, like the forward path: a plain write truncates first, so running out of disk in the
// middle of a restore would destroy the file. If this throws, the file still has its previous content.
function restoreFile(file, bytes) {
  if (!bytes) {
    fs.rmSync(file, {force: true});
    return;
  }
  const restoringPath = `${file}.restoring-${process.pid}`;
  try {
    fs.writeFileSync(restoringPath, bytes);
    fs.renameSync(restoringPath, file);
  } finally {
    fs.rmSync(restoringPath, {force: true});
  }
}

// Keeps going past a failure, because every other file still needs restoring. Returns a sentence naming what failed.
function restoreOriginals(originals) {
  const unrestoredFiles = [];
  for (const [file, bytes] of originals) {
    try {
      restoreFile(file, bytes);
    } catch {
      unrestoredFiles.push(file);
    }
  }
  return unrestoredFiles.length > 0 ? ` Could not restore: ${unrestoredFiles.join(', ')}.` : '';
}

// Says whether the reviewed files are as they were, which a caller that goes on must know.
function refusedWith(message, cause, restoreNote) {
  return Object.assign(new Error(message, {cause}), {hasUnrestoredFiles: restoreNote !== ''});
}

// Every target's bytes are written beside it first, so a failed write touches no reviewed file, which matters most on a
// full disk. A failed rename restores only the files already replaced. Returns a function that restores them all and
// reports what it could not.
export function writeStaged(root, writes) {
  const stagedPath = relative => `${path.join(root, relative)}.staged-${process.pid}`;
  const originals = writes.map(([relative]) => {
    const file = path.join(root, relative);
    return [file, fs.existsSync(file) ? fs.readFileSync(file) : null];
  });
  let replacedCount = 0;
  try {
    for (const [relative, bytes] of writes) fs.writeFileSync(stagedPath(relative), bytes);
    for (const [relative] of writes) {
      fs.renameSync(stagedPath(relative), path.join(root, relative));
      replacedCount += 1;
    }
  } catch (error) {
    const restoreNote = restoreOriginals(originals.slice(0, replacedCount));
    throw refusedWith(`Changeset not applied: ${error.message}.${restoreNote}`, error, restoreNote);
  } finally {
    for (const [relative] of writes) fs.rmSync(stagedPath(relative), {force: true});
  }
  return () => restoreOriginals(originals);
}

// Replaces a directory only after its full staged contents are ready, restoring the old output if installation fails.
export function replaceDirectory(directory, writeStagedDirectory) {
  const targetDirectory = path.resolve(directory);
  const parentDirectory = path.dirname(targetDirectory);
  fs.mkdirSync(parentDirectory, {recursive: true});

  const stagingRoot = fs.mkdtempSync(path.join(parentDirectory, '.map-data-staging-'));
  const stagedDirectory = path.join(stagingRoot, 'next');
  const previousDirectory = path.join(stagingRoot, 'previous');
  let keepPreviousDirectory = false;

  try {
    fs.mkdirSync(stagedDirectory);
    writeStagedDirectory(stagedDirectory);

    const hasPreviousDirectory = fs.existsSync(targetDirectory);
    if (hasPreviousDirectory) {
      if (!fs.statSync(targetDirectory).isDirectory()) {
        throw new Error(`Output path is not a directory: ${targetDirectory}`);
      }
      fs.renameSync(targetDirectory, previousDirectory);
    }

    try {
      fs.renameSync(stagedDirectory, targetDirectory);
    } catch (error) {
      if (!hasPreviousDirectory) throw error;

      try {
        fs.renameSync(previousDirectory, targetDirectory);
      } catch (restoreError) {
        keepPreviousDirectory = true;
        throw new AggregateError(
          [error, restoreError],
          `Could not replace ${targetDirectory}; previous output remains at ${previousDirectory}`,
          {cause: restoreError}
        );
      }
      throw error;
    }
  } finally {
    if (!keepPreviousDirectory) fs.rmSync(stagingRoot, {recursive: true, force: true});
  }
}