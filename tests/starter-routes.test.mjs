import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://docs.example';
const pages = ['/', '/workshops/', '/project-support/', '/contact/'];

function elements(html) {
  const result = [];
  function visit(node) {
    if (node.tagName) {
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
      result.push({ tag: node.tagName, ...attrs });
    }
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(parse(html));
  return result;
}

for (const [base, production] of [['/', false], ['/projects/clear-current', true], ['/projects/clear-current/', false]]) {
  test('starter links and metadata at ' + base + (production ? ' in production' : ' in preview'), async t => {
    const project = await mkdtemp(path.join(tmpdir(), 'still-routes-'));
    t.after(() => rm(project, { recursive: true, force: true }));
    for (const entry of ['src', 'public', 'package.json', 'astro.config.mjs', 'tsconfig.json']) {
      await cp(path.join(root, 'starter', entry), path.join(project, entry), { recursive: true });
    }
    const modules = path.join(project, 'node_modules');
    await cp(path.join(root, 'packages/still'), path.join(modules, '@effortlessmetrics/still'), { recursive: true });
    await symlink(path.join(root, 'node_modules/astro'), path.join(modules, 'astro'), 'junction');
    execFileSync(process.execPath, [path.join(root, 'node_modules/astro/bin/astro.mjs'),
      'build', '--root', project, '--base', base, '--site', origin], {
      cwd: project, env: { ...process.env, PUBLIC_SITE_ENV: production ? 'production' : 'preview', ASTRO_TELEMETRY_DISABLED: '1' },
    });
    const output = file => readFile(path.join(project, 'dist', file), 'utf8');
    const prefix = base.replace(/\/$/, '');
    const links = pages.map(route => prefix + route);
    for (const route of [...pages, '/404.html']) {
      const missing = route === '/404.html';
      const html = await output(missing ? '404.html' : route.slice(1) + 'index.html');
      const document = elements(html);
      const anchors = document.filter(node => node.tag === 'a').map(node => node.href);
      const actions = route === '/' ? links.slice(1)
        : missing || route === '/contact/' ? [prefix + '/'] : [prefix + '/contact/'];
      assert.deepEqual(anchors, ['#main', ...links, ...actions, prefix + '/contact/'], route);
      assert.equal(document.find(node => node.rel === 'icon').href, prefix + '/favicon.svg');
      assert.equal(document.find(node => node.rel === 'canonical').href, origin + prefix + route);
      assert.equal(document.find(node => node.property === 'og:url').content, origin + prefix + route);
      assert.equal(document.find(node => node.name === 'robots').content,
        production && !missing ? 'index,follow' : 'noindex,nofollow');
      const css = document.find(node => node.rel === 'stylesheet').href;
      assert(css.startsWith(prefix + '/_astro/'));
      const styles = await output(css.slice(prefix.length + 1));
      for (const font of ['IBMPlexSans.ttf', 'IBMPlexMono-Regular.ttf']) {
        assert(styles.includes(prefix + '/fonts/' + font));
      }
    }
    const sitemap = await output('sitemap.xml');
    assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]),
      links.map(href => origin + href));
    assert.equal(await output('robots.txt'), production
      ? 'User-agent: *\nAllow: /\nSitemap: ' + origin + prefix + '/sitemap.xml\n'
      : 'User-agent: *\nDisallow: /\n');
  });
}
