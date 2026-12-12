import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixture, root, snapshot } from '../scripts/upgrade-fixture.mjs';

async function sourceCopy(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'still-boundary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const allowed = JSON.parse(await readFile(path.join(root, 'source-files.json'), 'utf8'));
  for (const relative of allowed) {
    const target = path.join(directory, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, relative), target);
  }
  const audit = () => {
    const result = spawnSync(process.execPath, ['scripts/audit-boundary.mjs'], {
      cwd: directory, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(result.error, undefined);
    return result;
  };
  return { directory, allowed, audit };
}

test('source boundary rejects an allowlisted fixture archive without provenance', async t => {
  const { directory, allowed, audit } = await sourceCopy(t);
  const baseline = audit();
  assert.equal(baseline.status, 0, baseline.stderr);
  const extraArchive = 'tests/fixtures/thin-upgrade/unprovenanced.tar.gz';
  await copyFile(path.join(fixture, 'still-0.2.0.tar.gz'), path.join(directory, extraArchive));
  await writeFile(path.join(directory, 'source-files.json'), JSON.stringify([...allowed, extraArchive].sort()));
  const result = audit();
  assert.notEqual(result.status, 0, 'Allowlisting an archive must not bypass provenance authentication');
  assert.match(result.stderr, /Unprovenanced upgrade fixture archive/);
});

test('generated roots and npm pack output never hide nested source files or archives', async t => {
  const { directory, audit } = await sourceCopy(t);
  for (const name of ['node_modules', 'starter/dist', 'starter/.astro', 'test-results', 'playwright-report']) {
    await mkdir(path.join(directory, name));
    await writeFile(path.join(directory, name, 'generated'), 'ignored');
  }
  await writeFile(path.join(directory, 'effortlessmetrics-still-0.2.2.tgz'), 'pack output');
  assert.equal(audit().status, 0);
  for (const file of ['packages/still/src/dist/extra', 'starter/src/pages/.astro/extra',
    'starter/public/node_modules/extra', 'scripts/test-results/extra', 'starter/src/unreviewed.tgz']) {
    const target = path.join(directory, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, 'unreviewed');
    const result = audit();
    assert.notEqual(result.status, 0, file);
    assert.match(result.stderr, /allowlist|archive/i);
    await rm(target);
  }
});

test('generated-looking links cannot redirect source or consumer snapshots', async t => {
  const { directory, audit } = await sourceCopy(t);
  await symlink(directory, path.join(directory, 'node_modules'), 'junction');
  const result = audit();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symlink/i);
  await assert.rejects(snapshot(directory, { ignoreGenerated: true }), /symlink/i);
});

test('source and consumer inventories refuse a pipe before trying to read it', {
  skip: process.platform === 'win32',
}, async t => {
  const { directory, audit } = await sourceCopy(t);
  const pipe = path.join(directory, 'starter/src/styles/starter.css');
  await rm(pipe);
  execFileSync('mkfifo', [pipe]);
  const result = audit();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /regular file/);
  const module = new URL('../scripts/upgrade-fixture.mjs', import.meta.url).href;
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { snapshot } from ' + JSON.stringify(module) + '; await snapshot(process.argv[1])', directory],
  { encoding: 'utf8', timeout: 5_000 });
  assert.equal(probe.error, undefined);
  assert.notEqual(probe.status, 0);
  assert.match(probe.stderr, /regular file/);
});
