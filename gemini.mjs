import { P, keys, counts, PLAYERS, rng } from './engine.mjs';
import { CONFIG } from './config.mjs';
import { getAuctionProfile } from './auction-history.mjs';
import { franchiseValuation, fairMarketValue, PERSONALITIES } from './valuation.mjs';

const pending = new WeakMap();
const models = new Map();
const rawResponses = new WeakMap();

const rawResponse = d => (d && typeof d === 'object' && rawResponses.has(d)) ? rawResponses.get(d) : JSON.stringify(d, null, 2);

const resolveKey = kind => process.env[`GEMINI_${kind}_API_KEY`] || process.env.GEMINI_API_KEY || '';
const resolveModelEnv = kind => process.env[`GEMINI_${kind}_MODEL`] || process.env.GEMINI_MODEL || '';

export const bots = r => keys.filter(k => !r.teams[k].owner);

export async function call(kind, prompt) {
  const key = resolveKey(kind);
  if (!key) throw Error(`Gemini API key not configured (set GEMINI_${kind}_API_KEY or GEMINI_API_KEY)`);

  const headers = { 'x-goog-api-key': key, 'Content-Type': 'application/json' };
  let model = resolveModelEnv(kind) || models.get(kind);

  if (!model) {
    let url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';
    const all = [];
    for (let page = 0; url && page < 15; page++) {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw Error('Gemini model discovery failed: HTTP ' + res.status);
      const d = await res.json();
      all.push(...(d.models || []));
      url = d.nextPageToken
        ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&pageToken=' + encodeURIComponent(d.nextPageToken)
        : null;
    }
    const candidates = all.filter(x =>
      x.supportedGenerationMethods?.includes('generateContent') &&
      !/image|tts|audio|embedding|robotics|live/i.test(x.name)
    );
    model = (
      candidates.find(x => kind === 'EVALUATION' ? /2\.5-pro|pro/i.test(x.name) : /2\.5-flash/i.test(x.name) && !/lite/i.test(x.name)) ||
      candidates.find(x => /flash/i.test(x.name) && !/lite/i.test(x.name)) ||
      candidates.find(x => /flash/i.test(x.name)) ||
      candidates[0]
    )?.name;
    if (!model) throw Error('No compatible Gemini model found');
    models.set(kind, model);
  }

  model = model.replace(/^models\//, '');
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(Number(process.env.AI_REQUEST_TIMEOUT_MS) || 45000),
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: kind === 'STRATEGY' ? 0.35 : 0.4,
          maxOutputTokens: kind === 'STRATEGY' ? 16384 : 8192
        }
      })
    }
  );

  if (!res.ok) {
    if ([400, 404].includes(res.status)) models.delete(kind);
    throw Error('Gemini HTTP ' + res.status);
  }

  const d = await res.json();
  let text = d.candidates?.[0]?.content?.parts
    ?.filter(x => !x.thought)
    .map(x => x.text || '')
    .join('')
    .trim();

  if (!text) throw Error('Empty Gemini response');
  text = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') rawResponses.set(parsed, text);
    return parsed;
  } catch {
    const e = Error('Gemini returned invalid JSON');
    e.responseText = text;
    throw e;
  }
}

export function generateLocalBatchStrategy(r, s) {
  const teams = {};
  for (const k of bots(r)) {
    const bids = [];
    let estBatchSpend = 0;
    for (const item of s.upcoming) {
      const p = P[item.player.id];
      const v = franchiseValuation(r, k, p, P, PLAYERS, counts, rng);
      bids.push([item.lot, p.id, v.idealBid, v.maxBid, v.interest, v.priority, v.aggressiveness]);
      if (v.priority >= 3) estBatchSpend += v.idealBid;
    }
    teams[k] = {
      batchBudget: Math.min(r.teams[k].purse, Math.max(1500, Math.round(estBatchSpend * 0.85))),
      bids
    };
  }
  return { requestId: s.requestId, round: s.round, firstLot: s.firstLot, lastLot: s.lastLot, teams };
}

