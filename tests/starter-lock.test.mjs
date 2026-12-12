import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const still = '@effortlessmetrics/still';
const lockName = 'package-lock.json';

// Use a real npm pack. Substitute only the lock generation step, so the unit
// tests can control its timing and result without resolving registry packages.
for (const fault of ['failed npm', 'invalid lock', 'wrong dependency', 'wrong integrity', 'late edit']) {
  test('standalone export preserves an untrusted lockfile after ' + fault, async t => {
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'still-lock-'));
    const destination = path.join(root, 'starter');
    const file = path.join(destination, lockName);
    const originalArgs = process.argv;
    const exec = childProcess.execFileSync;
    const write = fsp.writeFile;
    let packed, expected;
    t.after(async () => {
      process.argv = originalArgs;
      t.mock.restoreAll();
      syncBuiltinESMExports();
      await fsp.rm(root, { recursive: true, force: true });
    });
    t.mock.method(childProcess, 'execFileSync', (cmd, args, options) => {
      if (args.includes('pack')) {
        const output = exec(cmd, args, options);
        [packed] = JSON.parse(output);
        return output;
      }
      assert(args.includes('--package-lock-only'));
      const app = JSON.parse(fs.readFileSync(path.join(destination, 'package.json')));
      const packages = { '': app };
      for (const [name, version] of Object.entries({ ...app.dependencies, ...app.devDependencies })) {
        packages['node_modules/' + name] = { version };
      }
      packages['node_modules/' + still] = {
        version: packed.version, integrity: packed.integrity, resolved: app.dependencies[still],
      };
      if (fault === 'wrong integrity') packages['node_modules/' + still].integrity = 'sha512-invalid';
      if (fault === 'wrong dependency') packages[''].dependencies.astro = '1.0.0';
      const lock = { name: app.name, version: app.version, lockfileVersion: 3, packages };
      expected = fault === 'invalid lock' ? 'incomplete' : JSON.stringify(lock);
      fs.writeFileSync(file, expected);
      if (fault === 'failed npm') throw new Error('npm failed while writing');
    });
    t.mock.method(fsp, 'writeFile', async (filename, ...args) => {
      if (fault === 'late edit' && path.basename(filename) === '.gitignore') {
        expected = 'a concurrent edit';
        await write(file, expected);
      }
      return write(filename, ...args);
    });
    syncBuiltinESMExports();
    process.argv = [originalArgs[0], 'scripts/create-starter.mjs', destination];
    await assert.rejects(import('../scripts/create-starter.mjs?' + encodeURIComponent(fault)),
      error => error instanceof AggregateError && /export entry: package-lock.json/.test(error.errors[1].message));
    assert.equal(await fsp.readFile(file, 'utf8'), expected);
    if (fault === 'late edit') assert.equal(expected, 'a concurrent edit');
  });
}
