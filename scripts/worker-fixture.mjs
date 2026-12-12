import assert from 'node:assert/strict';
import { copyFile, cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { authenticateWorker } from './worker-corpus.mjs';
import workspace from '../package.json' with { type: 'json' };
import { authenticateArchive, authenticateFixture, fixture, integrity, json, root, run, sha256, snapshot, stillName } from './upgrade-fixture.mjs';

const offline = '@effortlessmetrics/astro-offline';
const historicalFile = 'vendor/effortlessmetrics-astro-offline-0.1.4.tgz';

export async function checkWorkerPayload(consumer, name, file, expectedSha256) {
  const installed = path.join(consumer, 'node_modules', name);
  assert.equal(await realpath(installed), path.join(await realpath(consumer), 'node_modules', name), 'No linked packages');
  const archive = path.join(consumer, file);
  const locked = (await json(path.join(consumer, 'package-lock.json'))).packages['node_modules/' + name];
  assert.equal(locked.resolved, 'file:' + file);
  assert.equal(locked.integrity, integrity(await readFile(archive)));
  await authenticateArchive(archive, { sha256: expectedSha256, files: await snapshot(installed) }, 'package/');
  return installed;
}

// Authenticate all three inputs before executing code from any installed package.
export async function prepareWorkerFixture(temporary, archive, expectedSha256) {
  const consumer = path.join(temporary, 'consumer');
  await mkdir(path.join(consumer, 'vendor'), { recursive: true });
  const currentFile = 'vendor/offline.tgz';
  await copyFile(archive, path.join(consumer, currentFile));
  assert.equal(sha256(await readFile(path.join(consumer, currentFile))), expectedSha256, 'Offline archive must match accepted receipt');

  const provenance = await authenticateFixture();
  run('tar', ['-xf', path.join(fixture, provenance.starter.archive), '-C', consumer, historicalFile], root);
  const [packed] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', path.join(consumer, 'vendor')],
    path.join(root, 'packages/still'), process.env, true));
  const expected = (await json(path.join(root, 'source-files.json')))
    .filter(file => file.startsWith('packages/still/')).map(file => file.slice('packages/still/'.length)).sort();
  assert.deepEqual(packed.files.map(file => file.path).sort(), expected, 'Exact producer payload allowlist');
  const stillFile = 'vendor/' + packed.filename;
  const stillArchiveSha256 = sha256(await readFile(path.join(consumer, stillFile)));
  const manifest = {
    name: 'independent-worker-consumer', private: true, type: 'module', scripts: { build: 'astro build' },
    dependencies: {
      [stillName]: 'file:' + stillFile,
      [offline]: 'file:' + currentFile,
      'historical-offline': 'file:' + historicalFile,
      astro: workspace.devDependencies.astro,
    },
    overrides: workspace.overrides,
  };
  await writeFile(path.join(consumer, 'package.json'), JSON.stringify(manifest, null, 2));
  run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  await checkWorkerPayload(consumer, stillName, stillFile, stillArchiveSha256);
  const current = await checkWorkerPayload(consumer, offline, currentFile, expectedSha256);
  const historical = await checkWorkerPayload(consumer, 'historical-offline', historicalFile, provenance.starter.files[historicalFile]);
  const installed = await json(path.join(current, 'package.json'));
  assert.equal(installed.name, offline);
  assert.equal(installed.repository.url, 'https://github.com/EffortlessMetrics/astro-offline.git');
  const generator = async directory => (await import(pathToFileURL(path.join(directory, 'src/integration.mjs')))).generateOfflineWorker;
  return {
    consumer,
    generateHistorical: await generator(historical),
    generateCurrent: await generator(current),
    identity: {
      stillArchiveSha256, offlineArchiveSha256: expectedSha256, offlineVersion: installed.version,
      currentWorkerSha256: sha256(await readFile(path.join(current, 'src/worker.mjs'))),
      historicalWorkerSha256: sha256(await readFile(path.join(historical, 'src/worker.mjs'))),
    },
  };
}

function layout(version, route) {
  return `---
import Layout from '@effortlessmetrics/still/layout';
import '@effortlessmetrics/still/styles.css';
---
<Layout title="${version}" description="Transition proof" origin="https://example.invalid">
  <main data-route="${route}"><h1>${route === 'offline' ? 'Offline' : version}</h1><textarea aria-label="Draft"></textarea></main>
  <script is:inline src="/build-${version}.js"></script>
  ${route === 'article' ? '<script is:inline src="./relative.js"></script>' : ''}
</Layout>`;
}

// Serve successive builds on a single origin. Only A includes the removed route.
export async function buildWorkerSites(consumer, temporary) {
  const source = path.join(consumer, 'src/pages');
  const assets = path.join(consumer, 'public');
  await mkdir(source, { recursive: true });
  await mkdir(path.join(assets, 'article'), { recursive: true });
  for (const version of ['A', 'B']) {
    for (const route of ['index', 'article', 'offline']) {
      await writeFile(path.join(source, route + '.astro'), layout(version, route));
    }
    if (version === 'A') {
      await writeFile(path.join(source, 'removed.astro'), layout(version, 'removed'));
    } else {
      await rm(path.join(source, 'removed.astro'));
      await rm(path.join(assets, 'build-A.js'));
    }
    await writeFile(path.join(assets, 'article/relative.js'), `window.relativeVersion="${version}";`);
    await writeFile(path.join(assets, `build-${version}.js`), `window.buildVersion="${version}";`);
    await writeFile(path.join(assets, 'mutable.svg'), `<svg xmlns="http://www.w3.org/2000/svg"><title>${version}</title></svg>`);
    run('npm', ['run', 'build'], consumer);
    await cp(path.join(consumer, 'dist'), path.join(temporary, version), { recursive: true });
  }
}

// Bind cache comparisons to the emitted bytes and the generator's receipt.
export async function workerCorpus(directory, receipt) {
  const program = await readFile(path.join(directory, 'sw.js'), 'utf8');
  const { resources, digestMap } = await authenticateWorker(directory, program, receipt);
  // The policy selects every file in these two sites except the worker.
  // A matching receipt and worker could still both omit a resource.
  const emitted = await snapshot(directory);
  delete emitted['sw.js'];
  assert(Object.hasOwn(digestMap, '/'), 'Expected a built index page');
  assert.deepEqual(resources.map(entry => entry.relative).sort(), Object.keys(emitted).sort(),
    'Worker must cover every emitted body');
  return { revision: receipt.revision, digests: digestMap };
}
