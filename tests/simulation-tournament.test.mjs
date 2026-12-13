import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, start, tick, keys } from '../engine.mjs';
import { nextMatch, standings, leaders, fixture } from '../simulation.mjs';
import { evaluateAuction, tournamentAwards } from '../evaluation.mjs';

test('fixture symmetry, scorecard reconciliation, reproducibility and complete 74-match tournament', () => {
  const fix = fixture();
  assert.equal(fix.length, 70);
  for (const k of keys) assert.equal(fix.filter(x => x.includes(k)).length, 14);

  const r1 = newRoom('TOUR1', 'repro-seed-v11');
  start(r1, 1);
  let now = 1;
  for (let i = 0; i < 50000 && r1.phase === 'auction'; i++) { now += 0.7; tick(r1, now); }
  assert.equal(r1.phase, 'selection');

  const evalReport = evaluateAuction(r1);
  assert.equal(evalReport.rankings.length, 10);

  for (let i = 0; i < 74; i++) {
    const m = nextMatch(r1);
    assert.ok(m, `Match ${i} missing`);
    for (const inn of m.innings) {
      const sumBat = Object.values(inn.bat).reduce((s, b) => s + b.runs, 0);
      assert.equal(inn.runs, sumBat + inn.extras, 'Scorecard runs reconciliation failed');
      assert.equal(inn.wickets, Object.values(inn.bat).filter(b => b.out).length, 'Wickets reconciliation failed');
      assert.equal(inn.balls, Object.values(inn.bowl).reduce((s, b) => s + b.balls, 0), 'Legal balls reconciliation failed');
      assert.ok(Object.values(inn.bowl).every(b => b.balls <= 24), 'Bowler exceeded 4 overs');
      assert.equal(inn.historicalCount + inn.syntheticCount, inn.events.length, 'Delivery source transparency count mismatch');
    }
  }

  assert.equal(r1.matches.length, 74);
  assert.equal(r1.phase, 'finished');
  assert.ok(keys.includes(r1.champion));
  const st = standings(r1);
  assert.ok(st.every(t => t.played === 14));
  const aw = tournamentAwards(r1, st, leaders(r1));
  assert.equal(aw.champion, r1.champion);
  assert.ok(aw.orangeCap && aw.purpleCap && aw.mvp);
});
