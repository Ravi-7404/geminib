import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, start, sell, advance, keys, P, strategyCap } from '../engine.mjs';
import { snapshot, schedule, validatePlan, generateLocalBatchStrategy, retryStrategy, switchToLocalStrategy } from '../gemini.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));

function reachLot(r, n) {
  while (r.lot < n) {
    if (r.current) sell(r, 1);
    advance(r, 2);
  }
}

test('15-player strategy batching: initial 1-15, prefetch after lot 10 for 16-30, activation at 16', async () => {
  const r = newRoom('STRAT1', 'seed-strat-1');
  r.geminiRequired = true;
  start(r, 1);
  assert.equal(r.strategyWaiting, true);

  let resolvers = [];
  const mockRequest = () => new Promise(res => resolvers.push(res));

  // Initial batch 1-15
  const s1 = snapshot(r, 1);
  assert.equal(s1.firstLot, 1);
  assert.equal(s1.lastLot, 15);
  assert.equal(s1.upcoming.length, 15);

  schedule(r, () => {}, mockRequest);
  assert.equal(resolvers.length, 1);
  // RequestId has :ATTEMPT1 appended inside schedule; build matching mock response
  const s1Req = { ...s1, requestId: `${s1.requestId}:ATTEMPT${r.strategyAttempt}` };
  resolvers[0](generateLocalBatchStrategy(r, s1Req));
  await flush();
  assert.equal(r.strategyStatus, 'staged');

  advance(r, 2);
  assert.equal(r.lot, 1);
  assert.equal(r.strategyStatus, 'active');

  // Lots 1..10 should NOT trigger batch 2 yet
  reachLot(r, 10);
  schedule(r, () => {}, mockRequest);
  assert.equal(resolvers.length, 1);

  // Moving to lot 11 (after lot 10 completed) triggers prefetch for lots 16..30
  reachLot(r, 11);
  schedule(r, () => {}, mockRequest);
  assert.equal(resolvers.length, 2);
  assert.deepEqual(r.nextBatchRange, [16, 30]);

  const s2 = snapshot(r, 16);
  const s2Req = { ...s2, requestId: `${s2.requestId}:ATTEMPT${r.strategyAttempt}` };
  resolvers[1](generateLocalBatchStrategy(r, s2Req));
  await flush();
  assert.equal(r.stagedStrategy.firstLot, 16);
  assert.equal(r.stagedStrategy.lastLot, 30);

  // Reach lot 16 -> staged strategy activates cleanly between lots
  reachLot(r, 16);
  assert.equal(r.activeStrategy.firstLot, 16);
  assert.equal(r.activeStrategy.lastLot, 30);
});

test('invalid response rejection, failure retry and explicit switch to local strategy', async () => {
  const r = newRoom('STRAT2', 'seed-strat-2');
  r.geminiRequired = true;
  start(r, 1);

  const s = snapshot(r, 1);
  assert.equal(validatePlan(r, s, { requestId: 'WRONG', round: 0, teams: {} }), null);

  schedule(r, () => {}, async () => { throw Error('Simulated Gemini timeout'); });
  await flush();
  assert.equal(r.strategyStatus, 'error');
  assert.equal(r.strategyLifecycle, 'FAILED');

  retryStrategy(r);
  assert.equal(r.strategyStatus, 'retry');

  switchToLocalStrategy(r);
  assert.equal(r.geminiRequired, false);
  assert.equal(r.strategyStatus, 'local');
  advance(r, 5);
  assert.equal(r.lot, 1);
  assert.ok(strategyCap(r, keys[0], P[r.current]) >= 0);
});
