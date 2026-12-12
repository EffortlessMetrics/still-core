import assert from 'node:assert/strict';
import { sha256 } from './upgrade-fixture.mjs';

// Serialized by Playwright. A rejected first install never resolves ready.
// Observe rejection directly and keep a deadline for a stalled registration.
export async function waitForInitialWorker(timeoutMs, workers = navigator.serviceWorker) {
  let timer, worker, onChange;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Initial worker readiness timed out after ' + timeoutMs + 'ms')), timeoutMs);
  });
  try {
    const registration = await Promise.race([workers.register('/sw.js', { updateViaCache: 'none' }), deadline]);
    worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker) throw new Error('Initial worker installation rejected: no worker remains');
    const rejected = new Promise((_, reject) => {
      onChange = () => {
        if (worker.state === 'redundant') reject(new Error('Initial worker installation rejected: redundant worker'));
      };
      worker.addEventListener('statechange', onChange);
      onChange();
    });
    await Promise.race([workers.ready, rejected, deadline]);
  } finally {
    clearTimeout(timer);
    if (onChange) worker.removeEventListener('statechange', onChange);
  }
}

async function controlled(context, origin) {
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(waitForInitialWorker, 10_000);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  return page;
}

async function verifyCache(page, corpus, offlineFetch = false) {
  const actual = await page.evaluate(async ({ name, urls, offlineFetch }) => {
    if (!await caches.has(name)) throw new Error('Missing verified cache ' + name);
    const cache = await caches.open(name);
    const keys = (await cache.keys()).map(request => {
      const url = new URL(request.url);
      if (url.origin !== location.origin) throw new Error('Unexpected cache origin');
      return url.pathname + url.search;
    });
    const digests = await Promise.all((offlineFetch ? urls : keys).map(async url => {
      const response = offlineFetch ? await fetch(url) : await cache.match(url);
      if (!response?.ok) throw new Error('Missing cached resource ' + url);
      const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
      return [url, digest];
    }));
    return { keys, digests: Object.fromEntries(digests) };
  }, { name: 'still-transition-' + corpus.revision, urls: Object.keys(corpus.digests), offlineFetch });
  // Workbox stores the digest in each internal request key. The browser
  // fetches the public URLs without that private revision parameter.
  const keys = Object.fromEntries(Object.entries(corpus.digests).map(([url, digest]) =>
    [url + '?__WB_REVISION__=' + digest, digest]));
  assert.deepEqual(actual.keys.sort(), Object.keys(keys).sort(), 'Exact active cache inventory');
  assert.deepEqual(actual.digests, offlineFetch ? corpus.digests : keys, 'Every body must match its emitted digest');
}

export async function historicalControl(browser, origin) {
  const context = await browser.newContext();
  try {
    const page = await controlled(context, origin);
    await context.setOffline(true);
    await page.goto(origin + '/article/');
    assert.equal(await page.locator('h1').textContent(), 'A');
    await page.goto(origin + '/article/index.html');
    assert.equal(await page.locator('h1').textContent(), 'Offline', '0.1.4 must discriminate explicit index alias loss');
  } finally { await context.close(); }
}

export async function rejectedFirstInstall(browser, site) {
  const context = await browser.newContext();
  const before = site.mismatches;
  site.mixed = true;
  try {
    await assert.rejects(controlled(context, site.origin), /Initial worker installation rejected/);
    assert(site.mismatches > before, 'The attempted install must encounter the mismatched body');
    const state = await context.pages()[0].evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return { worker: Boolean(registration?.active || registration?.waiting || registration?.installing), caches: await caches.keys() };
    });
    assert.equal(state.worker, false);
    assert(!state.caches.some(name => name.startsWith('still-transition-')));
  } finally {
    site.mixed = false;
    await context.close();
  }
}

// A navigation can return a different body from fetch(url) even though both
// responses have the expected title. Check the actual document bytes too.
export async function assertDocument(response, corpus, path, controlled = true) {
  assert.equal(response.status(), 200);
  assert.equal(response.fromServiceWorker(), controlled);
  assert.equal(sha256(await response.body()), corpus.digests[path], 'Unexpected navigation body for ' + path);
}