export function snapshot(r, first = r.current ? (r.activeStrategy?.lastLot ?? r.lot) + 1 : (r.lot || 0) + 1) {
  const batchSize = CONFIG.auction.strategyBatchSize; // 15
  const next = (r.lot || 0) + 1;
  const offset = first - next;
  const slice = r.queue.slice(r.cursor + offset, r.cursor + offset + batchSize);
  const remainingPool = PLAYERS.filter(p => !r.sold[p.id]);

  const upcoming = slice.map((id, i) => {
    const p = P[id];
    const hist = getAuctionProfile(id);
    const fmv = fairMarketValue(p, remainingPool, r);
    const comparableLeft = remainingPool.filter(q => q.id !== id && q.role === p.role && q.overseas === p.overseas && Math.abs(q.rating - p.rating) <= 3).length;
    return {
      lot: first + i,
      player: {
        id: p.id,
        name: p.name,
        rating: p.rating,
        role: p.role,
        country: p.country || (p.overseas ? 'Overseas' : 'India'),
        overseas: p.overseas,
        capped: p.capped,
        base: p.base,
        pos: p.position,
        histWeighted: hist?.weightedValuation ?? null,
        histConf: hist?.confidenceScore ?? 0,
        histLatestAuc: hist?.latestAuctionPrice ?? null,
        histLatestRet: hist?.latestRetentionPrice ?? null,
        histTrend: hist?.priceTrend ?? 'insufficient',
        fairRef: fmv.fairValue,
        stats26: p.stats?.['2026'] ?? null,
        comparableLeft
      }
    };
  });

  const teams = Object.fromEntries(keys.map(k => {
    const t = r.teams[k];
    const [ind, ov, wk, bowl, indBowl] = counts(t.squad);
    const missing = [];
    if (wk < 1) missing.push('WK');
    if (bowl < 5) missing.push(`BOWL(${5 - bowl})`);
    if (indBowl < 2) missing.push(`IND_BOWL(${2 - indBowl})`);
    if (ind < 12) missing.push(`IND(${12 - ind})`);
    if (ov < 6) missing.push(`OV(${6 - ov})`);

    return [k, {
      human: !!t.owner,
      philosophy: PERSONALITIES[k]?.label,
      purse: t.purse,
      spent: CONFIG.auction.startingPurseLakhs - t.purse,
      counts: { total: t.squad.length, ind, ov, wk, bowl, indBowl },
      missing,
      squad: t.squad.map(id => [id, P[id].role, P[id].rating, +P[id].overseas, r.sold[id]?.price ?? 0])
    }];
  }));

  const firstLot = upcoming[0]?.lot ?? first;
  const lastLot = upcoming.at(-1)?.lot ?? first;
  const batchIndex = Math.floor((firstLot - 1) / batchSize) + 1;

  return {
    requestId: `${r.code}:ROUND${r.round}:BATCH${batchIndex}:V${r.version}`,
    round: r.round,
    batchIndex,
    firstLot,
    lastLot,
    lot: r.lot || 0,
    version: r.version,
    teams,
    upcoming,
    remainingSummary: {
      total: remainingPool.length,
      byRole: Object.fromEntries(['BAT', 'WK', 'BOWL', 'AR'].map(role => [
        role,
        { count: remainingPool.filter(p => p.role === role).length, elite90Plus: remainingPool.filter(p => p.role === role && p.rating >= 90).length }
      ]))
    },
    soldIds: Object.keys(r.sold)
  };
}

export const strategyPrompt = s => `You are the multi-franchise AI Auction Strategist for IPL Arena V11.
All currency values are integer lakhs (100 = ₹1 Cr, starting purse = 12500 = ₹125 Cr). Fictional in-game currency only.

RULES:
- Manage EVERY AI franchise (human === false) independently using its stated philosophy. Never collude or predetermine winners.
- Weight Current Player Rating (30%), Confidence-Adjusted Historical Auction Valuation (30%), Franchise Requirements & Marginal XI Gain (20%), Recent Cricket Stats (10%), Scarcity (5%), Franchise Philosophy (5%).
- When histConf is low or histWeighted is null, rely primarily on fairRef, rating, and team needs.
- Squad rules: 18-24 players (prefer 20-22), 12-18 Indian, 6-8 Overseas, >=1 WK, >=5 Bowling options, >=2 Indian bowling options.

RETURN STRICT JSON ONLY:
{
  "requestId": "${s.requestId}",
  "round": ${s.round},
  "firstLot": ${s.firstLot},
  "lastLot": ${s.lastLot},
  "teams": {
    "FRANCHISE_CODE": {
      "batchBudget": 3500,
      "bids": [
        [lotNumber, playerId, idealPurchasePrice, maximumStrategicBid, interestScore0to100, priority0to5, aggressiveness0to2]
      ]
    }
  }
}

REQUIREMENTS:
- Include EVERY AI franchise with exactly ${s.upcoming.length} entries in "bids" covering every upcoming lot.
- Integer lakhs only; 0 <= idealPurchasePrice <= maximumStrategicBid <= 2800.
- interestScore0to100 in 0..100, priority0to5 in 0..5, aggressiveness0to2 in 0..2 (0=1x, 1=2x, 2=3x).
- Return ideal=0, max=0, priority=0 if uninterested.

SNAPSHOT:
${JSON.stringify(s)}`;

