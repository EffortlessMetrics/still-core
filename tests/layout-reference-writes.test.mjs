import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { layoutReferenceOutput } from '../scripts/layout-runtime-delta.mjs';
import { withVerificationDirectory } from '../scripts/reference-recovery.mjs';
import { fixture, stillName } from '../scripts/upgrade-fixture.mjs';

const names = ['Layout', 'Header'];
const production = {}, historical = {};
for (const name of names) {
  production[name] = await fsp.readFile(new URL(`../packages/still/src/${name}.astro`, import.meta.url));
  historical[name] = childProcess.execFileSync('tar', ['-xOf', path.join(fixture, 'still-0.2.0.tar.gz'), `package/src/${name}.astro`]);
}

async function consumerFixture(t, consumer) {
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await fsp.rm(consumer, { recursive: true, force: true });
  });
  const src = path.join(consumer, 'node_modules', stillName, 'src');
  const dist = path.join(consumer, 'dist');
  const file = name => path.join(src, name + '.astro');
  await fsp.mkdir(src, { recursive: true });
  await fsp.mkdir(dist);
  for (const name of names) await fsp.writeFile(file(name), production[name]);
  await fsp.writeFile(path.join(dist, 'site.css'), 'body{}');
  await fsp.writeFile(path.join(dist, 'index.html'), production.Layout);
  await fsp.writeFile(path.join(consumer, 'package.json'), '{"private":true}');
  const verify = () => layoutReferenceOutput(consumer, historical.Layout, historical.Header);
  async function assertRestored() {
    for (const name of names) assert.deepEqual(await fsp.readFile(file(name)), production[name]);
    assert.deepEqual((await fsp.readdir(src)).sort(), ['Header.astro', 'Layout.astro']);
    assert.deepEqual(await fsp.readFile(path.join(dist, 'index.html')), production.Layout);
    assert.deepEqual((await fsp.readdir(dist)).sort(), ['index.html', 'site.css']);
  }
  return { consumer, src, file, dist, verify, assertRestored };
}

function buildControl(t, { consumer, file, dist }, afterBuild = () => {}) {
  const phases = [];
  t.mock.method(childProcess, 'execFileSync', (_command, args, options) => {
    assert.equal(options.cwd, consumer);
    assert.deepEqual(args.slice(-2), ['run', 'build']);
    const layout = fs.readFileSync(file('Layout'));
    const phase = layout.equals(historical.Layout) ? 'reference' : 'production';
    const expected = phase === 'reference' ? historical : production;
    for (const name of names) assert.deepEqual(fs.readFileSync(file(name)), expected[name]);
    phases.push(phase);
    fs.writeFileSync(path.join(dist, 'index.html'), layout);
    afterBuild(phase);
    return '';
  });
  syncBuiltinESMExports();
  return phases;
}

const temporary = () => fsp.mkdtemp(path.join(tmpdir(), 'still-layout-writes-'));

for (const name of names) {
  test(`interrupted historical ${name} write preserves both production files and permits retry`, async t => {
    const state = await consumerFixture(t, await temporary());
    const phases = buildControl(t, state);
    const writeFile = fsp.writeFile;
    const diskFull = Object.assign(new Error('interrupted write'), { code: 'ENOSPC' });
    const fault = t.mock.method(fsp, 'writeFile', async (file, bytes, ...options) => {
      if (!bytes.equals(historical[name])) return writeFile(file, bytes, ...options);
      await writeFile(file, bytes.subarray(0, 19), ...options);
      throw diskFull;
    });
    syncBuiltinESMExports();
    await assert.rejects(state.verify(), error => error === diskFull);
    assert.deepEqual(phases, []);
    await state.assertRestored();
    fault.mock.restore();
    syncBuiltinESMExports();
    assert((await state.verify()).output['index.html']);
    assert.deepEqual(phases, ['reference', 'production']);
    await state.assertRestored();
  });

  test(`failed replacement of ${name} rolls back any preceding swap without a build`, async t => {
    const state = await consumerFixture(t, await temporary());
    const phases = buildControl(t, state);
    const rename = fsp.rename;
    const denied = Object.assign(new Error('replacement denied'), { code: 'EACCES' });
    t.mock.method(fsp, 'rename', async (from, to) => {
      if (to === state.file(name) && path.basename(from).startsWith('historical-')) throw denied;
      await rename(from, to);
    });
    syncBuiltinESMExports();
    await assert.rejects(state.verify(), error => error === denied);
    assert.deepEqual(phases, []);
    await state.assertRestored();
  });
}

test('a failed second swap and failed rollback retain the first backup without building', async t => {
  const state = await consumerFixture(t, await temporary());
  const phases = buildControl(t, state);
  const rename = fsp.rename;
  const swap = new Error('cannot install Header');
  const rollback = new Error('cannot restore Layout');
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (to === state.file('Header')) throw swap;
    if (path.basename(from).startsWith('production-')) throw rollback;
    await rename(from, to);
  });
  syncBuiltinESMExports();
  let backup;
  await assert.rejects(state.verify(), error => {
    assert(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    assert.equal(error.errors[0], swap);
    assert.equal(error.errors[1].cause, rollback);
    backup = error.errors[1].recoveryLayout;
    return true;
  });
  assert.deepEqual(phases, []);
  assert.deepEqual(await fsp.readFile(backup), production.Layout);
  assert.deepEqual(await fsp.readFile(state.file('Header')), production.Header);
  assert.deepEqual(await fsp.readFile(state.file('Layout')), historical.Layout);
  assert.deepEqual(await fsp.readFile(path.join(state.dist, 'index.html')), production.Layout);
});

