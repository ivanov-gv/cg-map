import fs from 'node:fs';
import path from 'node:path';

function isWithinDirectory(relativePath) {
  return relativePath === '' || (
    relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath)
  );
}

// Keeps staged outputs outside the validated input directories they consume.
export function assertDirectoriesDoNotOverlap(firstDirectory, secondDirectory, context) {
  const firstPath = path.resolve(firstDirectory);
  const secondPath = path.resolve(secondDirectory);
  const firstIsInsideSecond = isWithinDirectory(path.relative(secondPath, firstPath));
  const secondIsInsideFirst = isWithinDirectory(path.relative(firstPath, secondPath));
  if (firstIsInsideSecond || secondIsInsideFirst) {
    throw new Error(`${context}: input and output directories must not overlap`);
  }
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