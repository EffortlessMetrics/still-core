import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDestination, withExportDirectory } from '../scripts/export-directory.mjs';

async function paths(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'still-export-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const producer = path.join(root, 'producer');
  await mkdir(producer);
  return { producer, root, target: path.join(root, 'delivery') };
}

test('both exporters refuse aliases into the producer and leave existing destinations alone', async t => {
  const { root, target } = await paths(t);
  const checkout = fileURLToPath(new URL('../', import.meta.url));
  const alias = path.join(root, 'alias');
  await symlink(checkout, alias, 'junction');
  const outside = path.join(alias, path.basename(root));
  await mkdir(target);
  await writeFile(path.join(target, 'sentinel'), 'existing');
  for (const [script, options] of [['create-starter.mjs', []], ['verify-packed.mjs', ['--export']]]) {
    const run = requested => spawnSync(process.execPath, [path.join(checkout, 'scripts', script), ...options, requested],
      { cwd: root, encoding: 'utf8', timeout: 10_000 });
    for (const [requested, message] of [[outside, /outside the producer/], [target, /EEXIST/]]) {
      const result = run(requested);
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    }
  }
  await assert.rejects(lstat(outside), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(target, 'sentinel'), 'utf8'), 'existing');
});

test('a failed portable build cleans only its new export and permits a retry', async t => {
  const { producer, target } = await paths(t);
  const original = new Error('build failed');
  await assert.rejects(withExportDirectory(producer, target, async (_, { createChild }) => {
    const consumer = await createChild('consumer');
    await writeFile(path.join(consumer, 'partial'), 'failed');
    throw original;
  }), error => error === original);
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  await withExportDirectory(producer, target, directory => writeFile(path.join(directory, 'receipt'), 'complete'));
  assert.equal(await readFile(path.join(target, 'receipt'), 'utf8'), 'complete');
});

test('preflight does not authorize replacing a later claimant or dangling link', async t => {
  const { root, producer, target } = await paths(t);
  assert.equal(await exportDestination(producer, target), target);
  await mkdir(target);
  await assert.rejects(withExportDirectory(producer, target, () => assert.fail()), { code: 'EEXIST' });
  const link = path.join(root, 'dangling');
  await symlink(path.join(root, 'missing'), link, 'junction');
  await assert.rejects(exportDestination(producer, link), { code: 'EEXIST' });
  assert((await lstat(link)).isSymbolicLink());
});

for (const replacement of ['root', 'child', 'link']) {
  test('a replaced export ' + replacement + ' is preserved on failure', async t => {
    const { root, producer, target } = await paths(t);
    const moved = path.join(root, 'original');
    const failure = new Error('install failed');
    const changed = replacement === 'root' ? target : path.join(target, 'consumer');
    await assert.rejects(withExportDirectory(producer, target, async (_, { createChild }) => {
      await createChild('consumer');
      await rename(changed, moved);
      if (replacement === 'link') await symlink(moved, changed, 'junction');
      else await mkdir(changed);
      await writeFile(path.join(changed, 'sentinel'), 'replacement');
      throw failure;
    }), error => {
      assert(error instanceof AggregateError);
      assert.equal(error.errors[0], failure);
      assert.match(error.errors[1].message, /ownership changed/);
      return true;
    });
    assert.equal(await readFile(path.join(changed, 'sentinel'), 'utf8'), 'replacement');
    assert((await lstat(moved)).isDirectory());
  });
}
