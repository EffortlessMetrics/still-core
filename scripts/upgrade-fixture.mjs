import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const fixture = path.join(root, 'tests/fixtures/thin-upgrade');
export const stillName = '@effortlessmetrics/still';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const integrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
export const json = async file => JSON.parse(await readFile(file, 'utf8'));
export function run(command, args, cwd, env = process.env, capture = false) {
  const windowsNpm = process.platform === 'win32' && command === 'npm';
  return execFileSync(windowsNpm ? process.execPath : command,
    windowsNpm ? [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...args] : args,
    { cwd, env, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
}

// Authenticate bytes and the complete member list before extracting anything.
export async function authenticateArchive(archive, record, prefix = '') {
  assert((await lstat(archive)).isFile(), 'Archive must be a regular file');
  const bytes = await readFile(archive);
  assert.equal(sha256(bytes), record.sha256, 'Fixture archive SHA256: ' + archive);
  const members = run('tar', ['-tf', archive], root, process.env, true).trim().split(/\r?\n/);
  const types = run('tar', ['-tvf', archive], root, process.env, true).trim().split(/\r?\n/).map(line => line[0]);
  assert(types.every(type => type === '-' || type === 'd'), 'Archive must contain only regular files and directories');
  for (const member of members) {
    assert(!member.startsWith('/') && !member.includes('\\') && !member.split('/').includes('..'), 'Unsafe archive member');
  }
  const files = members.filter(member => !member.endsWith('/'));
  assert.deepEqual(files.sort(), Object.keys(record.files).map(file => prefix + file).sort(), 'Exact fixture inventory');
  for (const [file, expected] of Object.entries(record.files)) {
    const member = execFileSync('tar', ['-xOf', archive, prefix + file]);
    assert.equal(sha256(member), expected, 'Fixture source hash: ' + file);
  }
  return bytes;
}

export async function authenticateFixture() {
  const provenance = await json(path.join(fixture, 'PROVENANCE.json'));
  assert.equal(provenance.privateSourceImported, false);
  assert.equal(provenance.deniedStillPR4Included, false);
  await authenticateArchive(path.join(fixture, provenance.starter.archive), provenance.starter);
  await authenticateArchive(path.join(fixture, provenance.historicalStill.archive), provenance.historicalStill, 'package/');
  assert.equal(provenance.historicalStill.matchesAcceptedBusinessArchive,
    provenance.historicalStill.sha256 === provenance.historicalStill.acceptedBusinessArchiveSha256,
    'Archive equivalence requires a hash match');
  return provenance;
}

export async function hashFiles(directory, filenames) {
  const entries = [];
  for (const filename of filenames) {
    const bytes = await readFile(path.join(directory, filename));
    entries.push([filename, sha256(bytes)]);
  }
  return Object.fromEntries(entries);
}

// Every current consumer checks the same reviewed source bytes. Historical
// consumers instead use their version-specific provenance inventories.
export async function reviewedPackage(packed) {
  const prefix = 'packages/still/';
  const files = (await json(path.join(root, 'source-files.json')))
    .filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length)).sort();
  if (packed) {
    assert.equal(packed.name, stillName);
    assert.deepEqual(packed.files.map(file => file.path).sort(), files, 'Exact producer payload allowlist');
  }
  return hashFiles(path.join(root, prefix), files);
}

// Output and installed-package trees are complete. Consumer-source callers may
// omit generated root paths; identically named nested content remains evidence.
export async function snapshot(directory, { ignoreGenerated = false } = {}) {
  async function collect(prefix = '') {
    // Filenames such as __proto__ must be ordinary data during accumulation.
    const files = Object.create(null);
    for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
      if (ignoreGenerated && !prefix && entry.isDirectory() && ['node_modules', 'dist', '.astro'].includes(entry.name)) continue;
      const file = prefix + entry.name;
      assert(!entry.isSymbolicLink(), 'Consumer source must not contain symlinks: ' + file);
      if (entry.isDirectory()) Object.assign(files, await collect(file + '/'));
      else {
        assert(entry.isFile(), 'Expected a regular file: ' + file);
        files[file] = sha256(await readFile(path.join(directory, file)));
      }
    }
    return { ...files };
  }
  return collect();
}

export function assertUpgradeScope(before, after, addedArchive) {
  const changed = Object.keys(before).filter(file => before[file] !== after[file]).sort();
  assert.deepEqual(changed, ['STARTER-DELIVERY.json', 'package-lock.json', 'package.json'], 'Only Still pin, delivery and lock may change');
  assert.deepEqual(Object.keys(after).filter(file => !Object.hasOwn(before, file)), [addedArchive], 'Only the new Still archive may be added');
}

// Authenticate the complete installed tree against the archive, including
// files npm would normally ignore. The caller supplies the independent digest.
export async function verifyArchiveInstall(consumer, name, { file, sha256: digest }, expectedFiles) {
  assert.match(name, /^(?:@[\w-]+\/)?[\w-]+$/, 'Expected a package name or alias');
  assert.match(file, /^vendor\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.tgz$/);
  const directory = await realpath(consumer);
  const archive = path.join(directory, file);
  assert.equal(await realpath(archive), archive, 'No linked vendor archive');
  const installed = path.join(directory, 'node_modules', name);
  assert.equal(await realpath(installed), installed, 'No linked installed package');

  const manifest = await json(path.join(directory, 'package.json'));
  const lock = await json(path.join(directory, 'package-lock.json'));
  const locked = lock.packages['node_modules/' + name];
  assert.equal(manifest.dependencies[name], 'file:' + file);
  assert.equal(lock.packages[''].dependencies[name], manifest.dependencies[name]);
  assert.equal(locked.resolved, manifest.dependencies[name]);

  const files = await snapshot(installed);
  const bytes = await authenticateArchive(archive, { sha256: digest, files }, 'package/');
  assert.equal(locked.integrity, integrity(bytes), 'Lock integrity for ' + name);
  if (expectedFiles) assert.deepEqual(files, { ...expectedFiles }, 'Exact reviewed package inventory and hashes');

  // Even package.json has now been checked byte for byte. npm records the
  // original name in the lock for the historical offline package alias.
  const packed = await json(path.join(installed, 'package.json'));
  assert.equal(packed.name, locked.name ?? name);
  assert.equal(packed.version, locked.version);
  return { installed, archive, manifest: packed, sha256: digest, files: Object.keys(files).map(file => 'package/' + file).sort() };
}

export async function verifyInstalled(consumer, name, expectedRecord) {
  const receipt = await json(path.join(consumer, 'STARTER-DELIVERY.json'));
  const delivery = receipt.archives[name];
  if (expectedRecord) assert.equal(delivery.sha256, expectedRecord.sha256, 'Expected reviewed archive');
  const verified = await verifyArchiveInstall(consumer, name, delivery, expectedRecord?.files);
  assert.equal(verified.manifest.name, name);
  assert.equal(verified.manifest.version, delivery.version);
  if (expectedRecord) assert.equal(verified.manifest.repository.url, delivery.repository, 'Still source repository must match delivery');
  return verified;
}

// Frozen 0.2.1 adds CHANGELOG.md to the 0.2.0 payload, but predates declarations.
// Keep this inventory independent of later producer additions.
export function frozenRelocationFiles(provenance) {
  return [...Object.keys(provenance.historicalStill.files), 'CHANGELOG.md'].sort();
}
