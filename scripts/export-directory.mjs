import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, opendir, readdir, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;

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

async function directoryIdentity(directory, expected) {
  const current = await lstat(directory, { bigint: true });
  assert(current.isDirectory() && (!expected || sameEntry(current, expected)) && await realpath(directory) === directory,
    'Export directory ownership changed: ' + directory);
  return current;
}

export async function readExportFile(filename, expected) {
  const initial = expected ?? await lstat(filename, { bigint: true });
  assert(initial.isFile() && await realpath(filename) === filename, 'Expected a regular export file: ' + filename);
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = await handle.stat({ bigint: true });
    assert(current.isFile() && sameEntry(current, initial), 'Export file changed: ' + filename);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

// Record only the files actually checked. A previous directory listing cannot
// establish that a child is still a directory when we reach it.
async function inspect(destination, expected, owned, complete) {
  const files = [];
  const directories = new Map();
  const missing = new Set(expected.keys());
  async function visit(directory, prefix) {
    const identity = await directoryIdentity(directory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        assert(owned.has(filename) || [...expected.keys()].some(name => name.startsWith(relative + '/')),
          'Unexpected export entry: ' + relative);
        await visit(filename, relative + '/');
      } else {
        const hash = expected.get(relative);
        assert(entry.isFile() && hash, 'Unexpected export entry: ' + relative);
        const original = await lstat(filename, { bigint: true });
        assert.equal(digest(await readExportFile(filename, original)), hash, 'Changed export entry: ' + relative);
        files.push({ filename, original, hash });
        missing.delete(relative);
      }
    }
    await directoryIdentity(directory, identity);
    directories.set(directory, identity);
  }
  await visit(destination, '');
  if (complete) assert.equal(missing.size, 0, 'Missing export entry: ' + [...missing].join(', '));
  return { files, directories };
}

// Claim each reviewed file by rename before checking it one last time. If a
// replacement won the race, retain the claimed bytes and report where they are.
// Nonrecursive rmdir leaves any later additions in place.
async function removeInspected(destination, { files, directories }) {
  if (files.length) {
    const holding = await mkdtemp(path.join(destination, '.still-cleanup-'));
    const identity = await directoryIdentity(holding);
    for (const { filename, original, hash } of files) {
      const parent = path.dirname(filename);
      await directoryIdentity(parent, directories.get(parent));
      await directoryIdentity(holding, identity);
      const claimed = path.join(holding, path.basename(filename));
      await rename(filename, claimed);
      try {
        assert.equal(digest(await readExportFile(claimed, original)), hash, 'Changed export entry: ' + filename);
      } catch (cause) {
        throw new Error('Changed file preserved at ' + claimed + ' while removing ' + filename, { cause });
      }
      await unlink(claimed);
    }
    await rmdir(holding);
  }
  for (const [directory, identity] of directories) {
    await directoryIdentity(directory, identity);
    await rmdir(directory);
  }
}

export async function withExportDirectory(producer, requested, populate, { retain = true } = {}) {
  const destination = await exportDestination(producer, requested);
  const owned = new Map();
  const expected = new Map();
  function expectFiles(files, prefix = '') {
    for (const [name, hash] of Object.entries(files)) {
      assert.match(hash, /^[a-f0-9]{64}$/, 'Expected a source SHA256 for ' + name);
      expected.set(prefix + name, hash);
    }
  }
  async function create(directory) {
    await mkdir(directory);
    // Keep the directory open to prevent immediate reuse of its inode.
    const created = await directoryIdentity(directory);
    owned.set(directory, { created, handle: await opendir(directory) });
    return directory;
  }
  async function assertOwned() {
    for (const [directory, { created }] of owned) await directoryIdentity(directory, created);
  }
  async function createChild(name) {
    assert(name && name !== '.' && name !== '..' && path.basename(name) === name, 'Expected a child directory name');
    await assertOwned();
    return create(path.join(destination, name));
  }
  async function inspectOwned(complete) {
    await assertOwned();
    const plan = await inspect(destination, expected, owned, complete);
    await assertOwned();
    return plan;
  }

  // Never enter cleanup if another process has already claimed this path.
  await create(destination);
  try {
    let result, plan;
    try {
      await assertOwned();
      result = await populate(destination, { createChild, assertOwned, expectFiles });
      plan = await inspectOwned(true);
    } catch (error) {
      if (error.code === 'EEXIST') throw error;
      try {
        await removeInspected(destination, await inspectOwned(false));
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Export failed and could not be cleaned safely: ' + destination);
      }
      throw error;
    }
    if (!retain) await removeInspected(destination, plan);
    return result;
  } finally {
    await Promise.all([...owned.values()].map(({ handle }) => handle.close()));
  }
}

// Reserve generated roots just before the command that needs each one. Only
// directories we created and still own can be discarded as build output.
export async function withBuildDirectories(consumer, assertConsumer, build) {
  const outputs = new Map();
  const failures = [];
  async function assertOwned() {
    await assertConsumer();
    for (const [directory, { identity }] of outputs) await directoryIdentity(directory, identity);
  }
  async function reserve(name) {
    assert(['node_modules', '.astro', 'dist'].includes(name), 'Expected a generated root');
    await assertOwned();
    const directory = path.join(consumer, name);
    await mkdir(directory);
    outputs.set(directory, { identity: await directoryIdentity(directory), handle: await opendir(directory) });
  }
  try {
    await build({ reserve, assertOwned });
  } catch (failure) {
    failures.push(failure);
  }
  for (const [directory, { identity, handle }] of outputs) {
    try {
      await assertConsumer();
      await directoryIdentity(directory, identity);
      const holding = await mkdtemp(path.join(consumer, '.still-output-'));
      const claimed = path.join(holding, path.basename(directory));
      await rename(directory, claimed);
      await directoryIdentity(claimed, identity);
      await rm(claimed, { recursive: true });
      await rmdir(holding);
    } catch (error) {
      failures.push(error);
    } finally {
      await handle.close();
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, 'Verification and build output cleanup failed');
}
