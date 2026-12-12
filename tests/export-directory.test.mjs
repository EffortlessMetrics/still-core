import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import childProcess, { spawnSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDestination, withBuildDirectories, withExportDirectory } from '../scripts/export-directory.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
function intercept(t, object, name, callback) {
  t.mock.method(object, name, callback);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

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
    expectFiles({ 'consumer/partial': digest('failed') });
    await writeFile(path.join(consumer, 'partial'), 'failed');
    throw original;
  }), error => error === original);
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  await withExportDirectory(producer, target, async (directory, { expectFiles }) => {
    expectFiles({ receipt: digest('complete') });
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
      expectFiles({ 'package.json': digest('{}') });
      await writeFile(source, '{}');
      if (change === 'removed') await rm(source);
      else await writeFile(change === 'modified' ? source : path.join(target, 'notes'), 'concurrent work');
    }), error => /export entry/.test((error.errors?.[0] ?? error).message));
    if (change !== 'removed') {
      assert.equal(await readFile(change === 'modified' ? source : path.join(target, 'notes'), 'utf8'), 'concurrent work');
    }
  });
}

test('a nested directory replaced after listing cannot qualify through a link', async t => {
  const { root, producer, target } = await paths(t);
  const actual = path.join(root, 'moved');
  const src = path.join(target, 'src');
  const list = fs.readdir;
  let swapped = false;
  intercept(t, fs, 'readdir', async (directory, options) => {
    const entries = await list(directory, options);
    if (!swapped && directory === target) {
      await rename(src, actual);
      await symlink(actual, src, 'junction');
      swapped = true;
    }
    return entries;
  });
  await assert.rejects(withExportDirectory(producer, target, async (_, { expectFiles }) => {
    expectFiles({ 'src/page': digest('same') });
    await mkdir(src);
    await writeFile(path.join(src, 'page'), 'same');
  }), error => /directory|link/.test((error.errors?.[0] ?? error).message));
  assert(swapped);
  assert.equal(await readFile(path.join(actual, 'page'), 'utf8'), 'same');
});

test('a file added after the last listing survives failed export cleanup', async t => {
  const { producer, target } = await paths(t);
  const src = path.join(target, 'consumer/src');
  const added = path.join(src, 'notes.txt');
  const list = fs.readdir;
  const failure = new Error('failed build');
  let inserted = false;
  intercept(t, fs, 'readdir', async (directory, options) => {
    const entries = await list(directory, options);
    if (!inserted && directory === src) {
      await writeFile(added, 'new notes');
      inserted = true;
    }
    return entries;
  });
  await assert.rejects(withExportDirectory(producer, target, async (_, { createChild, expectFiles }) => {
    await createChild('consumer');
    expectFiles({ 'consumer/src/page': digest('initial') });
    await mkdir(src);
    await writeFile(path.join(src, 'page'), 'initial');
    throw failure;
  }), error => error === failure || error.errors?.[0] === failure);
  assert(inserted);
  assert.equal(await readFile(added, 'utf8'), 'new notes');
});

test('a temporary relocation is removed only after successful verification', async t => {
  const { producer, target } = await paths(t);
  const file = path.join(target, 'source');
  const prepare = async (_, { expectFiles }) => {
    expectFiles({ source: digest('original') });
    await writeFile(file, 'original');
  };
  await withExportDirectory(producer, target, prepare, { retain: false });
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  await assert.rejects(withExportDirectory(producer, target, async (...args) => {
    await prepare(...args);
    await writeFile(file, 'concurrent');
    throw new Error('packed verification failed');
  }, { retain: false }), AggregateError);
  assert.equal(await readFile(file, 'utf8'), 'concurrent');
});