export async function assertNetworkMiss(response, site, previous) {
  assert.equal(response.status(), 404);
  assert(site.removedRequests > previous, 'The removed route must reach the server');
  assert.equal(response.headers()['x-still-removed-request'], String(site.removedRequests));
  assert.equal(await response.text(), 'Not found');
}

async function networkControl(browser, site, b) {
  const { origin } = site;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await assertDocument(await page.goto(origin), b, '/', false);
    assert.equal(await page.locator('h1').textContent(), 'B');
    const before = site.removedRequests;
    const missing = await page.goto(origin + '/removed/');
    assert.equal(missing.fromServiceWorker(), false);
    await assertNetworkMiss(missing, site, before);
    await context.setOffline(true);
    await assert.rejects(page.goto(origin + '/article/'), /net::ERR_INTERNET_DISCONNECTED/);
  } finally { await context.close(); }
}

// Observe the actual installing worker. An update request can finish before
// its asynchronous install either commits or rejects the new cache.
export async function waitForUpdate({ expected, timeoutMs }, workers = navigator.serviceWorker) {
  let timer, registration, worker, onUpdate, onChange;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Worker update timed out waiting for ' + expected)), timeoutMs);
  });
  try {
    registration = await Promise.race([workers.getRegistration(), deadline]);
    const settled = new Promise((resolve, reject) => {
      onChange = () => {
        if (worker.state === expected) resolve();
        else if (['installed', 'activated', 'redundant'].includes(worker.state)) {
          reject(new Error('Expected ' + expected + ' worker, observed ' + worker.state));
        }
      };
      onUpdate = () => {
        worker = registration.installing;
        if (!worker) return reject(new Error('Updated worker missing'));
        worker.addEventListener('statechange', onChange);
        onChange();
      };
      registration.addEventListener('updatefound', onUpdate, { once: true });
    });
    await Promise.race([Promise.all([registration.update(), settled]), deadline]);
  } finally {
    clearTimeout(timer);
    if (onUpdate) registration.removeEventListener('updatefound', onUpdate);
    if (worker) worker.removeEventListener('statechange', onChange);
  }
}

async function rejectedUpdate(page, site, a, b) {
  const before = site.mismatches;
  site.mixed = true;
  try {
    await page.evaluate(waitForUpdate, { expected: 'redundant', timeoutMs: 30_000 });
    assert(site.mismatches > before, 'The failed update must encounter the mismatched body');
    assert.equal(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting)), false);
    await verifyCache(page, a);
    assert(!(await page.evaluate(() => caches.keys())).includes('still-transition-' + b.revision));
  } finally { site.mixed = false; }
}

async function offlineArticle(page, origin, route, version, corpus) {
  await assertDocument(await page.goto(origin + route), corpus, '/article/');
  assert.equal(await page.locator('h1').textContent(), version);
  assert.equal(await page.evaluate(() => window.relativeVersion), version);
  assert.equal(await page.evaluate(() => window.buildVersion), version);
}

async function checkFallbacks(page, origin, stripQuery, corpus) {
  const query = await page.goto(origin + '/article/index.html?campaign=proof');
  await assertDocument(query, corpus, stripQuery ? '/article/' : '/offline/');
  assert.equal(await page.locator('h1').textContent(), stripQuery ? 'A' : 'Offline');
  for (const url of ['/missing.js', '/missing.css', '/missing.svg', '/missing.json', '/missing.woff2', '/missing.txt', '/article/index.html', '/api', '/api/data']) {
    await assert.rejects(page.evaluate(url => fetch(url), url), /Failed to fetch/, 'Unexpected resource fallback for ' + url);
  }
  for (const route of ['/api', '/api/data']) {
    const excluded = await page.context().newPage();
    try { await assert.rejects(excluded.goto(origin + route), /net::ERR_(?:FAILED|INTERNET_DISCONNECTED)/); }
    finally { await excluded.close(); }
  }
  await assertDocument(await page.goto(origin + '/unknown/'), corpus, '/offline/');
  assert.equal(await page.locator('h1').textContent(), 'Offline');
}

