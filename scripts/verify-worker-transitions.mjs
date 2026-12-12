import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { withVerificationDirectory } from './reference-recovery.mjs';
import { createOutputHandler } from './serve-thin-upgrade.mjs';
import { root, run } from './upgrade-fixture.mjs';
import { buildWorkerSites, prepareWorkerFixture, workerCorpus } from './worker-fixture.mjs';
import { historicalControl, rejectedFirstInstall, verifyTransition } from './worker-browser.mjs';

const { values } = parseArgs({ options: {
  'offline-archive': { type: 'string' },
  'offline-sha256': { type: 'string' },
} });
const archive = values['offline-archive'];
const digest = values['offline-sha256'];
assert(archive, 'Supply --offline-archive <accepted offline .tgz>');
assert.match(digest ?? '', /^[a-f0-9]{64}$/, 'Supply --offline-sha256 <accepted receipt digest>');

const policy = {
  cachePrefix: 'still-transition-', workerFile: 'sw.js', pages: ['/', '/article/', '/offline/'],
  globPatterns: ['_astro/*', 'build-*.js', 'mutable.svg', 'article/relative.js'],
  maxResources: 30, maxBytes: 1024 * 1024,
  worker: { navigationStrategy: 'network-first', navigationTimeoutMs: 3000, navigationFallback: '/offline/', stripQuery: false },
};

async function exercise(browser, site, directories, fixture) {
  const reports = [];
  const historical = await fixture.generateHistorical(directories.A, policy);
  await historicalControl(browser, site.origin);
  reports.push({ historicalOffline: '0.1.4', revision: historical.revision, explicitIndexMissingControl: 'confirmed' });

  for (const navigationStrategy of ['network-first', 'cache-first']) for (const stripQuery of [false, true]) {
    const worker = { ...policy.worker, navigationStrategy, stripQuery };
    const a = await workerCorpus(directories.A, await fixture.generateCurrent(directories.A, {
      ...policy, worker, pages: [...policy.pages, '/removed/'],
    }));
    const b = await workerCorpus(directories.B, await fixture.generateCurrent(directories.B, { ...policy, worker }));
    assert.notEqual(a.revision, b.revision);
    site.release = 'A';
    await rejectedFirstInstall(browser, site);
    await verifyTransition(browser, site, a, b, worker);
    reports.push({
      navigationStrategy, stripQuery, aRevision: a.revision, bRevision: b.revision,
      rejectedFirstInstall: 'passed', rejectedUpdate: 'passed',
      activeOldClient: 'passed', independentNetworkControl: 'passed',
      reconnectImmutableCorpus: 'passed', versionedNetworkResources: 'passed', naturalActivation: 'passed',
      removedRoute: 'passed', queryAndResourceBoundaries: 'passed',
      previousBodyDigests: Object.keys(a.digests).length, bodyDigests: Object.keys(b.digests).length,
    });
  }
  return reports;
}

await withVerificationDirectory(path.join(tmpdir(), 'still-worker-transitions-'), async temporary => {
  const fixture = await prepareWorkerFixture(temporary, path.resolve(archive), digest);
  await buildWorkerSites(fixture.consumer, temporary);
  const directories = { A: path.join(temporary, 'A'), B: path.join(temporary, 'B') };
  const serve = { A: createOutputHandler(directories.A), B: createOutputHandler(directories.B) };
  const site = { release: 'A', mixed: false, requests: 0, mismatches: 0, removedRequests: 0 };
  const server = createServer((request, response) => {
    site.requests++;
    if (site.release === 'B' && request.url === '/removed/') {
      response.setHeader('X-Still-Removed-Request', String(++site.removedRequests));
    }
    if (site.mixed && request.url === '/article/') {
      site.mismatches++;
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end('mixed deployment');
      return;
    }
    return serve[site.release](request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    site.origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch(process.env.STILL_BROWSER_EXECUTABLE ? { executablePath: process.env.STILL_BROWSER_EXECUTABLE } : {});
    try {
      const reports = await exercise(browser, site, directories, fixture);
      console.log(JSON.stringify({
        sourceCommit: run('git', ['rev-parse', 'HEAD'], root, process.env, true).trim(),
        sourceTree: run('git', ['rev-parse', 'HEAD^{tree}'], root, process.env, true).trim(),
        sourceDirty: Boolean(run('git', ['status', '--porcelain=v1', '--untracked-files=all'], root, process.env, true).trim()),
        node: process.version, chromium: browser.version(), origin: site.origin, packedInstalledPayloads: 'passed',
        ...fixture.identity, reports, networkRequests: site.requests, mismatchedResponses: site.mismatches,
        hostedAcceptance: 'not run', release: 'not performed',
      }, null, 2));
    } finally { await browser.close(); }
  } finally { await new Promise(resolve => server.close(resolve)); }
});
