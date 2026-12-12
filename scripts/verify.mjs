import { root, run } from './upgrade-fixture.mjs';

// Match the workflow's order and run port-sharing browser checks serially.
// Only GitHub Actions can qualify and retain a delivery for a specific run.
const verify = (task, ...args) => run('npm', ['run', task, ...args], root);
for (const task of ['check', 'test', 'verify:types', 'build', 'test:browser']) verify(task);
verify('verify:packed', '--', '--check-relocation');
verify('verify:contract');
verify('verify:upgrade');
