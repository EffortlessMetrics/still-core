import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

function needsRecovery(error) {
  return typeof error?.recoveryLayout === 'string' ||
    typeof error?.recoveryHeader === 'string' ||
    (error instanceof AggregateError && error.errors.some(needsRecovery));
}

// Both the component staging directory and its enclosing verifier must keep
// the same recovery files. Preserve the original failure if cleanup also fails.
export async function withVerificationDirectory(prefix, verify) {
  const directory = await mkdtemp(prefix);
  let result;
  try {
    result = await verify(directory);
  } catch (error) {
    if (!needsRecovery(error)) {
      try { await rm(directory, { recursive: true, force: true }); }
      catch (cleanup) { throw new AggregateError([error, cleanup], 'Verification and cleanup failed'); }
    }
    throw error;
  }
  await rm(directory, { recursive: true, force: true });
  return result;
}

// Stage every file on the installed filesystem before touching either component.
// Each rename replaces a complete file. A second rename can still fail, so track
// exactly which files need restoring and attempt every restore independently.
export async function withReferenceComponents(src, components, reference, rebuild) {
  return withVerificationDirectory(path.join(src, '.still-reference-'), async directory => {
    const staged = [];
    for (const { name, production, historical } of components) {
      const file = path.join(src, name + '.astro');
      const backup = path.join(directory, 'production-' + name + '.astro');
      const replacement = path.join(directory, 'historical-' + name + '.astro');
      await copyFile(file, backup);
      assert.deepEqual(await readFile(backup), production, 'Complete production ' + name + ' backup');
      await writeFile(replacement, historical);
      assert.deepEqual(await readFile(replacement), historical, 'Complete historical ' + name + ' source');
      staged.push({ name, file, backup, replacement });
    }

    const installed = [];
    const failures = [];
    let result;
    try {
      for (const component of staged) {
        await rename(component.replacement, component.file);
        installed.push(component);
      }
      result = await reference();
    } catch (error) {
      failures.push(error);
    }

    let restored = true;
    for (const { name, backup, file } of installed) {
      try {
        await rename(backup, file);
      } catch (cause) {
        const error = new Error(`Production ${name} restoration failed. Recover ${backup} to ${file} and rebuild before retrying.`, { cause });
        error['recovery' + name] = backup;
        failures.push(error);
        restored = false;
      }
    }
    // An interrupted swap never ran the build, so its output is still intact.
    if (restored && installed.length === staged.length) {
      try { await rebuild(); } catch (error) { failures.push(error); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Reference qualification or production restoration failed');
    return result;
  });
}
