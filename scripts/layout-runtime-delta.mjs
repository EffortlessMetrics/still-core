import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { run, snapshot, sha256, stillName } from './upgrade-fixture.mjs';
import { withReferenceComponents } from './reference-recovery.mjs';
import { compatibleOutput } from './compatible-output.mjs';

const oldWrite = "localStorage.setItem(document.body.dataset.themeKey || 'site-theme', theme)";
const newWrite = "localStorage.setItem(document.body.dataset.themeKey ?? 'site-theme', theme)";
const oldFavicon = "faviconPath = '/favicon.svg'";
const newFavicon = "faviconPath = import.meta.env.BASE_URL.replace(/\\/+$/, '') + '/favicon.svg'";
const metadataUrls = String.raw`const metadataUrl = (path: string) => new URL(origin.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')).href;
const canonicalUrl = metadataUrl(canonicalPath);`;
const syncMarker = "sync(); preference.addEventListener('change', sync);";
const restoredSync = "window.addEventListener('pageshow', event => {if (!event.persisted) return; try {const saved = localStorage.getItem(document.body.dataset.themeKey ?? 'site-theme'); if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved; else delete document.documentElement.dataset.theme;} catch {} sync();});";

// Authenticate the entire source, admitting only the reviewed deltas.
export function assertLayoutRuntimeDelta(candidate, historical) {
  const original = historical.toString('utf8');
  assert.equal(original.split(oldWrite).length - 1, 1, 'One historical theme write');
  assert.equal(original.split(oldFavicon).length - 1, 1, 'One historical favicon default');
  assert.equal(original.split(syncMarker).length - 1, 1, 'One historical theme sync marker');
  const propsEnd = ' = Astro.props;';
  for (const [token, count] of [[propsEnd, 1], ['origin + canonicalPath', 2], ['origin + imagePath', 1]]) {
    assert.equal(original.split(token).length - 1, count, 'Historical Layout marker: ' + token);
  }
  const expected = Buffer.from(original
    .replace(oldWrite, newWrite)
    .replace(oldFavicon, newFavicon)
    .replace(syncMarker, syncMarker + '\n' + restoredSync)
    .replace(propsEnd, () => propsEnd + '\n' + metadataUrls)
    .replaceAll('origin + canonicalPath', 'canonicalUrl')
    .replace('origin + imagePath', 'metadataUrl(imagePath)'));
  assert.deepEqual(candidate, expected, 'Only the reviewed Layout changes are admitted');
  return { historicalSha256: sha256(historical), candidateSha256: sha256(candidate) };
}

// Authenticate the entire Header against the historical source. Only the
// reviewed conditional landmark and its theme-only container are admitted.
export function assertHeaderRuntimeDelta(candidate, historical) {
  const original = historical.toString('utf8');
  const marker = "---\n<header class:list=";
  const oldOpen = '<nav aria-label={navigationLabel}>';
  const newOpen = '<Navigation class={hasNavigation ? undefined : "still-header-controls"} aria-label={hasNavigation ? navigationLabel : undefined}>';
  for (const token of [marker, oldOpen, '</nav>']) {
    assert.equal(original.split(token).length - 1, 1, 'One historical Header marker: ' + token);
  }
  const expected = original.replace(marker, "const hasNavigation = links.length > 0 || Astro.slots.has('navigation');\nconst Navigation = hasNavigation ? 'nav' : 'div';\n---\n<header class:list=")
    .replace(oldOpen, newOpen).replace('</nav>', '</Navigation>');
  assert.deepEqual(candidate, Buffer.from(expected), 'Only the reviewed Header landmark delta may change');
  return { historicalSha256: sha256(historical), candidateSha256: sha256(candidate) };
}

// Build a historical component reference without normalizing HTML or scripts,
// then restore both production components and verify the complete output.
export async function layoutReferenceOutput(consumer, historical, historicalHeader, options = {}) {
  const src = path.join(consumer, 'node_modules', stillName, 'src');
  const layout = path.join(src, 'Layout.astro');
  const header = path.join(src, 'Header.astro');
  const candidate = await readFile(layout);
  const candidateHeader = await readFile(header);
  const source = assertLayoutRuntimeDelta(candidate, historical);
  const headerSource = assertHeaderRuntimeDelta(candidateHeader, historicalHeader);
  const output = await snapshot(path.join(consumer, 'dist'));
  const consumerSource = await snapshot(consumer, { ignoreGenerated: true });
  const components = [
    { name: 'Layout', production: candidate, historical },
    { name: 'Header', production: candidateHeader, historical: historicalHeader },
  ];
  const reference = await withReferenceComponents(src, components, async () => {
    run('npm', ['run', 'build'], consumer);
    return compatibleOutput(path.join(consumer, 'dist'), options);
  }, async () => {
    run('npm', ['run', 'build'], consumer);
    assert.deepEqual(await readFile(layout), candidate, 'Installed production Layout restored');
    assert.deepEqual(await readFile(header), candidateHeader, 'Installed production Header restored');
    assert.deepEqual(await snapshot(path.join(consumer, 'dist')), output, 'Production output restored byte-for-byte');
    assert.deepEqual(await snapshot(consumer, { ignoreGenerated: true }), consumerSource, 'Reference builds preserve consumer source, pins and lock');
  });
  return { output: reference, source, headerSource };
}
