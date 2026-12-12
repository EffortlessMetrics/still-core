import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { exportDestination, withExportDirectory } from './export-directory.mjs';
import { withVerificationDirectory } from './reference-recovery.mjs';
import { json, reviewedPackage, root, run, sha256, snapshot, stillName, verifyArchiveInstall } from './upgrade-fixture.mjs';

const { values } = parseArgs({ options: {
  export: { type: 'string' },
  'check-relocation': { type: 'boolean' },
} });
const retain = values.export !== undefined;
assert(!(retain && values['check-relocation']), 'Choose either --export or --check-relocation');
// Keep an ephemeral relocation outside the original consumer's cleanup scope.
// Only the exporter knows which files it can safely remove after a failure.
const target = retain ? await exportDestination(root, values.export)
  : values['check-relocation'] ? path.join(tmpdir(), 'still-relocated-' + randomUUID()) : undefined;
run(process.execPath, ['scripts/audit-boundary.mjs'], root);
run(process.execPath, ['scripts/verify-starter-paths.mjs'], root);

const reviewed = await reviewedPackage();

async function checkInstallation(consumer) {
  const receipt = await json(path.join(consumer, 'STARTER-DELIVERY.json'));
  assert(receipt.library.startsWith('file:vendor/'), 'Retain the local package archive');
  const delivery = { file: receipt.library.slice('file:'.length), sha256: receipt.sha256 };
  const verified = await verifyArchiveInstall(consumer, stillName, delivery, reviewed);
  assert.equal(verified.manifest.repository.url, 'git+https://github.com/EffortlessMetrics/still-core.git');
  assert.equal(verified.manifest.homepage, 'https://github.com/EffortlessMetrics/still-core#readme');
  return verified;
}

async function qualify(consumer, original, assertOwned) {
  run('npm', ['ci', '--no-audit', '--no-fund'], consumer);
  await assertOwned?.();
  const verified = await checkInstallation(consumer);
  for (const command of ['check', 'build']) {
    run('npm', ['run', command], consumer);
    await assertOwned?.();
  }
  run('npm', ['run', 'test:browser'], root, { ...process.env, STILL_PACKED_CONSUMER: consumer });
  await assertOwned?.();
  assert.deepEqual(await snapshot(consumer, { ignoreGenerated: true }), original,
    'Installed checks must preserve the source, notices, receipt, lock and archive');
  return verified;
}

async function qualifyRelocation(relocated, original, assertOwned) {
  let failure;
  try {
    await qualify(relocated, original, assertOwned);
  } catch (error) {
    failure = error;
  }
  try {
    // These generated roots were absent from the verified delivery on entry.
    for (const name of ['node_modules', 'dist', '.astro']) {
      await assertOwned();
      await rm(path.join(relocated, name), { recursive: true, force: true });
    }
  } catch (cleanup) {
    if (failure) throw new AggregateError([failure, cleanup], 'Verification and build output cleanup failed');
    throw cleanup;
  }
  if (failure) throw failure;
}

const instructions = `# Still standalone starter candidate

Keep the consumer directory, vendor archive, manifest, lockfile and receipt together. With Node 24.19 or newer within major 24, enter consumer and run npm ci, npm run check, npm run build and npm run dev. The neutral starter defaults to noindex and a disabled contact form. Review its configuration and content before any separately authorized deployment.
`;

async function exportPortable(consumer, original) {
  await withExportDirectory(root, target, async (directory, { createChild, assertOwned, expectFiles }) => {
    const relocated = await createChild('consumer');
    expectFiles(original, 'consumer/');
    await writeFile(path.join(directory, 'README.md'), instructions, { flag: 'wx' });
    expectFiles({ 'README.md': sha256(instructions) });
    // Only copy the original delivery. Installed dependencies and build output
    // never cross into the portable tree.
    for (const file of Object.keys(original)) {
      const output = path.join(relocated, file);
      await mkdir(path.dirname(output), { recursive: true });
      await copyFile(path.join(consumer, file), output, constants.COPYFILE_EXCL);
    }
    await assertOwned();
    assert.deepEqual(await snapshot(relocated), original, 'Exact relocated source before installation');
    await qualifyRelocation(relocated, original, assertOwned);
    assert.deepEqual(await snapshot(relocated), original, 'Exact portable delivery after qualification');
  }, { retain });
  if (retain) console.log('Portable starter exported. Run npm ci, npm run check and npm run build in its consumer directory.');
  else console.log('Temporary relocation verified and removed.');
}

await withVerificationDirectory(path.join(tmpdir(), 'still-packed-'), async temporary => {
  const consumer = path.join(temporary, 'consumer');
  run(process.execPath, ['scripts/create-starter.mjs', consumer], root);
  const original = await snapshot(consumer);
  run('npm', ['install', '--no-audit', '--no-fund'], consumer);
  await checkInstallation(consumer);
  const verified = await qualify(consumer, original);
  if (target) await exportPortable(consumer, original);
  console.log(JSON.stringify({
    version: verified.manifest.version, files: Object.keys(reviewed), sha256: verified.sha256,
    isolatedInstall: 'passed', lockedReinstall: 'passed', payload: 'passed',
    types: 'passed', build: 'passed', browser: 'passed',
  }, null, 2));
  console.log('Historical exporter qualified. Run npm run verify:upgrade for the frozen thin-starter upgrade proof.');
});