test('an incomplete backup aborts preparation before replacing any component', async t => {
  const state = await consumerFixture(t, await temporary());
  const phases = buildControl(t, state);
  const copy = fsp.copyFile;
  t.mock.method(fsp, 'copyFile', (from, to) => from === state.file('Header')
    ? fsp.writeFile(to, production.Header.subarray(0, 19)) : copy(from, to));
  syncBuiltinESMExports();
  await assert.rejects(state.verify(), /Complete production Header backup/);
  assert.deepEqual(phases, []);
  await state.assertRestored();
});

test('production restoration needs no new data writes after preparation', async t => {
  const state = await consumerFixture(t, await temporary());
  const phases = buildControl(t, state, phase => {
    if (phase === 'reference') {
      t.mock.method(fsp, 'writeFile', async () => { throw new Error('No data writes available during recovery'); });
      syncBuiltinESMExports();
    }
  });
  assert((await state.verify()).output['index.html']);
  assert.deepEqual(phases, ['reference', 'production']);
  await state.assertRestored();
});

for (const failed of [['Layout'], ['Header'], names]) {
  for (const referenceFails of [false, true]) test(`retain ${failed.join(' and ')} after restore failure with ${referenceFails ? 'failed' : 'successful'} reference`, async t => {
    const referenceError = new Error('reference build failed');
    const denied = Object.assign(new Error('restore denied'), { code: 'EACCES' });
    const rename = fsp.rename;
    let state, phases, helperError;
    const attempt = withVerificationDirectory(path.join(tmpdir(), 'still-verifier-'), async directory => {
      state = await consumerFixture(t, directory);
      phases = buildControl(t, state, phase => {
        if (phase === 'reference' && referenceFails) throw referenceError;
      });
      t.mock.method(fsp, 'rename', async (from, to) => {
        if (failed.some(name => to === state.file(name)) && path.basename(from).startsWith('production-')) throw denied;
        await rename(from, to);
      });
      syncBuiltinESMExports();
      try { await state.verify(); } catch (error) { helperError = error; throw error; }
    });
    await assert.rejects(attempt, error => error === helperError);
    assert.deepEqual(phases, ['reference'], 'No rebuild with mixed components');
    const errors = helperError instanceof AggregateError ? helperError.errors : [helperError];
    if (referenceFails) assert.equal(errors[0], referenceError);
    const recoveries = errors.slice(Number(referenceFails));
    assert.equal(recoveries.length, failed.length);
    for (const name of names) {
      const expected = failed.includes(name) ? historical : production;
      assert.deepEqual(await fsp.readFile(state.file(name)), expected[name]);
    }
    await assert.rejects(state.verify(), /Only the reviewed/, 'Unsafe retry must leave backups available');
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const [index, name] of failed.entries()) {
      const error = recoveries[index];
      const backup = error['recovery' + name];
      assert.equal(error.cause, denied);
      assert.equal(path.dirname(path.dirname(backup)), state.src);
      assert(error.message.includes(backup) && error.message.includes(state.file(name)));
      assert.deepEqual(await fsp.readFile(backup), production[name]);
      await fsp.rename(backup, state.file(name));
    }
    await fsp.rm(path.dirname(recoveries[0]['recovery' + failed[0]]), { recursive: true });
    const retryPhases = buildControl(t, state);
    childProcess.execFileSync('npm', ['run', 'build'], { cwd: state.consumer });
    assert((await state.verify()).output['index.html']);
    assert.deepEqual(retryPhases, ['production', 'reference', 'production']);
    await state.assertRestored();
  });
}

test('a failed npm reference build with partial output is rebuilt completely and can be retried', async t => {
  const { consumer, verify, assertRestored } = await consumerFixture(t, await temporary());
  const fail = path.join(consumer, 'node_modules/fail-reference');
  const log = path.join(consumer, 'node_modules/phases.jsonl');
  await fsp.writeFile(fail, 'fail');
  await fsp.writeFile(path.join(consumer, 'package.json'), JSON.stringify({ private: true, scripts: { build: 'node node_modules/build.mjs' } }));
  await fsp.writeFile(path.join(consumer, 'node_modules/build.mjs'), `
    import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
    const layout = readFileSync('node_modules/@effortlessmetrics/still/src/Layout.astro');
    const reference = layout.includes(${JSON.stringify("dataset.themeKey || 'site-theme'")});
    appendFileSync('node_modules/phases.jsonl', JSON.stringify(reference ? 'reference' : 'production') + '\\n');
    rmSync('dist', { recursive: true, force: true });
    mkdirSync('dist');
    if (reference && existsSync('node_modules/fail-reference')) {
      writeFileSync('dist/partial.txt', 'incomplete');
      process.exit(17);
    }
    writeFileSync('dist/site.css', 'body{}');
    writeFileSync('dist/index.html', layout);
  `);
  await assert.rejects(verify(), error => error.status === 17);
  await assertRestored();
  await fsp.rm(fail);
  assert((await verify()).output['index.html']);
  assert.deepEqual((await fsp.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse), ['reference', 'production', 'reference', 'production']);
  await assertRestored();
});
