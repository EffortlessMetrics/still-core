import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readExportFile } from './export-directory.mjs';
import { withVerificationDirectory } from './reference-recovery.mjs';
import { starterFile } from './scope-starter-license.mjs';
import { integrity, root, run, sha256, stillName } from './upgrade-fixture.mjs';

function validateLock(bytes, manifest, packed) {
  const lock = JSON.parse(bytes);
  assert(lock.lockfileVersion >= 2 && lock.packages?.[''], 'Expected an npm lockfile with a root package');
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.version, manifest.version);
  for (const field of ['name', 'version', 'license', 'dependencies', 'devDependencies', 'engines']) {
    assert.deepEqual(lock.packages[''][field], manifest[field], 'Starter lockfile root ' + field);
  }
  const library = lock.packages['node_modules/' + stillName];
  assert(library && !library.link, 'Expected a locked Still archive');
  assert.equal(library.resolved, manifest.dependencies[stillName]);
  assert.equal(library.integrity, packed.integrity);
  assert.equal(library.version, packed.version);
}

// npm may replace existing files. It only gets a private working directory.
// The exporter writes these verified bytes to the destination exclusively.
export function prepareStarterPackage(source) {
  return withVerificationDirectory(path.join(tmpdir(), 'still-package-'), async temporary => {
    const directory = await realpath(temporary);
    const vendor = path.join(directory, 'vendor');
    await mkdir(vendor);
    const [packed] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', vendor],
      path.join(root, 'packages/still'), process.env, true));
    assert.equal(packed.name, stillName);
    const expected = source.filter(file => file.startsWith('packages/still/'))
      .map(file => file.slice('packages/still/'.length)).sort();
    assert.deepEqual(packed.files.map(file => file.path).sort(), expected, 'Only reviewed package files may be delivered');
    const archive = 'vendor/' + packed.filename;
    const archiveBytes = await readExportFile(path.join(directory, archive));
    assert.equal(integrity(archiveBytes), packed.integrity);

    const library = 'file:' + archive;
    const template = await readFile(path.join(root, 'starter/package.json'));
    const [, manifest] = starterFile('package.json', template, library);
    const manifestPath = path.join(directory, 'package.json');
    const lockPath = path.join(directory, 'package-lock.json');
    await writeFile(manifestPath, manifest, { flag: 'wx' });
    const options = ['--ignore-scripts', '--no-audit', '--no-fund'];
    run('npm', ['install', '--package-lock-only', ...options], directory);
    const lock = await readExportFile(lockPath);
    validateLock(lock, JSON.parse(manifest), packed);

    // npm also checks the complete transitive graph, without installing it.
    run('npm', ['ci', '--dry-run', ...options], directory, process.env, true);
    assert.equal((await readExportFile(manifestPath)).toString(), manifest);
    assert.equal(sha256(await readExportFile(lockPath)), sha256(lock), 'Lockfile changed during validation');
    assert.equal(integrity(await readExportFile(path.join(directory, archive))), packed.integrity);
    return { library, archive, archiveBytes, manifest, lock };
  });
}