export function validatePlan(r, s, d) {
  if (
    !d || typeof d !== 'object' ||
    d.requestId !== s.requestId ||
    d.round !== s.round ||
    !s.upcoming.length ||
    s.firstLot <= (r.lot || 0)
  ) return null;

  if (s.upcoming.some(x => r.queue[r.cursor + x.lot - (r.lot || 0) - 1] !== x.player.id)) return null;

  const out = {
    version: s.version,
    round: s.round,
    batchIndex: s.batchIndex,
    firstLot: s.firstLot,
    lastLot: s.lastLot,
    end: s.lastLot,
    requestId: s.requestId,
    soldIds: s.soldIds,
    teams: {}
  };

  for (const k of bots(r)) {
    const t = d.teams?.[k];
    if (!t || !Number.isInteger(t.batchBudget) || t.batchBudget < 0 || !Array.isArray(t.bids)) return null;

    const bids = {};
    for (const row of t.bids) {
      if (!Array.isArray(row) || row.length < 7) return null;
      const [lot, id, ideal, max, interest, priority, aggressiveness] = row;
      if (
        !s.upcoming.some(u => u.lot === lot && u.player.id === id) ||
        bids[lot] ||
        r.sold[id] ||
        !Number.isInteger(ideal) || !Number.isInteger(max) ||
        ideal < 0 || max < 0 || ideal > max || max > CONFIG.auction.startingPurseLakhs ||
        !Number.isInteger(interest) || interest < 0 || interest > 100 ||
        !Number.isInteger(priority) || priority < 0 || priority > 5 ||
        !Number.isInteger(aggressiveness) || aggressiveness < 0 || aggressiveness > 2
      ) return null;

      bids[lot] = { id, ideal, max, interest, priority, aggressiveness };
    }
    if (Object.keys(bids).length !== s.upcoming.length) return null;

    const roles = {};
    for (const p of s.teams[k].squad) roles[p[1]] = (roles[p[1]] || 0) + 1;
    out.teams[k] = { batchBudget: Math.min(s.teams[k].purse, t.batchBudget), bids, roles };
  }
  return out;
}

export function schedule(r, save, request = call, notify = () => {}) {
  if (r.phase !== 'auction' || r.paused || !bots(r).length || pending.has(r)) return;
  if (!r.geminiRequired) return;

  const prefetchAfter = CONFIG.auction.prefetchAfterCompletedLots; // 10
  let first;

  if (r.current) {
    const active = r.activeStrategy;
    if (!active) return;
    // Lot 11 means 10 lots (1..10) completed in batch 1..15 -> trigger prefetch for 16..30
    const completedInBatch = r.lot - active.firstLot;
    if (completedInBatch < prefetchAfter) return;
    first = active.lastLot + 1;
  } else if (r.strategyWaiting) {
    first = (r.lot || 0) + 1;
  } else {
    return;
  }

  const s = snapshot(r, first);
  if (!s.upcoming.length) return;
  if (r.stagedStrategy?.round === r.round && r.stagedStrategy.firstLot === first) return;

  const batchKey = `${r.round}:${first}`;
  if (r.strategyRequested === batchKey) return;

  r.strategyAttempt = (r.strategyAttempt || 0) + 1;
  s.requestId += `:ATTEMPT${r.strategyAttempt}`;
  r.strategyRequested = batchKey;
  r.strategyLifecycle = 'REQUESTED';
  r.strategyStatus = 'pending';
  r.nextBatchRange = [s.firstLot, s.lastLot];
  delete r.strategyError;

  pending.set(r, batchKey);
  save(r);

  const began = Date.now();
  const report = data => { try { notify(r, data); } catch {} };

  const run = async () => {
    let d;
    try {
      r.strategyLifecycle = 'GENERATING';
      d = await request('STRATEGY', strategyPrompt(s));
      if (r.phase !== 'auction' || r.round !== s.round || !r.geminiRequired) {
        r.strategyLifecycle = 'CANCELLED';
        return;
      }
      r.strategyLifecycle = 'RECEIVED';
      const plan = validatePlan(r, s, d);
      if (!plan) throw Error('Invalid or incomplete Gemini 15-player strategy JSON');
      r.strategyLifecycle = 'VALIDATED';
      r.stagedStrategy = plan;
      r.strategyLifecycle = 'STAGED';
      r.strategyStatus = 'staged';
      r.strategyLatencyMs = Date.now() - began;
      save(r);
      report({ requestId: s.requestId, first: s.firstLot, last: s.lastLot, latencyMs: r.strategyLatencyMs, accepted: true, response: rawResponse(d) });
    } catch (e) {
      if (r.phase === 'auction' && r.round === s.round && r.geminiRequired) {
        r.strategyLifecycle = 'FAILED';
        r.strategyStatus = 'error';
        r.strategyError = String(e.message || 'Gemini strategy request failed').slice(0, 260);
        save(r);
        if (d !== undefined || e.responseText) {
          report({ requestId: s.requestId, first: s.firstLot, last: s.lastLot, latencyMs: Date.now() - began, accepted: false, response: e.responseText ?? rawResponse(d) });
        }
      }
    } finally {
      pending.delete(r);
    }
  };
  void run().catch(() => pending.delete(r));
}

export function retryStrategy(r) {
  if (pending.has(r) || r.strategyStatus !== 'error') throw Error('No failed strategy to retry');
  delete r.strategyRequested;
  delete r.strategyError;
  r.strategyLifecycle = 'REQUESTED';
  r.strategyStatus = 'retry';
}

export function switchToLocalStrategy(r) {
  if (r.phase !== 'auction') throw Error('Auction is not active');
  r.geminiRequired = false;
  r.ai_mode = 'Local adaptive AI (host selected)';
  delete r.strategyRequested;
  delete r.strategyError;
  r.strategyLifecycle = 'ACTIVE';
  r.strategyStatus = 'local';
  r.strategyWaiting = false;
}
