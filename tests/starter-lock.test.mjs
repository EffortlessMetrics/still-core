import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const still = '@effortlessmetrics/still';

// Pack the real package. Simulate registry resolution so the tests can control
// the precise point at which npm fails or someone claims a destination path.
for (const fault of ['failed npm', 'invalid lock', 'wrong dependency', 'wrong integrity',
  'missing transitive package', 'archive claim', 'lock claim', 'late edit']) {
  test('standalone export refuses ' + fault, async t => {
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'still-lock-'));
    const destination = path.join(root, 'starter');
    const file = path.join(destination, 'package-lock.json');
    const originalArgs = process.argv;
    const exec = childProcess.execFileSync;
    const write = fsp.writeFile;
    let packed, claimed, checked = false;
    const claim = filename => {
      fs.writeFileSync(filename, 'concurrent edit', { flag: 'wx' });
      claimed = filename;
    };
    t.after(async () => {
      process.argv = originalArgs;
      t.mock.restoreAll();
      syncBuiltinESMExports();
      await fsp.rm(root, { recursive: true, force: true });
    });
    t.mock.method(childProcess, 'execFileSync', (cmd, args, options) => {
      if (args.includes('pack')) {
        if (fault === 'archive claim') claim(path.join(destination, 'vendor/effortlessmetrics-still-0.2.2.tgz'));
        const output = exec(cmd, args, options);
        [packed] = JSON.parse(output);
        return output;
      }
      assert(args.includes('--ignore-scripts'));
      if (args.includes('ci')) {
        assert(args.includes('--dry-run'));
        checked = true;
        if (fault === 'missing transitive package') throw new Error('Missing dependency from lock');
        return;
      }
      assert(args.includes('--package-lock-only'));
      if (fault === 'failed npm' || fault === 'lock claim') claim(file);
      const app = JSON.parse(fs.readFileSync(path.join(options.cwd, 'package.json')));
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
      fs.writeFileSync(path.join(options.cwd, 'package-lock.json'),
        fault === 'invalid lock' ? 'incomplete' : JSON.stringify(lock));
      if (fault === 'failed npm') throw new Error('npm failed while writing');
    });
    t.mock.method(fsp, 'writeFile', async (filename, ...args) => {
      if (fault === 'late edit' && path.basename(filename) === '.gitignore') {
        await write(file, 'concurrent edit');
        claimed = file;
      }
      return write(filename, ...args);
    });
    syncBuiltinESMExports();
    process.argv = [originalArgs[0], 'scripts/create-starter.mjs', destination];
    await assert.rejects(import('../scripts/create-starter.mjs?' + encodeURIComponent(fault)), error => {
      if (fault === 'late edit' || fault === 'failed npm') return error instanceof AggregateError;
      if (fault.endsWith('claim')) return error.code === 'EEXIST';
      if (fault === 'invalid lock') return error instanceof SyntaxError;
      if (fault === 'missing transitive package') return checked && /Missing dependency/.test(error.message);
      return error instanceof assert.AssertionError;
    });
    if (['failed npm', 'archive claim', 'lock claim', 'late edit'].includes(fault)) {
      assert.equal(await fsp.readFile(claimed, 'utf8'), 'concurrent edit');
    } else {
      await assert.rejects(fsp.lstat(destination), { code: 'ENOENT' });
    }
  });
}
