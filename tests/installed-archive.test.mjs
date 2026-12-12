import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { integrity, run, sha256, verifyInstalled } from '../scripts/upgrade-fixture.mjs';

async function sample(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'still-installed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = '@example/consumer';
  const version = '1.0.0';
  const file = 'vendor/example.tgz';
  const pin = 'file:' + file;
  const installed = path.join(root, 'node_modules', name);
  const manifest = { name, version };
  const source = path.join(root, 'package');
  await mkdir(path.join(source, 'src'), { recursive: true });
  await mkdir(path.join(root, 'vendor'));
  await writeFile(path.join(source, 'package.json'), JSON.stringify(manifest));
  await writeFile(path.join(source, 'src/item'), Buffer.from([0, 255, 254]));
  run('tar', ['-czf', file, 'package/package.json', 'package/src/item'], root);
  await cp(source, installed, { recursive: true });
  const bytes = await readFile(path.join(root, file));
  const receipt = { archives: { [name]: { version, file, sha256: sha256(bytes) } } };
  const app = { dependencies: { [name]: pin } };
  const lock = { packages: {
    '': app,
    ['node_modules/' + name]: { resolved: pin, version, integrity: integrity(bytes) },
  } };
  for (const [filename, data] of Object.entries({
    'package.json': app, 'package-lock.json': lock, 'STARTER-DELIVERY.json': receipt,
  })) await writeFile(path.join(root, filename), JSON.stringify(data));
  const check = () => verifyInstalled(root, name);
  assert.deepEqual((await check()).manifest, manifest);
  return { installed, root, check };
}

test('installed package verification covers unlisted files even under generated-looking paths', async t => {
  const { installed, check } = await sample(t);
  for (const file of ['__proto__', 'constructor', 'src/dist/item', '.astro/item', 'node_modules/extra/package.json']) {
    const extra = path.join(installed, file);
    await mkdir(path.dirname(extra), { recursive: true });
    await writeFile(extra, 'unlisted');
    await assert.rejects(check(), /inventory/, file);
    await rm(extra);
  }
  await check();
  await writeFile(path.join(installed, 'src/item'), Buffer.from([0, 254, 255]));
  await assert.rejects(check(), /source hash|bytes differ/);
});

test('installed payloads cannot substitute a linked package inside the consumer', async t => {
  const { root, installed, check } = await sample(t);
  const target = path.join(root, 'other-install');
  await rename(installed, target);
  await symlink(target, installed, 'junction');
  await assert.rejects(check(), /linked|symlink/);
  assert.deepEqual(await readFile(path.join(target, 'src/item')), Buffer.from([0, 255, 254]));
});

test('installed payloads cannot substitute a linked subtree containing identical bytes', async t => {
  const { root, installed, check } = await sample(t);
  const link = path.join(installed, 'src');
  const target = path.join(root, 'other-source');
  await rename(link, target);
  await symlink(target, link, 'junction');
  await assert.rejects(check(), /symlink/);
});

test('installed pins must agree with the receipt, lockfile and actual archive', async t => {
  const { root, check } = await sample(t);
  const lockPath = path.join(root, 'package-lock.json');
  const original = await readFile(lockPath, 'utf8');
  const name = '@example/consumer';
  for (const [field, value] of [['version', '0.0.1'], ['integrity', 'sha512-invalid'], ['resolved', 'file:other.tgz']]) {
    const lock = JSON.parse(original);
    lock.packages['node_modules/' + name][field] = value;
    await writeFile(lockPath, JSON.stringify(lock));
    await assert.rejects(check(), assert.AssertionError);
  }
  await writeFile(lockPath, original);
  const archive = path.join(root, 'vendor/example.tgz');
  await writeFile(archive, 'substituted');
  await assert.rejects(check(), /archive SHA256/);
});
