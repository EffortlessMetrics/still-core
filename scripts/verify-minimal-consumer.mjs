import assert from 'node:assert/strict';
import workspace from '../package.json' with { type: 'json' };
import { mkdir, readFile, writeFile, copyFile, cp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { assertConsumerUpgradeScope, assertPropRejections, assertReviewedExports, assertHistoricalExports } from './minimal-consumer-contract.mjs';
import { withVerificationDirectory } from './reference-recovery.mjs';
import { compatibleOutput } from './compatible-output.mjs';
import { layoutReferenceOutput } from './layout-runtime-delta.mjs';
import { browserContract } from './minimal-consumer-browser.mjs';
import { authenticateArchive, fixture, root, stillName, sha256, json, run, hashFiles, snapshot } from './upgrade-fixture.mjs';

const invalidProps = {
  layout: '<Component description="Contract" origin="https://example.invalid" />', // required title
  header: '<Component brand={123} />', footer: '<Component label={123} />',
  page: '<Component compact="invalid" />', opening: '<Component class={123} />',
  section: '<Component label={123} />', 'offer-grid': '<Component class={123} />',
  offer: '<Component class={123} />', action: '<Component href={123} />',
  'service-page': '<Component id={123} />', 'service-columns': '<Component columns={4} />',
  'service-offer': '<Component />', // required headingId
};
const source = path.join(root, 'tests/fixtures/minimal-consumer');
const provenance = await json(path.join(fixture, 'PROVENANCE.json'));
await authenticateArchive(path.join(fixture, provenance.historicalStill.archive), provenance.historicalStill, 'package/');

async function qualify(consumer, version, archive, expectedFiles, reviewedExports, supportsDividers, themeStorageFixed = false) {
  const frozen = await snapshot(consumer, { ignoreGenerated: true });
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  const installed = path.join(consumer, 'node_modules', stillName);
  assert((await realpath(installed)).startsWith((await realpath(consumer)) + path.sep), 'No producer workspace link');
  const manifest = await json(path.join(installed, 'package.json'));
  assert.equal(manifest.version, version);
  assertReviewedExports(manifest.exports, reviewedExports);
  assert.equal(manifest.dependencies, undefined, 'Astro is the only runtime peer; no hidden runtime dependencies');
  assert.deepEqual(manifest.peerDependencies, { astro: '^7.3.5' });
  assert.deepEqual(await snapshot(installed), expectedFiles, 'Exact installed payload and assets');
  const resolver = `import assert from 'node:assert/strict';\n${Object.keys(reviewedExports).map(name => `assert(import.meta.resolve(${JSON.stringify(stillName + name.slice(1))}).startsWith(new URL('./node_modules/', import.meta.url).href));`).join('\n')}\nassert.throws(() => import.meta.resolve('${stillName}/src/Layout.astro'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });`;
  await writeFile(path.join(consumer, 'resolve.mjs'), resolver);
  run(process.execPath, ['resolve.mjs'], consumer);
  await rm(path.join(consumer, 'resolve.mjs'));
  run('npm', ['run', 'check'], consumer);
  const negative = path.join(consumer, 'src/pages/invalid');
  await mkdir(negative);
  const negativeNames = Object.keys(invalidProps).filter(name => Object.hasOwn(reviewedExports, './' + name));
  try {
    for (const name of negativeNames) { const markup = invalidProps[name]; await writeFile(path.join(negative, name + '.astro'), `---\nimport Component from '${stillName}/${name}';\n---\n${markup}\n`); }
    const command = process.platform === 'win32' ? process.execPath : 'npm';
    const args = process.platform === 'win32' ? [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), 'run', 'check'] : ['run', 'check'];
    const result = spawnSync(command, args, { cwd: consumer, env: process.env, encoding: 'utf8' });
    const diagnostics = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
    assert.equal(result.status, 1, 'Invalid props must fail type checking: ' + diagnostics);
    assertPropRejections(diagnostics, negativeNames);
    console.log(`Rejected invalid props on all ${negativeNames.length} installed components (${version}).`);
  } finally { await rm(negative, { recursive: true, force: true }); }
  run('npm', ['run', 'build'], consumer);
  const browserReport = await browserContract(consumer, source, supportsDividers, themeStorageFixed);
  assert.deepEqual(await snapshot(consumer, { ignoreGenerated: true }), frozen, 'Qualification must preserve consumer source, pins and lock');
  return { version, archiveSha256: sha256(await readFile(archive)), output: await compatibleOutput(path.join(consumer, 'dist')), install: 'passed', exports: 'passed', payload: 'passed', validTypes: 'passed', invalidTypes: 'passed', browserAssetsRuntime: 'passed', dividers: supportsDividers ? 'passed' : 'missing control confirmed', ...browserReport };
}

