import test from 'node:test';
import { parse } from 'parse5';
import assert from 'node:assert/strict';
import { copyFile, cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const layout = fileURLToPath(new URL('../packages/still/src/Layout.astro', import.meta.url));

test('default favicon follows Astro base while explicit favicon paths stay unchanged', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'still-base-'));
  try {
    await symlink(path.join(root, 'node_modules'), path.join(project, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    await mkdir(path.join(project, 'src/pages'), { recursive: true });
    await copyFile(layout, path.join(project, 'src/Layout.astro'));
    await writeFile(path.join(project, 'src/pages/index.astro'), `---\nimport Layout from '../Layout.astro';\n---\n<Layout title="Test" description="Test" origin="https://example.invalid" />`);
    await writeFile(path.join(project, 'src/pages/custom.astro'), `---\nimport Layout from '../Layout.astro';\n---\n<Layout title="Test" description="Test" origin="https://example.invalid" faviconPath="/custom.svg" />`);
    for (const [base, trailingSlash, expected] of [['/', 'ignore', '/favicon.svg'], ['/nested', 'never', '/nested/favicon.svg'], ['/nested/', 'always', '/nested/favicon.svg']]) {
      await writeFile(path.join(project, 'astro.config.mjs'), `export default { base: ${JSON.stringify(base)}, trailingSlash: ${JSON.stringify(trailingSlash)} };`);
      execFileSync(process.execPath, [path.join(root, 'node_modules/astro/bin/astro.mjs'), 'build', '--root', project], { cwd: project, stdio: 'pipe', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
      const page = await readFile(path.join(project, 'dist/index.html'), 'utf8');
      const custom = await readFile(path.join(project, 'dist/custom/index.html'), 'utf8');
      assert.match(page, new RegExp(`rel="icon"[^>]*href="${expected}"`));
      assert.match(custom, /rel="icon"[^>]*href="\/custom\.svg"/);
    }
  } finally { await rm(project, { recursive: true, force: true }); }
});

test('canonical and card paths stay on the configured site and preserve path case', async t => {
  const project = await mkdtemp(path.join(tmpdir(), 'still-metadata-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  // Astro resolves Layout's virtual script relative to the consumer root.
  const modules = path.join(project, 'node_modules');
  await cp(path.join(root, 'packages/still'), path.join(modules, '@effortlessmetrics/still'), { recursive: true });
  await symlink(path.join(root, 'node_modules/astro'), path.join(modules, 'astro'), 'junction');
  await mkdir(path.join(project, 'src/pages'), { recursive: true });
  const origin = 'https://Docs.Example:8443';
  const base = 'https://docs.example:8443';
  const cases = [
    ['relative', { origin, canonicalPath: 'Offers/June/', imagePath: 'Images/OG.png?v=A&size=XL', imageAlt: 'Offers & prices' },
      '/Offers/June/', '/Images/OG.png?v=A&size=XL'],
    ['rooted', { origin: origin + '/', canonicalPath: '/Offers/', imagePath: '/OG.png' }, '/Offers/', '/OG.png'],
    ['local', { origin, canonicalPath: '//other.example/', imagePath: '//other.example/card.png' },
      '/other.example/', '/other.example/card.png'],
    ['summary', { origin }, '/', undefined],
  ];
  for (const [name, props] of cases) {
    await writeFile(path.join(project, 'src/pages', name + '.astro'), `---
import Layout from '@effortlessmetrics/still/layout';
const props = ${JSON.stringify(props)};
---
<Layout title="Test" description="Description" {...props} />`);
  }
  execFileSync(process.execPath, [path.join(root, 'node_modules/astro/bin/astro.mjs'), 'build', '--root', project],
    { cwd: project, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  for (const [name, props, route, image] of cases) {
    const html = await readFile(path.join(project, 'dist', name, 'index.html'), 'utf8');
    const head = parse(html).childNodes.find(n => n.tagName === 'html').childNodes.find(n => n.tagName === 'head');
    const tags = head.childNodes.filter(n => n.tagName === 'meta' || n.tagName === 'link')
      .map(n => Object.fromEntries(n.attrs.map(({ name, value }) => [name, value])));
    const values = key => tags.filter(tag => (tag.property ?? tag.name) === key).map(tag => tag.content);
    assert.deepEqual(tags.filter(tag => tag.rel === 'canonical').map(tag => tag.href), [base + route], name);
    assert.deepEqual(values('og:url'), [base + route], name);
    assert.deepEqual(values('og:image'), image ? [base + image] : [], name);
    assert.deepEqual(values('og:image:alt'), image ? [props.imageAlt ?? 'Test'] : [], name);
    assert.deepEqual(values('twitter:card'), [image ? 'summary_large_image' : 'summary'], name);
  }
});