export async function verifyTransition(browser, site, a, b, { navigationStrategy, stripQuery }) {
  const { origin } = site;
  const context = await browser.newContext();
  const online = navigationStrategy === 'network-first' ? 'B' : 'A';
  const onlineCorpus = online === 'B' ? b : a;
  try {
    const page = await controlled(context, origin);
    const held = await context.newPage();
    await assertDocument(await held.goto(origin + '/article/'), a, '/article/');
    // Browsers can restore a textarea after navigating away and back. Keep
    // the original controller handle and record every main-frame navigation.
    const controller = await held.evaluateHandle(() => navigator.serviceWorker.controller);
    const navigations = [];
    held.on('framenavigated', frame => {
      if (frame === held.mainFrame()) navigations.push(frame.url());
    });
    await held.locator('textarea').fill('Keep this draft');
    await page.evaluate(() => caches.open('unrelated-proof-cache'));
    await verifyCache(page, a);
    site.release = 'B';
    await rejectedUpdate(page, site, a, b);

    // Keep the handle for this update. Both revisions use the same script URL.
    const [waiting] = await Promise.all([
      context.waitForEvent('serviceworker', worker => worker.url() === origin + '/sw.js'),
      page.evaluate(waitForUpdate, { expected: 'installed', timeoutMs: 30_000 }),
    ]);
    await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
    await assertDocument(await page.reload(), onlineCorpus, '/');
    assert.equal(await page.locator('h1').textContent(), online);
    assert.equal(await page.evaluate(() => window.buildVersion), online, 'Versioned resources follow the served page');
    assert.match(await page.evaluate(() => fetch('/mutable.svg').then(r => r.text())), /<title>A<\/title>/);
    const before = site.removedRequests;
    const removed = await page.goto(origin + '/removed/');
    if (online === 'B') await assertNetworkMiss(removed, site, before);
    else await assertDocument(removed, a, '/removed/');
    await networkControl(browser, site, b);

    await context.setOffline(true);
    for (const route of ['/article/', '/article', '/article/index.html']) await offlineArticle(page, origin, route, 'A', a);
    await checkFallbacks(page, origin, stripQuery, a);
    await verifyCache(page, a, true);
    await context.setOffline(false);
    await assertDocument(await page.goto(origin), onlineCorpus, '/');
    assert.equal(await page.locator('h1').textContent(), online);
    await verifyCache(page, a);
    await page.close();
    assert.equal(await held.locator('textarea').inputValue(), 'Keep this draft');
    assert.equal(await held.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting.state), 'installed');
    assert.deepEqual(navigations, [], 'The open draft must never navigate');
    const stillControlled = await held.evaluate(original =>
      original === navigator.serviceWorker.controller && original?.state === 'activated', controller);
    assert(stillControlled, 'The original document must stay controlled by A');
    await held.close();
    await waiting.evaluate(async () => {
      const deadline = Date.now() + 30_000;
      while (self.registration.active?.state !== 'activated' || self.registration.waiting) {
        if (Date.now() > deadline) throw new Error('Natural activation timed out');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    });

    const next = await context.newPage();
    await assertDocument(await next.goto(origin), b, '/');
    await next.waitForFunction(() => navigator.serviceWorker.controller);
    const cacheNames = await next.evaluate(() => caches.keys());
    assert(!cacheNames.includes('still-transition-' + a.revision));
    assert(cacheNames.includes('unrelated-proof-cache'));
    await context.setOffline(true);
    await offlineArticle(next, origin, '/article/index.html', 'B', b);
    assert.match(await next.evaluate(() => fetch('/mutable.svg').then(r => r.text())), /<title>B<\/title>/);
    await assertDocument(await next.goto(origin + '/removed/'), b, '/offline/');
    assert.equal(await next.locator('h1').textContent(), 'Offline', 'B must not resurrect removed A route');
    await verifyCache(next, b);
    await verifyCache(next, b, true);
  } finally { await context.close(); }
}
