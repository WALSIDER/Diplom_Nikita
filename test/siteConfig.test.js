import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSiteInput, parseModules } from '../src/lib/siteConfig.js';

test('normalizeSiteInput adds protocol and profile defaults', () => {
  const normalized = normalizeSiteInput({
    url: 'example.com',
    profile: 'fast',
    modules: ['availability']
  });

  assert.equal(normalized.url, 'https://example.com/');
  assert.equal(normalized.profile, 'fast');
  assert.equal(normalized.intervalSec, 30);
  assert.equal(normalized.timeoutMs, 4000);
  assert.deepEqual(normalized.modules, ['availability']);
});

test('parseModules returns sane defaults for broken payload', () => {
  assert.deepEqual(parseModules('not-json'), ['availability', 'latency']);
});
