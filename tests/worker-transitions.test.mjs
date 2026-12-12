import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertDocument, assertNetworkMiss, waitForInitialWorker, waitForUpdate } from '../scripts/worker-browser.mjs';
import { prepareWorkerFixture, workerCorpus } from '../scripts/worker-fixture.mjs';
import { fixture, integrity, run, sha256, verifyArchiveInstall } from '../scripts/upgrade-fixture.mjs';

async function directory(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'still-worker-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('worker readiness distinguishes failed installation, activation and a stalled registration', async () => {
  const worker = new EventTarget();
  const ready = Promise.withResolvers();
  const workers = {
    register: async (url, options) => {
      assert.equal(url, '/sw.js');
      assert.equal(options.updateViaCache, 'none');
      return { installing: worker };
    },
    ready: ready.promise,
  };
  worker.state = 'installing';
  const waiting = waitForInitialWorker(5_000, workers);
  await new Promise(resolve => setImmediate(resolve));
  worker.state = 'redundant';
  worker.dispatchEvent(new Event('statechange'));
  await assert.rejects(waiting, /rejected: redundant worker/);
  assert.equal(getEventListeners(worker, 'statechange').length, 0);
  await assert.rejects(waitForInitialWorker(5_000, workers), /rejected: redundant worker/);
  await assert.rejects(waitForInitialWorker(5_000, { register: async () => ({}) }), /rejected: no worker remains/);
  worker.state = 'activated';
  ready.resolve({ active: worker });
  await waitForInitialWorker(5_000, workers);
  assert.equal(getEventListeners(worker, 'statechange').length, 0);
  const pending = new Promise(() => {});
  await assert.rejects(waitForInitialWorker(10, { register: () => pending }), /timed out after 10ms/);
  await assert.rejects(waitForInitialWorker(10, { ...workers, ready: pending }), /timed out after 10ms/);
  assert.equal(getEventListeners(worker, 'statechange').length, 0);
});

test('a different offline receipt rejects before packing or installing dependencies', async t => {
  const dir = await directory(t);
  const archive = path.join(fixture, 'still-0.2.0.tar.gz');
  await assert.rejects(prepareWorkerFixture(dir, archive, '0'.repeat(64)), /must match accepted receipt/);
  await assert.rejects(readFile(path.join(dir, 'consumer/package.json')), { code: 'ENOENT' });
});

test('installed worker checks reject unlisted and changed files and a mismatched lock', async t => {
  const dir = await directory(t);
  const file = 'vendor/delivery.tgz';
  await mkdir(path.join(dir, 'vendor'));
  const archive = path.join(dir, file);
  await mkdir(path.join(dir, 'package'));
  await writeFile(path.join(dir, 'package/entry.js'), 'original');
  const manifest = JSON.stringify({ name: 'offline', version: '1.0.0' });
  await writeFile(path.join(dir, 'package/package.json'), manifest);
  run('tar', ['-czf', archive, 'package/package.json', 'package/entry.js'], dir);
  const bytes = await readFile(archive);
  const installed = path.join(dir, 'node_modules/worker');
  await mkdir(installed, { recursive: true });
  await writeFile(path.join(installed, 'package.json'), manifest);
  const app = { dependencies: { worker: 'file:' + file } };
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(app));
  const lock = digest => writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({
    packages: { '': app, 'node_modules/worker': { name: 'offline', version: '1.0.0', resolved: 'file:' + file, integrity: digest } },
  }));
  await lock(integrity(bytes));
  const check = () => verifyArchiveInstall(dir, 'worker', { file, sha256: sha256(bytes) });
  const entry = path.join(installed, 'entry.js');
  await writeFile(entry, 'original');
  assert.equal((await check()).manifest.name, 'offline');
  await writeFile(entry, 'changed');
  await assert.rejects(check(), /Fixture source hash/);
  await writeFile(entry, 'original');
  const extra = path.join(installed, '__proto__');
  await writeFile(extra, 'extra');
  await assert.rejects(check(), /Exact fixture inventory/);
  await rm(extra);
  await lock('sha512-invalid');
  await assert.rejects(check(), /Lock integrity/);
});

