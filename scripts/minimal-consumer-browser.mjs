import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { themeConfiguration } from './layout-theme-browser.mjs';
import { createThinUpgradeServer } from './serve-thin-upgrade.mjs';

function monitorRequests(page) {
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('requestfailed', request => failures.push(request.url()));
  page.on('response', response => {
    if (!response.ok()) failures.push(response.status() + ' ' + response.url());
  });
  return () => assert.deepEqual(failures, [], 'Consumer asset and runtime requests must succeed');
}

// These are static pages. Load waits for scripts and stylesheets. Font
// readiness is the remaining dependency for measurements at each width.
async function visit(page, url) {
  const response = await page.goto(url);
  assert(response.ok(), 'Failed to load ' + url);
  await page.evaluate(() => document.fonts.ready);
}

async function dividerContract(browser, base, supportsDividers) {
  const geometry = {};
  for (const javaScriptEnabled of [true, false]) for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ javaScriptEnabled, colorScheme });
    try {
      const page = await context.newPage();
      const assertHealthy = monitorRequests(page);
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await visit(page, base + '/dividers/');
        for (const selector of ['#three', '#two-columns']) {
          const columns = page.locator(selector + ' .package-columns');
          const pseudo = await columns.locator('.package-column').nth(1).evaluate(element => {
            const css = getComputedStyle(element, '::before');
            return Object.fromEntries(['content', 'opacity', 'width', 'height', 'left', 'top', 'backgroundImage', 'backgroundSize', 'backgroundRepeat', 'maskImage', 'pointerEvents', 'filter', 'animationName'].map(name => [name, css[name]]));
          });
          if (supportsDividers) {
            assert.equal(pseudo.content, '""');
            assert.equal(pseudo.opacity, '0.1');
            assert.match(pseudo.backgroundImage, /radial-gradient/);
            assert.match(pseudo.maskImage, /linear-gradient.*50%.*rgba\(0, 0, 0, 0\)/);
            assert.equal(pseudo.pointerEvents, 'none');
            assert.equal(pseudo.filter, 'none');
            assert.equal(pseudo.animationName, 'none');
            if (width > 760) {
              assert.equal(await columns.evaluate(element => getComputedStyle(element).columnGap), '72px');
              assert.equal(pseudo.width, '2px');
              assert.equal(pseudo.left, '-36px');
              assert.equal(pseudo.top, '0px');
              assert.equal(pseudo.backgroundSize, '2px 8px');
              assert.match(pseudo.backgroundRepeat, /repeat-y|no-repeat repeat/);
            } else {
              assert.equal(pseudo.height, '2px');
              assert.equal(pseudo.top, '-24px');
              assert.equal(pseudo.left, '0px');
              assert.equal(pseudo.backgroundSize, '8px 2px');
              assert.match(pseudo.backgroundRepeat, /repeat-x|repeat no-repeat/);
            }
          } else assert.equal(pseudo.content, 'none', 'Historical control must expose the missing divider');
          assert.equal(await columns.locator('.package-column').first().evaluate(element => getComputedStyle(element, '::before').content), 'none');
          await columns.evaluate(element => element.classList.remove('service-dividers'));
          assert.equal(await columns.locator('.package-column').nth(1).evaluate(element => getComputedStyle(element, '::before').content), 'none', 'Removing opt-in restores plain columns');
          if (width > 760) assert.equal(await columns.evaluate(element => getComputedStyle(element).columnGap), '36px');
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        geometry[`${javaScriptEnabled}/${colorScheme}/${width}`] = await page.locator('#plain').evaluate(element => {
          const fields = ['width', 'height', 'fontSize', 'lineHeight', 'padding', 'borderTopWidth', 'backgroundColor', 'columnGap'];
          return [element.querySelector('.package-columns'), ...element.querySelectorAll('.package-column, .package-price'), document.querySelector('.cta'), document.querySelector('footer')].map(node => {
            const css = getComputedStyle(node);
            return Object.fromEntries(fields.map(name => [name, css[name]]));
          });
        });
      }
      assertHealthy();
    } finally { await context.close(); }
  }
  return geometry;
}

export async function browserContract(consumer, source, supportsDividers, themeStorageFixed) {
  const server = createThinUpgradeServer(path.join(consumer, 'dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch(process.env.STILL_BROWSER_EXECUTABLE ? { executablePath: process.env.STILL_BROWSER_EXECUTABLE } : {});
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const assertHealthy = monitorRequests(page);
    const base = `http://127.0.0.1:${server.address().port}`;
    const themeKeys = await themeConfiguration(browser, base, themeStorageFixed);
    await visit(page, base + '/');
    assert.equal(await page.locator('main').getAttribute('id'), 'reader');
    assert.equal(await page.locator('body').evaluate(element => getComputedStyle(element).fontSize), '22px');
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'), '/consumer.svg');
    assert.equal(await (await page.request.get(base + '/consumer.svg')).text(), await readFile(path.join(source, 'public/consumer.svg'), 'utf8'));
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex,nofollow');
    const theme = page.locator('#contract-theme');
    await theme.click();
    const chosen = await page.locator('html').getAttribute('data-theme');
    assert(['light', 'dark'].includes(chosen));
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), chosen);
    await visit(page, base + '/services/');
    assert.equal(await page.locator('#service').textContent(), 'Consumer heading');
    assert.equal(await page.locator('.package-price').textContent(), 'Consumer price');
    assert.equal(await page.locator('.package-column > p').first().textContent(), 'Consumer description');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const defaultGeometry = await dividerContract(browser, base, supportsDividers);
    assertHealthy();
    return { themeKeys, browserVersion: browser.version(), defaultGeometry };
  } finally {
    try { await browser?.close(); }
    finally { await new Promise(resolve => server.close(resolve)); }
  }
}
