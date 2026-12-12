import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withVerificationDirectory } from '../scripts/reference-recovery.mjs';

const prefix = path.join(tmpdir(), 'still-verifier-recovery-');

test('temporary consumers are removed after success and ordinary failures', async () => {
  for (const failure of [null, new Error('reference'), new AggregateError([new Error('build'), new Error('rebuild')])]) {
    let directory;
    const run = withVerificationDirectory(prefix, async temporary => {
      directory = temporary;
      await fsp.writeFile(path.join(temporary, 'file'), 'contents');
      if (failure) throw failure;
      return 'verified';
    });
    if (failure) await assert.rejects(run, error => error === failure);
    else assert.equal(await run, 'verified');
    await assert.rejects(fsp.access(directory), { code: 'ENOENT' });
  }
});

test('enclosing cleanup preserves even nested recovery failures and their original cause', async t => {
  const cause = new Error('restore failed');
  let failure, backup;
  await assert.rejects(withVerificationDirectory(prefix, async directory => {
    t.after(() => fsp.rm(directory, { recursive: true, force: true }));
    backup = path.join(directory, 'production-Header.astro');
    await fsp.writeFile(backup, 'saved');
    const recovery = Object.assign(new Error('retain', { cause }), { recoveryHeader: backup });
    failure = new AggregateError([new Error('reference'), new AggregateError([recovery])]);
    throw failure;
  }), error => error === failure && error.errors[1].errors[0].cause === cause);
  assert.equal(await fsp.readFile(backup, 'utf8'), 'saved');
});

test('cleanup failure stays visible without masking a qualification failure', async t => {
  const cleanup = new Error('cleanup failed');
  const original = fsp.rm;
  t.mock.method(fsp, 'rm', async () => { throw cleanup; });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const failure of [null, new Error('reference')]) {
    const run = withVerificationDirectory(prefix, async temporary => {
      t.after(() => original(temporary, { recursive: true, force: true }));
      if (failure) throw failure;
    });
    await assert.rejects(run, error => {
      if (!failure) return error === cleanup;
      return error instanceof AggregateError && error.errors[0] === failure && error.errors[1] === cleanup;
    });
  }
});
