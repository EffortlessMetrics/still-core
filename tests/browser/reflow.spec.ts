import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

async function historicalUpgrade() {
  if (!process.env.STILL_THIN_UPGRADE || !process.env.STILL_PACKED_CONSUMER) return false;
  const manifest = JSON.parse(await readFile(resolve(process.env.STILL_PACKED_CONSUMER, 'node_modules/@effortlessmetrics/still/package.json'), 'utf8'));
  return ['0.2.0', '0.2.1'].includes(manifest.version);
}

function focusBounds(element: Element) {
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  return { label: element.textContent?.trim() || element.getAttribute('aria-label'),
    fontSize: style.fontSize, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth,
    outlineColor: style.outlineColor, focusVisible: element.matches(':focus-visible'),
    left: box.left - extent, right: box.right + extent,
    top: box.top - extent, bottom: box.bottom + extent };
}

for (const width of [1440, 1366, 1101, 1100, 761, 760, 390, 320]) {
  test(`header keyboard focus stays inside the viewport at ${width}px with enlarged root text`, async ({ page }, testInfo) => {
    test.skip(await historicalUpgrade(), 'Frozen historical headers use the explicit clipping control below');
    const observations = [];
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4390' ? route.continue() : route.abort());
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height: 900 });
      for (const rootSize of [16, 32]) {
        await page.goto('/');
        await page.evaluate(size => { document.documentElement.style.fontSize = size + 'px'; }, rootSize);
        await page.evaluate(() => document.fonts.ready);
        const header = page.locator('header');
        if (width >= 1101 && rootSize === 16) expect((await header.boundingBox())!.height).toBe(88);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
        for (const control of await header.locator('a, button').all()) {
          await page.keyboard.press('Tab');
          await expect(control).toBeFocused();
          const bounds = await control.evaluate(focusBounds);
          observations.push({ colorScheme, width, rootSize, ...bounds });
          expect(bounds.focusVisible).toBe(true);
          expect(bounds.outlineStyle).toBe('solid');
          expect(parseFloat(bounds.outlineWidth)).toBeGreaterThan(0);
          expect(bounds.outlineColor).not.toBe('rgba(0, 0, 0, 0)');
          expect(bounds.left).toBeGreaterThanOrEqual(0);
          expect(bounds.right).toBeLessThanOrEqual(width);
          expect(bounds.top).toBeGreaterThanOrEqual(0);
          expect(bounds.bottom).toBeLessThanOrEqual(900);
        }
      }
    }
    await testInfo.attach('header-focus-bounds', { body: JSON.stringify(observations, null, 2), contentType: 'application/json' });
    await page.goto('/');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Workshops', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/workshops\/$/);
  });
}

test('historical header control reproduces the enlarged-text clipping', async ({ page }) => {
  test.skip(!await historicalUpgrade(), 'Only authenticated frozen 0.2.0 and 0.2.1 upgrade fixtures');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  await page.evaluate(() => document.fonts.ready);
  for (let n = 0; n < 3; n++) await page.keyboard.press('Tab');
  const link = page.getByRole('link', { name: 'Workshops', exact: true });
  await expect(link).toBeFocused();
  expect(await link.evaluate(element => {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().top - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset);
  })).toBe(-5);
});

function brokenWords(elements: Element[]) {
  const broken = [];
  for (const el of elements) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      for (const word of text.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        if (range.getClientRects().length > 1) broken.push(word[0]);
      }
    }
  }
  return broken;
}

