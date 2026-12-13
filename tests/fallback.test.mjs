import test from 'node:test';
import assert from 'node:assert/strict';
import { rng } from '../engine.mjs';
import { sampleBattingFallback, sampleBowlingFallback } from '../fallback.mjs';
import { generateOverPartition } from '../simulation.mjs';

test('100,000-sample statistical verification of Batting and Bowling fallbacks + K partitions', () => {
  const N = 100000;
  const rBat = rng('fallback-bat-100k');
  let batRuns = 0, batOuts = 0;
  for (let i = 0; i < N; i++) {
    const d = sampleBattingFallback(rBat);
    batRuns += d.r;
    if (d.out) batOuts++;
  }
  const batRpb = batRuns / N;
  const batOutP = batOuts / N;
  assert.ok(Math.abs(batRpb - 1.0) < 0.02, `Expected batting RPB ~1.0, got ${batRpb}`);
  assert.ok(Math.abs(batOutP - 1 / 15) < 0.004, `Expected batting out prob ~0.0667, got ${batOutP}`);

  const rBowl = rng('fallback-bowl-100k');
  let bowlRuns = 0, bowlWkts = 0;
  for (let i = 0; i < N; i++) {
    const d = sampleBowlingFallback(rBowl);
    bowlRuns += d.r;
    if (d.bowlerWicket) bowlWkts++;
  }
  const bowlEcon = 6 * (bowlRuns / N);
  const bowlWktP = bowlWkts / N;
  assert.ok(Math.abs(bowlEcon - 12.0) < 0.15, `Expected bowling economy ~12.0, got ${bowlEcon}`);
  assert.ok(Math.abs(bowlWktP - 0.02) < 0.0025, `Expected bowling wicket prob ~0.02, got ${bowlWktP}`);

  // Verify K partition averages: standard 1..6 -> 3.5 BAT / 2.5 BOWL; balanced 1..5 -> 3.0 / 3.0
  const rK1 = rng('k-std');
  let sumStd = 0;
  for (let i = 0; i < 20000; i++) sumStd += generateOverPartition(rK1, false).batCount;
  assert.ok(Math.abs(sumStd / 20000 - 3.5) < 0.05);

  const rK2 = rng('k-bal');
  let sumBal = 0;
  for (let i = 0; i < 20000; i++) sumBal += generateOverPartition(rK2, true).batCount;
  assert.ok(Math.abs(sumBal / 20000 - 3.0) < 0.05);
});
