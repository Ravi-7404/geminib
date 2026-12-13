import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, start, tick, keys, P, counts, xiValid, rng } from '../engine.mjs';
import { buildLeagueRotation } from '../rotation.mjs';
import { selectPlayoffXI } from '../playoff-xi.mjs';
import { optimizeBowlingPlan, isLegalPlan, adaptiveRevisePlan } from '../bowling-plan.mjs';

function runAuction(seed) {
  const r = newRoom('ROT', seed);
  start(r, 1);
  let now = 1;
  for (let i = 0; i < 50000 && r.phase === 'auction'; i++) { now += 0.7; tick(r, now); }
  return r;
}

test('all 140 league playing XIs, playoff XI and 20-over bowling plans are strictly legal', () => {
  const r = runAuction('seed-rotation-test');
  let totalLeagueXIs = 0;

  for (const k of keys) {
    const squad = r.teams[k].squad;
    const { matches, report } = buildLeagueRotation(squad, P, counts, rng, `rot:${k}`);
    assert.equal(matches.length, 14);
    for (const xi of matches) {
      assert.ok(xiValid(xi, squad), `Illegal league XI for ${k}`);
      const bp = optimizeBowlingPlan(xi, P, 'balanced');
      const eligible = xi.filter(id => ['BOWL', 'AR'].includes(P[id].role));
      assert.ok(isLegalPlan(bp.plan, eligible), `Illegal bowling plan for ${k}`);
      totalLeagueXIs++;
    }
    assert.equal(report.length, squad.length);

    // Playoff strongest XI
    const po = selectPlayoffXI(squad, P, counts, {}, 'balanced');
    assert.ok(xiValid(po.xi, squad));
    assert.ok(isLegalPlan(po.bowlingPlan.plan, po.xi.filter(id => ['BOWL', 'AR'].includes(P[id].role))));

    // Adaptive captaincy revision preserves legality
    const usedOvers = { [po.bowlingPlan.plan[0]]: 1, [po.bowlingPlan.plan[1]]: 1 };
    const rev = adaptiveRevisePlan({
      xi: po.xi, P, currentOver: 2, usedOvers, lastBowler: po.bowlingPlan.plan[1],
      currentPlan: po.bowlingPlan.plan, pitchType: 'balanced',
      matchState: { rrr: 13.0, partnership: 55, bowlerStats: { [po.bowlingPlan.plan[2]]: { balls: 12, runs: 32 } } }
    });
    assert.ok(isLegalPlan(rev.plan, po.xi.filter(id => ['BOWL', 'AR'].includes(P[id].role))));
  }
  assert.equal(totalLeagueXIs, 140);
});