test('local verification stops on a failed relocation without enclosing cleanup', async t => {
  const { root } = await paths(t);
  const failure = new Error('failed relocation');
  const steps = [];
  let retained, relocation;
  intercept(t, childProcess, 'execFileSync', (cmd, args) => {
    const task = args[args.indexOf('run') + 1];
    steps.push(task);
    if (task !== 'verify:packed') return;
    relocation = args.slice(args.indexOf(task) + 1);
    const location = args.indexOf('--export');
    const directory = location < 0 ? root : args[location + 1];
    retained = path.join(directory, 'notes.txt');
    // Simulate the packed child retaining its delivery before returning nonzero.
    fsSync.mkdirSync(directory, { recursive: true });
    fsSync.writeFileSync(retained, 'preserved by child');
    throw failure;
  });
  await assert.rejects(import('../scripts/verify.mjs?failed-relocation'), error => error === failure);
  assert.deepEqual(steps, ['check', 'test', 'verify:types', 'build', 'test:browser', 'verify:packed']);
  assert.equal(await readFile(retained, 'utf8'), 'preserved by child');
  assert.deepEqual(relocation, ['--', '--check-relocation']);
});

test('a source file replaced at removal is preserved under its reported recovery path', async t => {
  const { producer, target } = await paths(t);
  const source = path.join(target, 'source');
  const move = fs.rename;
  let claimed;
  intercept(t, fs, 'rename', async (from, to) => {
    if (from === source) {
      await writeFile(source, 'new content');
      claimed = to;
    }
    return move(from, to);
  });
  await assert.rejects(withExportDirectory(producer, target, async (_, { expectFiles }) => {
    expectFiles({ source: digest('previous') });
    await writeFile(source, 'previous');
    throw new Error('export failed');
  }), error => error instanceof AggregateError && error.errors[1].message.includes(claimed));
  assert.equal(await readFile(claimed, 'utf8'), 'new content');
});

test('cleanup preserves unregistered empty directories as well as files', async t => {
  const { producer, target } = await paths(t);
  const external = path.join(target, 'concurrent');
  await assert.rejects(withExportDirectory(producer, target, async () => {
    await mkdir(external);
    throw new Error('export failed');
  }), error => error instanceof AggregateError && /Unexpected export entry/.test(error.errors[1].message));
  assert((await lstat(external)).isDirectory());
});

for (const kind of ['file', 'link', 'directory']) {
  test('a generated root replaced with a ' + kind + ' is preserved', async t => {
    const { root, producer, target } = await paths(t);
    const external = path.join(root, 'external');
    await mkdir(external);
    const replaced = path.join(target, 'consumer/dist');
    await assert.rejects(withExportDirectory(producer, target, async (_, { createChild, assertOwned }) => {
      const consumer = await createChild('consumer');
      await withBuildDirectories(consumer, assertOwned, async ({ reserve }) => {
        await reserve('dist');
        await rm(replaced, { recursive: true });
        if (kind === 'link') await symlink(external, replaced, 'junction');
        if (kind === 'directory') await mkdir(replaced);
        await writeFile(kind === 'file' ? replaced : path.join(replaced, 'notes'), 'mine');
        throw new Error('build failed');
      });
    }), error => error instanceof AggregateError && error.errors[0].errors[0].message === 'build failed');
    assert.equal(await readFile(kind === 'file' ? replaced : path.join(replaced, 'notes'), 'utf8'), 'mine');
  });
}

test('an install failure cannot remove a file named dist before the build starts', async t => {
  const { producer, target } = await paths(t);
  const file = path.join(target, 'consumer/dist');
  await assert.rejects(withExportDirectory(producer, target, async (_, { createChild, assertOwned }) => {
    const consumer = await createChild('consumer');
    await withBuildDirectories(consumer, assertOwned, async ({ reserve }) => {
      await reserve('node_modules');
      await writeFile(path.join(consumer, 'node_modules', 'generated'), 'temporary');
      await writeFile(file, 'external work');
      throw new Error('install failed');
    });
  }), error => error instanceof AggregateError && error.errors[0].message === 'install failed');
  assert.equal(await readFile(file, 'utf8'), 'external work');
  await assert.rejects(lstat(path.join(target, 'consumer/node_modules')), { code: 'ENOENT' });
});
