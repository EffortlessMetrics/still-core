import assert from 'node:assert/strict';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

// Resolve an existing parent before deciding whether the target is external.
// lstat catches dangling links too. mkdir below still claims the name exclusively.
export async function exportDestination(producer, requested) {
  const absolute = path.resolve(requested);
  const destination = path.join(await realpath(path.dirname(absolute)), path.basename(absolute));
  const relative = path.relative(await realpath(producer), destination);
  assert(relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
    'Destination must be outside the producer checkout');
  try {
    await lstat(destination);
  } catch (error) {
    if (error.code === 'ENOENT') return destination;
    throw error;
  }
  throw Object.assign(new Error('EEXIST: Export destination already exists: ' + destination), { code: 'EEXIST' });
}

export async function withExportDirectory(producer, requested, populate) {
  const destination = await exportDestination(producer, requested);
  const owned = new Map();
  async function create(directory) {
    await mkdir(directory);
    owned.set(directory, await lstat(directory, { bigint: true }));
    return directory;
  }
  async function assertOwned() {
    for (const [directory, created] of owned) {
      const current = await lstat(directory, { bigint: true });
      assert(current.isDirectory() && current.dev === created.dev && current.ino === created.ino &&
        await realpath(directory) === directory, 'Export destination ownership changed: ' + directory);
    }
  }
  async function createChild(name) {
    assert(name && name !== '.' && name !== '..' && path.basename(name) === name, 'Expected a child directory name');
    await assertOwned();
    return create(path.join(destination, name));
  }

  // Never enter cleanup if another process has already claimed this path.
  await create(destination);
  try {
    const result = await populate(destination, { createChild, assertOwned });
    await assertOwned();
    return result;
  } catch (error) {
    try {
      await assertOwned();
      await rm(destination, { recursive: true });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Export failed and could not be cleaned safely: ' + destination);
    }
    throw error;
  }
}
