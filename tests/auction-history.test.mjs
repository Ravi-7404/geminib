import test from 'node:test';
import assert from 'node:assert/strict';
import { PLAYERS, P } from '../engine.mjs';
import { auctionQualityReport, getAuctionProfile, toLakhs } from '../auction-history.mjs';
import { fairMarketValue, ratingReferenceLakhs } from '../valuation.mjs';

test('historical auction JSON parsing, deduplication, conflicts and currency conversion', () => {
  assert.equal(auctionQualityReport.loaded, true);
  assert.equal(auctionQualityReport.rawRecords, 1373);
  assert.ok(auctionQualityReport.duplicateRecords >= 100);
  assert.ok(auctionQualityReport.conflictingRecords >= 1);
  assert.ok(auctionQualityReport.coveragePct >= 93);
  assert.equal(toLakhs(2000000), 20);
  assert.equal(toLakhs(160000000), 1600);
  assert.equal(toLakhs(null), null);
});

test('reconciled aliases, retention vs auction distinction and unsold non-zero handling', () => {
  const salt = PLAYERS.find(p => p.name === 'Phil Salt');
  const saltProf = getAuctionProfile(salt.id);
  assert.equal(saltProf.matched, true);
  assert.ok(saltProf.latestAuctionPrice > 0);
  assert.ok(saltProf.unsoldCount >= 1);

  const kohli = PLAYERS.find(p => p.name === 'Virat Kohli');
  const kohliProf = getAuctionProfile(kohli.id);
  assert.equal(kohliProf.matched, true);
  assert.ok(kohliProf.latestRetentionPrice >= 1500);

  // Missing historical prices must never be valued at zero
  const unmatched = PLAYERS.find(p => !getAuctionProfile(p.id).matched);
  if (unmatched) {
    const fmv = fairMarketValue(unmatched, PLAYERS);
    assert.equal(fmv.estimated, true);
    assert.ok(fmv.fairValue >= unmatched.base);
  }
  assert.ok(ratingReferenceLakhs(98, 200) >= 1800);
});