test('worker digests must describe the emitted corpus including binary bodies', async t => {
  const dir = await directory(t);
  const asset = Buffer.from([0, 255, 254]);
  const digests = { '/': sha256('page'), '/asset': sha256(asset) };
  const receipt = { revision: 'a'.repeat(20), urls: Object.keys(digests), resources: 2, files: 2, bytes: 7, largestHtmlBytes: 4 };
  const entries = Object.entries(digests).map(([url, digest]) => ({ url, digest }));
  const program = urls => 'const REVISION="' + receipt.revision + '";const URLS=' + JSON.stringify(urls) +
    ';const DIGESTS=' + JSON.stringify(digests) + ';\nOfflineRuntime.installWorker({},' + JSON.stringify(entries) + ',REVISION,PREFIX);';
  const worker = path.join(dir, 'sw.js');
  await writeFile(worker, program(receipt.urls));
  await writeFile(path.join(dir, 'index.html'), 'page');
  await writeFile(path.join(dir, 'asset'), asset);
  assert.deepEqual(await workerCorpus(dir, receipt), { revision: receipt.revision, digests });
  await assert.rejects(workerCorpus(dir, { ...receipt, urls: ['/'] }), assert.AssertionError);
  for (const field of ['resources', 'files', 'bytes', 'largestHtmlBytes']) {
    await assert.rejects(workerCorpus(dir, { ...receipt, [field]: 0 }), assert.AssertionError);
  }
  await writeFile(worker, program([]));
  await assert.rejects(workerCorpus(dir, receipt), assert.AssertionError);
  await writeFile(worker, program(receipt.urls));
  const unlisted = path.join(dir, 'extra.js');
  await writeFile(unlisted, 'not selected');
  await assert.rejects(workerCorpus(dir, receipt), /every emitted body/);
  await rm(unlisted);
  await writeFile(path.join(dir, 'asset'), Buffer.from([0, 254, 255]));
  await assert.rejects(workerCorpus(dir, receipt), /Worker digest must authenticate/);
});

test('updates observe the new worker state and remove listeners on rejection and timeout', async () => {
  const registration = new EventTarget();
  const workers = { getRegistration: async () => registration };
  const worker = new EventTarget();
  registration.update = async () => {
    registration.installing = worker;
    registration.dispatchEvent(new Event('updatefound'));
    worker.state = 'redundant';
    worker.dispatchEvent(new Event('statechange'));
  };
  const update = (expected, timeoutMs = 5_000) => waitForUpdate({ expected, timeoutMs }, workers);
  worker.state = 'installing';
  await update('redundant');
  assert.equal(getEventListeners(worker, 'statechange').length, 0);
  await assert.rejects(update('installed'), /observed redundant/);
  registration.update = async () => { throw new Error('update request failed'); };
  await assert.rejects(update('installed'), /update request failed/);
  registration.update = () => new Promise(() => {});
  await assert.rejects(update('installed', 10), /timed out waiting for installed/);
  assert.equal(getEventListeners(registration, 'updatefound').length, 0);
  assert.equal(getEventListeners(worker, 'statechange').length, 0);
});

test('worker navigation checks reject substituted pages and synthetic or stale 404 responses', async () => {
  const original = '<main data-route="article"><h1>A</h1></main>';
  const corpus = { digests: { '/article/': sha256(original) } };
  const document = { status: () => 200, fromServiceWorker: () => true, body: async () => Buffer.from(original) };
  await assertDocument(document, corpus, '/article/');
  const substituted = { ...document, body: async () => Buffer.from('<h1>A</h1>') };
  await assert.rejects(assertDocument(substituted, corpus, '/article/'), /Unexpected navigation body/);
  await assert.rejects(assertDocument(document, corpus, '/removed/'), /Unexpected navigation body/);
  await assert.rejects(assertDocument(document, corpus, '/article/', false), assert.AssertionError);

  const site = { removedRequests: 2 };
  const missing = { status: () => 404, headers: () => ({ 'x-still-removed-request': '2' }), text: async () => 'Not found' };
  await assertNetworkMiss(missing, site, 1);
  await assert.rejects(assertNetworkMiss(missing, site, 2), /must reach the server/);
  await assert.rejects(assertNetworkMiss(missing, { removedRequests: 3 }, 2), assert.AssertionError);
  await assert.rejects(assertNetworkMiss({ ...missing, text: async () => 'wrong' }, site, 1), assert.AssertionError);
});