await withVerificationDirectory(path.join(tmpdir(), 'still-minimal-'), async temporary => {
  const consumer = path.join(temporary, 'consumer');
  await cp(source, consumer, { recursive: true });
  await mkdir(path.join(consumer, 'vendor'));
  const historical = 'vendor/effortlessmetrics-still-0.2.0.tgz';
  await copyFile(path.join(fixture, provenance.historicalStill.archive), path.join(consumer, historical));
  const manifest = { name: 'independent-still-consumer', private: true, type: 'module', license: 'UNLICENSED', scripts: { check: 'astro check', build: 'astro build' }, dependencies: { [stillName]: 'file:' + historical, astro: workspace.devDependencies.astro }, overrides: workspace.overrides, devDependencies: { '@astrojs/check': '0.9.10', typescript: '6.0.3' } };
  await writeFile(path.join(consumer, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  const historicalManifest = JSON.parse(execFileSync('tar', ['-xOf', path.join(fixture, provenance.historicalStill.archive), 'package/package.json'], { encoding: 'utf8' }));
  const currentManifest = await json(path.join(root, 'packages/still/package.json'));
  assertHistoricalExports(currentManifest.exports, historicalManifest.exports);
  const components = Object.entries(currentManifest.exports).filter(([, entry]) => (typeof entry === 'string' ? entry : entry.default).endsWith('.astro')).map(([name]) => name.slice(2)).sort();
  assert.deepEqual(Object.keys(invalidProps).sort(), components, 'Every current component requires an explicit invalid-prop case');
  const baseline = await qualify(consumer, '0.2.0', path.join(consumer, historical), provenance.historicalStill.files, historicalManifest.exports, false);
  const before = await snapshot(consumer, { ignoreGenerated: true });
  const beforeLock = await json(path.join(consumer, 'package-lock.json'));
  const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', path.join(consumer, 'vendor')], path.join(root, 'packages/still'), process.env, true))[0];
  const expected = (await json(path.join(root, 'source-files.json'))).filter(file => file.startsWith('packages/still/')).map(file => file.slice(15)).sort();
  assert.deepEqual(packed.files.map(file => file.path).sort(), expected, 'Reviewed archive inventory');
  const current = 'vendor/' + packed.filename;
  run('npm', ['install', './' + current, '--package-lock-only', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
  const newManifest = await json(path.join(consumer, 'package.json'));
  manifest.dependencies[stillName] = 'file:' + current;
  assert.deepEqual(newManifest, manifest, 'Only Still dependency pin changes');
  const newLock = await json(path.join(consumer, 'package-lock.json'));
  beforeLock.packages[''].dependencies[stillName] = newLock.packages[''].dependencies[stillName];
  beforeLock.packages['node_modules/' + stillName] = newLock.packages['node_modules/' + stillName];
  assert.deepEqual(newLock, beforeLock, 'Only Still lock entries change');
  const after = await snapshot(consumer, { ignoreGenerated: true });
  assertConsumerUpgradeScope(before, after, current);
  const currentFiles = await hashFiles(path.join(root, 'packages/still'), expected);
  const candidate = await qualify(consumer, packed.version, path.join(consumer, current), currentFiles, currentManifest.exports, true, true);
  const historicalLayout = execFileSync('tar', ['-xOf', path.join(fixture, provenance.historicalStill.archive), 'package/src/Layout.astro']);
  const historicalHeader = execFileSync('tar', ['-xOf', path.join(fixture, provenance.historicalStill.archive), 'package/src/Header.astro']);
  const reference = await layoutReferenceOutput(consumer, historicalLayout, historicalHeader);
  assert.notDeepEqual(candidate.output, reference.output, 'Production runtime delta must remain visible in output evidence');
  assert.deepEqual(reference.output, baseline.output, 'Only bundled CSS bytes and their exact HTML URLs may change');
  assert.deepEqual(candidate.defaultGeometry, baseline.defaultGeometry, 'Default columns, cards, footer, actions and prices remain unchanged');
  for (const report of [baseline, candidate]) { report.defaultGeometrySha256 = sha256(Buffer.from(JSON.stringify(report.defaultGeometry))); delete report.defaultGeometry; }
  console.log(JSON.stringify({ sourceCommit: run('git', ['rev-parse', 'HEAD'], root, process.env, true).trim(), node: process.version, browser: process.env.STILL_BROWSER_EXECUTABLE || 'Playwright bundled Chromium', baseline, candidate, layoutRuntimeDelta: reference.source, headerRuntimeDelta: reference.headerSource, productionOutputRestoration: 'passed', dependencyLockOnlyUpgrade: 'passed', historicalReferenceStylesheetOnlyOutputChange: 'passed', defaultCompositionParity: 'passed' }, null, 2));
});
