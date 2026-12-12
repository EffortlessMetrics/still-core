import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  await assert.rejects(withExportDirectory(producer, target, async (_, { createChild, expectFiles }) => {
    const consumer = await createChild('consumer');
    expectFiles(['consumer/partial']);
    await writeFile(path.join(consumer, 'partial'), 'failed');
    throw original;
  }), error => error === original);
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  await withExportDirectory(producer, target, async (directory, { expectFiles }) => {
    expectFiles(['receipt']);
    await writeFile(path.join(directory, 'receipt'), 'complete');
  });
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

for (const name of ['root', 'consumer']) {
  test('immediate deletion and recreation preserves the replacement ' + name, async t => {
    const { producer, target } = await paths(t);
    const replacement = name === 'root' ? target : path.join(target, 'consumer');
    await assert.rejects(withExportDirectory(producer, target, async (_, { createChild }) => {
      await createChild('consumer');
      await rm(replacement, { recursive: true });
      await mkdir(path.join(target, 'consumer'), { recursive: true });
      await writeFile(path.join(replacement, 'sentinel'), 'replacement');
      throw new Error('build failed');
    }), error => error instanceof AggregateError && /ownership changed/.test(error.errors[1].message));
    assert.equal(await readFile(path.join(replacement, 'sentinel'), 'utf8'), 'replacement');
  });
}

test('a concurrent child claim wins without being deleted by cleanup', async t => {
  const { producer, target } = await paths(t);
  const child = path.join(target, 'consumer');
  await assert.rejects(withExportDirectory(producer, target, async (_, { createChild }) => {
    await mkdir(child);
    await writeFile(path.join(child, 'sentinel'), 'concurrent');
    await createChild('consumer');
  }), { code: 'EEXIST' });
  assert.equal(await readFile(path.join(child, 'sentinel'), 'utf8'), 'concurrent');
});

for (const name of ['unlisted', 'changed']) {
  test('a failed install preserves nested consumer files that are ' + name, async t => {
    const { producer, target } = await paths(t);
    const filename = path.join(target, 'consumer/src', name);
    await assert.rejects(withExportDirectory(producer, target, async (_, { createChild, expectFiles }) => {
      await createChild('consumer');
      expectFiles({ 'src/changed': '0'.repeat(64) }, 'consumer/');
      await mkdir(path.dirname(filename));
      await writeFile(filename, 'external work');
      throw new Error('failed install');
    }), error => error instanceof AggregateError && /export entry/.test(error.errors[1].message));
    assert.equal(await readFile(filename, 'utf8'), 'external work');
  });
}

for (const change of ['unlisted', 'modified', 'removed']) {
  test('a successful command cannot qualify an export with ' + change + ' source', async t => {
    const { producer, target } = await paths(t);
    const source = path.join(target, 'package.json');
    await assert.rejects(withExportDirectory(producer, target, async (_, { expectFiles }) => {
      expectFiles({ 'package.json': createHash('sha256').update('{}').digest('hex') });
      await writeFile(source, '{}');
      if (change === 'removed') await rm(source);
      else await writeFile(change === 'modified' ? source : path.join(target, 'notes'), 'concurrent work');
    }), error => /export entry/.test((error.errors?.[0] ?? error).message));
    if (change !== 'removed') {
      assert.equal(await readFile(change === 'modified' ? source : path.join(target, 'notes'), 'utf8'), 'concurrent work');
    }
  });
}
