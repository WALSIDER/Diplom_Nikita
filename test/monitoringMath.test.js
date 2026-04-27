import test from 'node:test';
import assert from 'node:assert/strict';

import { deriveCheckOutcome } from '../src/lib/monitoringMath.js';

test('deriveCheckOutcome keeps healthy site up on first probe', () => {
  const site = {
    intervalSec: 120,
    modules: ['availability', 'latency', 'tls', 'content'],
    baselineMs: null,
    deviationMs: null,
    consecutiveFailures: 0
  };

  const probe = {
    state: 'up',
    issue: null,
    totalMs: 320,
    certDaysLeft: 90
  };

  const outcome = deriveCheckOutcome(site, probe);

  assert.equal(outcome.state, 'up');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.adaptiveIntervalSec, 120);
  assert.equal(outcome.baselineMs, 320);
});

test('deriveCheckOutcome marks latency spike as degraded', () => {
  const site = {
    intervalSec: 120,
    modules: ['availability', 'latency'],
    baselineMs: 200,
    deviationMs: 25,
    consecutiveFailures: 0
  };

  const probe = {
    state: 'up',
    issue: null,
    totalMs: 420,
    certDaysLeft: null
  };

  const outcome = deriveCheckOutcome(site, probe);

  assert.equal(outcome.state, 'degraded');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.latencyState, 'spike');
  assert.equal(outcome.adaptiveIntervalSec, 60);
});

test('deriveCheckOutcome accelerates retry after failure', () => {
  const site = {
    intervalSec: 90,
    modules: ['availability'],
    baselineMs: 220,
    deviationMs: 30,
    consecutiveFailures: 1
  };

  const probe = {
    state: 'down',
    issue: 'timeout',
    totalMs: null,
    certDaysLeft: null
  };

  const outcome = deriveCheckOutcome(site, probe);

  assert.equal(outcome.state, 'down');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.consecutiveFailures, 2);
  assert.equal(outcome.adaptiveIntervalSec, 30);
});
