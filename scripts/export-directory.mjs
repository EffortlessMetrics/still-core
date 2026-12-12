import assert from 'node:assert/strict';
import { lstat, mkdir, opendir, readdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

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
  const expected = new Map();
  const generated = new Set();
  function expectFiles(files, prefix = '') {
    if (Array.isArray(files)) {
      for (const name of files) expected.set(prefix + name, null);
    } else {
      for (const [name, hash] of Object.entries(files)) expected.set(prefix + name, hash);
    }
  }
  // A directory can keep its identity while unrelated files appear inside it.
  // On failure, preserve unknown or changed source before removing anything.
  async function checkContents(directory, prefix = '', missing) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (generated.has(relative)) continue;
        await checkContents(filename, relative + '/', missing);
      } else {
        assert(entry.isFile() && expected.has(relative), 'Unexpected export entry: ' + relative);
        missing?.delete(relative);
        const digest = expected.get(relative);
        if (digest) assert.equal(createHash('sha256').update(await readFile(filename)).digest('hex'), digest,
          'Changed export entry: ' + relative);
      }
    }
  }
  async function create(directory) {
    await mkdir(directory);
    // Keep the directory open to prevent immediate reuse of its inode if
    // another process removes and recreates the same path.
    const created = await lstat(directory, { bigint: true });
    assert(created.isDirectory(), 'Expected a new directory');
    owned.set(directory, { created, handle: await opendir(directory) });
    return directory;
  }
  async function assertOwned() {
    for (const [directory, { created }] of owned) {
      const current = await lstat(directory, { bigint: true });
      assert(current.isDirectory() && current.dev === created.dev && current.ino === created.ino &&
        await realpath(directory) === directory, 'Export destination ownership changed: ' + directory);
    }
  }
  async function createChild(name, outputs = []) {
    assert(name && name !== '.' && name !== '..' && path.basename(name) === name, 'Expected a child directory name');
    await assertOwned();
    const child = await create(path.join(destination, name));
    for (const output of outputs) generated.add(name + '/' + output);
    return child;
  }

  // Never enter cleanup if another process has already claimed this path.
  await create(destination);
  try {
    await assertOwned();
    const result = await populate(destination, { createChild, assertOwned, expectFiles });
    await assertOwned();
    const missing = new Set(expected.keys());
    await checkContents(destination, '', missing);
    assert.equal(missing.size, 0, 'Missing export entry: ' + [...missing].join(', '));
    await assertOwned();
    return result;
  } catch (error) {
    // An exclusive mkdir, write or copy that lost a race cannot authorize
    // removing the path that won it.
    if (error.code === 'EEXIST') throw error;
    try {
      await assertOwned();
      await checkContents(destination);
      await assertOwned();
      await rm(destination, { recursive: true });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Export failed and could not be cleaned safely: ' + destination);
    }
    throw error;
  } finally {
    await Promise.all([...owned.values()].map(({ handle }) => handle.close()));
  }
}