test('service cards and actions reflow at ordinary and enlarged reading sizes', async ({ page }) => {
  const historical = await historicalUpgrade();
  if (historical) {
    // Discriminate the frozen layout defect from a passing current consumer.
    await page.setViewportSize({ width: 761, height: 900 });
    await page.goto('/workshops/');
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeGreaterThan(0);
    return;
  }

  for (const route of ['/', '/workshops/', '/project-support/', '/contact/', '/404/']) {
    await page.goto(route);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 390, 760, 761, 828, 968, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const rootSize of [16, 18, 20, 24, 32]) {
        const state = await page.evaluate(size => {
          document.documentElement.style.fontSize = size + 'px';
          const boxes = document.querySelectorAll<HTMLElement>('main, .offer-grid, .offer, .package-columns, .package-price, .cta, fieldset, footer');
          const overflowing = [...boxes].filter(el => el.scrollWidth > el.clientWidth + 1);
          const prices = [...document.querySelectorAll('.package-price')].map(el => el.getBoundingClientRect().top);
          return {
            fontSize: getComputedStyle(document.body).fontSize,
            width: document.documentElement.scrollWidth,
            overflowing: overflowing.map(el => el.className || el.tagName),
            prices,
          };
        }, rootSize);
        const label = `${route} at ${width}px with ${rootSize}px root`;
        expect(state.fontSize, label).toBe(rootSize * 1.375 + 'px');
        expect(state.width, label).toBe(width);
        expect(state.overflowing, label).toEqual([]);
        if (route !== '/workshops/') continue;
        expect(state.prices, label).toHaveLength(3);
        if (width >= 761) {
          expect(await page.locator('.package-column h2, .package-price').evaluateAll(brokenWords), label).toEqual([]);
        }
        if (width >= 761 && rootSize === 16) {
          expect(Math.max(...state.prices) - Math.min(...state.prices), label).toBeLessThan(1);
        } else if (width <= 760 || (width === 761 && rootSize >= 18)) {
          expect(state.prices[1], label).toBeGreaterThan(state.prices[0]);
          expect(state.prices[2], label).toBeGreaterThan(state.prices[1]);
        }
      }
    }
  }
});

test('long consumer brands and navigation labels leave the focus ring visible', async ({ page }) => {
  test.skip(await historicalUpgrade(), 'Frozen headers predate text reflow');
  await page.goto('/');
  await page.locator('.wordmark').evaluate(el => { el.textContent = 'AnIndependentOrganizationWithAnUnbrokenName'; });
  await page.locator('header nav a').first().evaluate(el => { el.textContent = 'AnUnusuallyLongNavigationLabel'; });
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 761, 1101]) {
    await page.setViewportSize({ width, height: 900 });
    for (const control of await page.locator('header a, header button').all()) {
      await control.focus();
      const bounds = await control.evaluate(focusBounds);
      expect(parseFloat(bounds.outlineWidth)).toBeGreaterThan(0);
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('tabbing into enlarged content keeps the full action outline visible', async ({ page }) => {
  test.skip(await historicalUpgrade(), 'Historical pages predate scroll padding for focused actions');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, size] of [[828, 24], [1440, 32]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.evaluate(size => { document.documentElement.style.fontSize = size + 'px'; }, size);
    await page.evaluate(() => document.fonts.ready);
    for (const control of await page.locator('.skip, header a, header button, main a').all()) {
      await page.keyboard.press('Tab');
      await expect(control).toBeFocused();
      const bounds = await control.evaluate(focusBounds);
      expect(bounds.focusVisible).toBe(true);
      expect(bounds.top, bounds.label).toBeGreaterThanOrEqual(0);
      expect(bounds.bottom, bounds.label).toBeLessThanOrEqual(900);
    }
  }
});

test('removing dividers after a resize restores plain columns without a second resize', async ({ page }) => {
  test.skip(await historicalUpgrade(), 'Historical pages predate opt-in service dividers');
  for (const route of ['/workshops/', '/project-support/']) {
    await page.setViewportSize({ width: 760, height: 900 });
    await page.goto(route);
    const columns = page.locator('.package-columns');
    await columns.evaluate(el => {
      document.documentElement.style.fontSize = '32px';
      el.classList.add('service-dividers');
    });
    await page.setViewportSize({ width: 761, height: 900 });
    const positions = () => columns.locator('.package-column').evaluateAll(cards =>
      cards.map(card => card.getBoundingClientRect().top));
    for (const action of ['resized', 'reset', 'removed']) {
      if (action === 'reset') await page.evaluate(() => { document.documentElement.style.fontSize = '16px'; });
      if (action === 'removed') await columns.evaluate(el => el.classList.remove('service-dividers'));
      const tops = await positions();
      expect(tops.length).toBeGreaterThan(1);
      expect(new Set(tops).size, route + ' ' + action).toBe(1);
    }
  }
});
