import { readFileSync, existsSync } from 'node:fs';
import { CONFIG } from './config.mjs';

const norm = s => String(s || '').normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '');
const slug = s => String(s || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const median = arr => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const VALID_STATUS = new Set(['sold', 'retained', 'rtm', 'traded', 'unsold']);
const SEASONS = [2023, 2024, 2025, 2026];

export const auctionHistoryIndex = new Map();
export let auctionQualityReport = { loaded: false, rawRecords: 0, coveragePct: 0 };

export function toLakhs(inr) {
  return Number.isInteger(inr) && inr > 0 ? inr / 100000 : null;
}

export function loadAuctionHistory(
  players,
  datasetPath = process.env.AUCTION_HISTORY_JSON_PATH || new URL('./ipl_auction_prices_2023_2026.json', import.meta.url),
  aliasPath = new URL('./player_aliases.json', import.meta.url)
) {
  auctionHistoryIndex.clear();
  if (!existsSync(datasetPath)) {
    auctionQualityReport = { loaded: false, rawRecords: 0, validRecords: 0, duplicateRecords: 0, conflictingRecords: 0, matchedPlayers: 0, unmatchedPlayers: players.length, missingPrices: 0, coveragePct: 0 };
    return auctionQualityReport;
  }

  const raw = JSON.parse(readFileSync(datasetPath, 'utf8'));
  const aliases = existsSync(aliasPath) ? (JSON.parse(readFileSync(aliasPath, 'utf8')).auctionAliases || {}) : {};
  const records = Array.isArray(raw.records) ? raw.records : [];

  const seenExact = new Set();
  const deduped = [];
  let duplicateRecords = 0, invalidRecords = 0, missingPrices = 0;

  for (const r of records) {
    if (!r || !SEASONS.includes(r.season) || !VALID_STATUS.has(r.status)) {
      invalidRecords++;
      continue;
    }
    if (r.status !== 'unsold' && toLakhs(r.final_price_inr) === null) missingPrices++;
    const sig = `${r.season}|${r.player_id}|${r.status}|${r.base_price_inr}|${r.final_price_inr}|${r.team}`;
    if (seenExact.has(sig)) {
      duplicateRecords++;
      continue;
    }
    seenExact.add(sig);
    deduped.push(r);
  }

  const byPid = new Map();
  const byNorm = new Map();
  for (const r of deduped) {
    if (!byPid.has(r.player_id)) byPid.set(r.player_id, []);
    byPid.get(r.player_id).push(r);
    const nk = norm(r.name);
    if (!byNorm.has(nk)) byNorm.set(nk, []);
    byNorm.get(nk).push(r);
  }

  const conflicts = [];
  const bySeasonPid = new Map();
  for (const r of deduped) {
    const k = `${r.season}:${r.player_id}`;
    if (!bySeasonPid.has(k)) bySeasonPid.set(k, []);
    bySeasonPid.get(k).push(r);
  }
  for (const [k, list] of bySeasonPid) {
    const states = new Set(list.map(x => `${x.status}:${x.final_price_inr}:${x.team}`));
    if (states.size > 1) conflicts.push({ key: k, entries: list.length });
  }

  const seasonWeights = CONFIG.valuation.seasonWeights;
  const statusMult = CONFIG.valuation.statusMultipliers;

  let matchedCount = 0;
  const unmatched = [];

  for (const p of players) {
    const aliasPids = aliases[p.name] || [];
    let matchedRows = [];
    let matchConfidence = 0;

    if (aliasPids.length) {
      for (const ap of aliasPids) matchedRows.push(...(byPid.get(ap) || []));
      if (matchedRows.length) matchConfidence = 0.96;
    }
    if (!matchedRows.length) {
      const pidExact = byPid.get(slug(p.name));
      if (pidExact?.length) {
        matchedRows = [...pidExact];
        matchConfidence = 1.0;
      } else {
        const nkRows = byNorm.get(norm(p.name)) || [];
        const filtered = nkRows.filter(r => !r.country || !p.country || norm(r.country) === norm(p.country));
        if (filtered.length) {
          matchedRows = filtered;
          matchConfidence = 0.94;
        }
      }
    }

    if (matchedRows.length) matchedCount++;
    else unmatched.push(p.name);

    const bySeason = {};
    const soldPrices = [], allPriced = [], saleBaseRatios = [];
    let latestAuctionPrice = null, latestRetentionPrice = null, latestRtmPrice = null, latestTradePrice = null;
    let soldCount = 0, unsoldCount = 0, retentionCount = 0, rtmCount = 0, tradeCount = 0;

    const seasonBuckets = new Map();
    for (const r of matchedRows) {
      if (!seasonBuckets.has(r.season)) seasonBuckets.set(r.season, []);
      seasonBuckets.get(r.season).push(r);
    }

    let weightedNum = 0, weightedDen = 0;
    const seasonSeries = [];

    for (const yr of SEASONS) {
      const list = seasonBuckets.get(yr) || [];
      if (!list.length) {
        bySeason[yr] = null;
        continue;
      }
      const hasConflict = new Set(list.map(x => `${x.status}:${x.final_price_inr}:${x.team}`)).size > 1;
      const priced = list.filter(x => x.status !== 'unsold' && toLakhs(x.final_price_inr) !== null);
      const unsoldRows = list.filter(x => x.status === 'unsold');

      for (const x of list) {
        const fp = toLakhs(x.final_price_inr);
        const bp = toLakhs(x.base_price_inr);
        if (x.status === 'sold' && fp !== null) {
          soldCount++; soldPrices.push(fp); latestAuctionPrice = fp;
          if (bp) saleBaseRatios.push(fp / bp);
        } else if (x.status === 'rtm' && fp !== null) {
          rtmCount++; soldPrices.push(fp); latestRtmPrice = fp;
          if (bp) saleBaseRatios.push(fp / bp);
        } else if (x.status === 'retained' && fp !== null) {
          retentionCount++; latestRetentionPrice = fp;
        } else if (x.status === 'traded' && fp !== null) {
          tradeCount++; latestTradePrice = fp;
        } else if (x.status === 'unsold') {
          unsoldCount++;
        }
        if (fp !== null) allPriced.push(fp);
      }

      if (priced.length) {
        let sNum = 0, sDen = 0;
        for (const x of priced) {
          const m = statusMult[x.status] ?? 0.6;
          sNum += toLakhs(x.final_price_inr) * m;
          sDen += m;
        }
        const seasonVal = sNum / sDen;
        const primary = priced[0];
        const sw = seasonWeights[String(yr)] || 0.1;
        const avgMult = sDen / priced.length;
        weightedNum += seasonVal * sw * avgMult;
        weightedDen += sw * avgMult;
        seasonSeries.push({ season: yr, value: seasonVal });
        bySeason[yr] = {
          season: yr,
          status: primary.status,
          priceLakhs: Math.round(toLakhs(primary.final_price_inr)),
          baseLakhs: toLakhs(primary.base_price_inr),
          team: primary.team || null,
          display: primary.final_price_display || `₹${(toLakhs(primary.final_price_inr) / 100).toFixed(2)} Cr`,
          conflict: hasConflict
        };
      } else if (unsoldRows.length) {
        const u = unsoldRows[0];
        bySeason[yr] = {
          season: yr,
          status: 'unsold',
          priceLakhs: null,
          baseLakhs: toLakhs(u.base_price_inr),
          team: null,
          display: 'Unsold',
          conflict: hasConflict
        };
      }
    }

    const weightedValuation = weightedDen > 0 ? Math.round(weightedNum / weightedDen) : null;
    let priceTrend = 'insufficient';
    if (seasonSeries.length >= 2) {
      const first = seasonSeries[0].value, last = seasonSeries.at(-1).value;
      const delta = (last - first) / Math.max(1, first);
      priceTrend = delta > 0.15 ? 'rising' : delta < -0.15 ? 'declining' : 'stable';
    }

    const recencyFactor = bySeason[2026]?.priceLakhs ? 1.0 : bySeason[2025]?.priceLakhs ? 0.85 : bySeason[2024]?.priceLakhs ? 0.65 : bySeason[2023]?.priceLakhs ? 0.45 : 0;
    const txFactor = (soldCount + rtmCount) > 0 ? 1.0 : (retentionCount + tradeCount) > 0 ? 0.7 : 0;
    const countFactor = Math.min(1, allPriced.length / 3);
    const conflictPenalty = Object.values(bySeason).some(s => s?.conflict) ? 0.88 : 1.0;
    const confidenceScore = weightedValuation !== null
      ? Number((matchConfidence * (0.45 * recencyFactor + 0.30 * txFactor + 0.25 * countFactor) * conflictPenalty).toFixed(3))
      : 0;

    const demandIndicator = soldCount + rtmCount > 0 && unsoldCount === 0
      ? 'high'
      : retentionCount >= 2
        ? 'core'
        : unsoldCount > 0 && soldCount === 0 && retentionCount === 0
          ? 'limited'
          : 'moderate';

    auctionHistoryIndex.set(p.id, {
      playerId: p.id,
      matched: matchedRows.length > 0,
      matchConfidence,
      seasons: bySeason,
      latestAuctionPrice: latestAuctionPrice !== null ? Math.round(latestAuctionPrice) : null,
      latestRetentionPrice: latestRetentionPrice !== null ? Math.round(latestRetentionPrice) : null,
      latestRtmPrice: latestRtmPrice !== null ? Math.round(latestRtmPrice) : null,
      latestTradePrice: latestTradePrice !== null ? Math.round(latestTradePrice) : null,
      avgAuctionPrice: soldPrices.length ? Math.round(soldPrices.reduce((a, b) => a + b, 0) / soldPrices.length) : null,
      medianAuctionPrice: soldPrices.length ? Math.round(median(soldPrices)) : null,
      highestAuctionPrice: soldPrices.length ? Math.round(Math.max(...soldPrices)) : null,
      lowestAuctionPrice: soldPrices.length ? Math.round(Math.min(...soldPrices)) : null,
      saleToBaseRatio: saleBaseRatios.length ? Number((saleBaseRatios.reduce((a, b) => a + b, 0) / saleBaseRatios.length).toFixed(2)) : null,
      soldCount,
      unsoldCount,
      retentionCount,
      rtmCount,
      tradeCount,
      demandIndicator,
      priceTrend,
      weightedValuation,
      confidenceScore,
      comparableValuation: null,
      estimated: weightedValuation === null
    });
  }

  for (const p of players) {
    const prof = auctionHistoryIndex.get(p.id);
    const comps = players
      .filter(q => q.id !== p.id && q.role === p.role && q.overseas === p.overseas && Math.abs(q.rating - p.rating) <= 3)
      .map(q => auctionHistoryIndex.get(q.id)?.weightedValuation)
      .filter(v => Number.isFinite(v) && v > 0);
    prof.comparableValuation = comps.length ? Math.round(median(comps)) : null;
  }

  auctionQualityReport = {
    loaded: true,
    rawRecords: records.length,
    validRecords: deduped.length,
    duplicateRecords,
    invalidRecords,
    conflictingRecords: conflicts.length,
    conflicts,
    matchedPlayers: matchedCount,
    unmatchedPlayers: unmatched.length,
    unmatchedSample: unmatched.slice(0, 25),
    missingPrices,
    coveragePct: Number(((matchedCount / players.length) * 100).toFixed(2))
  };
  return auctionQualityReport;
}

export const getAuctionProfile = id => auctionHistoryIndex.get(id) || null;
export const allAuctionProfiles = () => Object.fromEntries(auctionHistoryIndex.entries());
