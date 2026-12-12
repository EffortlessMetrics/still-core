import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from './upgrade-fixture.mjs';

// Both the historical upgrade and the live transition check require the
// diagnostics, runtime entries, receipt and actual emitted bytes to agree.
export async function authenticateWorker(directory, program, receipt) {
  const one = pattern => {
    const matches = [...program.matchAll(pattern)];
    assert.equal(matches.length, 1, 'Expected one generated worker field: ' + pattern);
    return matches[0];
  };
  const revision = one(/(?:^|[;\n])(const REVISION=("[a-f0-9]{20}");)/g);
  const urls = one(/(?:^|[;\n])(const URLS=(\[[^\n]*?\]);)/g);
  const digests = one(/(?:^|[;\n])(const DIGESTS=(\{[^\n]*?\});)/g);
  const call = one(/\nOfflineRuntime\.installWorker\(([^\n]+),(\[[^\n]+\]),REVISION,PREFIX\);$/g);
  assert.equal(receipt.revision, JSON.parse(revision[2]), 'Receipt must identify the emitted worker generation');
  assert.deepEqual(receipt.urls, JSON.parse(urls[2]));
  const digestMap = JSON.parse(digests[2]);
  assert.deepEqual(Object.keys(digestMap), receipt.urls);
  const entries = JSON.parse(call[2]);
  assert.deepEqual(entries, Object.entries(digestMap).map(([url, digest]) => ({ url, digest })), 'Runtime entries must equal authenticated diagnostic corpus');
  assert.equal(receipt.resources, receipt.urls.length);
  assert.equal(receipt.files, receipt.urls.length);
  let bytes = 0, largestHtmlBytes = 0;
  const resources = [];
  for (const url of receipt.urls) {
    assert(/^\/[\w./-]*$/.test(url) && !url.includes('..') && !url.includes('//'), 'Expected a local worker URL');
    const relative = url.slice(1) + (url.endsWith('/') ? 'index.html' : '');
    const body = await readFile(path.join(directory, relative));
    const digest = sha256(body);
    assert.equal(digestMap[url], digest, 'Worker digest must authenticate emitted body: ' + url);
    bytes += body.length;
    if (relative.endsWith('.html')) largestHtmlBytes = Math.max(largestHtmlBytes, body.length);
    resources.push({ url, relative, digest });
  }
  assert.equal(receipt.bytes, bytes, 'Receipt byte total must equal emitted corpus');
  assert.equal(receipt.largestHtmlBytes, largestHtmlBytes);
  return { revision, urls, digests, call, resources, digestMap };
}
