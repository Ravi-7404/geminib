import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, start, bid, nextBid, aggressiveBid, tripleBid, bidIncrement, tick, valid, xiValid, keys } from '../engine.mjs';

test('Standard, Double and Triple bid increment table and validation', () => {
  assert.equal(bidIncrement(50), 5);
  assert.equal(bidIncrement(100), 10);
  assert.equal(bidIncrement(250), 20);
  assert.equal(bidIncrement(600), 25);
  assert.equal(bidIncrement(1200), 50);
  assert.equal(bidIncrement(2000), 100);

  const r = newRoom('BID1', 'seed-bid-1');
  start(r, 1);
  // First bid must equal base price
  const open = nextBid(r);
  bid(r, 'MI', open, 1.1);
  // No self-bidding
  assert.throws(() => bid(r, 'MI', nextBid(r), 1.2));
  // Triple bid works for rival franchise
  const tri = tripleBid(r);
  assert.equal(tri, r.bid + 3 * bidIncrement(r.bid));
  bid(r, 'CSK', tri, 1.3);
  assert.equal(r.highest, 'CSK');
  assert.equal(r.bid, tri);
  // Late bid rejected
  assert.throws(() => bid(r, 'RCB', aggressiveBid(r), 999));
});

test('3 complete local-AI auction regression runs produce legal squads', () => {
  for (let run = 1; run <= 3; run++) {
    const r = newRoom(`AUC${run}`, `regression-seed-${run}`);
    start(r, 1);
    let now = 1;
    for (let step = 0; step < 50000 && r.phase === 'auction'; step++) {
      now += 0.7;
      tick(r, now);
    }
    assert.equal(r.phase, 'selection', `Auction ${run} did not complete`);
    for (const k of keys) {
      const t = r.teams[k];
      assert.ok(valid(t.squad), `Invalid squad for ${k} in run ${run}`);
      assert.ok(xiValid(t.xi, t.squad), `Invalid XI for ${k} in run ${run}`);
      assert.ok(t.purse >= 0, `Negative purse for ${k}`);
    }
  }
});
