import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CONFIG, mergeRoomConfig } from './config.mjs';
import { loadAuctionHistory } from './auction-history.mjs';
import { fairMarketValue, franchiseValuation, marginalXIImprovement, bargainBoostCap } from './valuation.mjs';
import { optimizeBattingOrder } from './batting-order.mjs';

// PLAYER DATABASE
export const PLAYERS = JSON.parse(
  readFileSync(process.env.PLAYERS_JSON_PATH || new URL('./players.json', import.meta.url), 'utf8')
);

if (!Array.isArray(PLAYERS) || !PLAYERS.length) {
  throw Error('Invalid player catalog');
}

const seenIds = new Set();
for (const p of PLAYERS) {
  if (
    !Number.isInteger(p.id) ||
    seenIds.has(p.id) ||
    typeof p.name !== 'string' ||
    !['BAT', 'WK', 'AR', 'BOWL'].includes(p.role) ||
    !Number.isFinite(p.rating) ||
    p.rating < 70 ||
    p.rating > 100 ||
    typeof p.overseas !== 'boolean'
  ) {
    throw Error('Invalid catalog player: ' + p.name);
  }
  seenIds.add(p.id);

  p.base =
    p.rating >= 94 ? 200 :
    p.rating >= 91 ? 150 :
    p.rating >= 88 ? 100 :
    p.rating >= 85 ? 75 :
    p.rating >= 82 ? 50 :
    p.rating >= 79 ? 40 :
    p.rating >= 76 ? 30 : 20;
}

export const P = Object.fromEntries(PLAYERS.map(p => [p.id, p]));

// Load and index historical 2023-2026 auction price database once at boot
loadAuctionHistory(PLAYERS);

// FRANCHISES
export const TEAMS = {
  CSK: 'Chennai Super Kings',
  MI: 'Mumbai Indians',
  RCB: 'Royal Challengers Bengaluru',
  KKR: 'Kolkata Knight Riders',
  GT: 'Gujarat Titans',
  SRH: 'Sunrisers Hyderabad',
  RR: 'Rajasthan Royals',
  DC: 'Delhi Capitals',
  PBKS: 'Punjab Kings',
  LSG: 'Lucknow Super Giants'
};

export const keys = Object.keys(TEAMS);
export const ROLES = ['BAT', 'BOWL', 'WK', 'AR'];

export const SETS = [
  'Marquee',
  'Capped batsmen',
  'Capped bowlers',
  'Capped wicketkeepers',
  'Capped all-rounders',
  'Uncapped batsmen',
  'Uncapped bowlers',
  'Uncapped wicketkeepers',
  'Uncapped all-rounders',
  'Accelerated auction',
  'Final completion'
];

export const setNo = p =>
  p.rating > 93 ? 0 : 1 + ROLES.indexOf(p.role) + (p.capped ? 0 : 4);

export const ORDER = PLAYERS.slice()
  .sort((a, b) => setNo(a) - setNo(b) || b.rating - a.rating || a.name.localeCompare(b.name))
  .map(p => p.id);

// SEEDED RNG
export function rng(seed) {
  let x = createHash('sha256').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

export function shuffled(ids, seed) {
  const out = [...ids];
  const random = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function auctionOrder(seed) {
  return Array.from({ length: 9 }, (_, i) =>
    shuffled(ORDER.filter(id => setNo(P[id]) === i), `${seed}:set:${i}`)
  ).flat();
}

export const clock = () => Date.now() / 1000;

export function currentPool(r) {
  if (r.phase !== 'auction') return null;
  const focus = r.current ?? r.queue[r.cursor - 1] ?? r.queue[r.cursor];
  if (!P[focus]) return null;
  const index = r.round ? 9 : setNo(P[focus]);
  const ids = r.round ? [...r.queue] : r.queue.filter(id => setNo(P[id]) === index);
  return {
    index,
    name: SETS[index],
    ids,
    pending: r.queue.slice(r.cursor).filter(id => ids.includes(id))
  };
}

export const bidWindow = r => (r.bidSeconds === 3 ? 3 : 5);

export function setBidWindow(r, team, seconds, now = clock()) {
  if (team !== r.host || !['lobby', 'auction'].includes(r.phase)) {
    throw Error('Only the host can change the bidding timer');
  }
  if (seconds !== 3 && seconds !== 5) throw Error('Choose 3 or 5 seconds');
  if (seconds === bidWindow(r)) return false;
  if (r.phase === 'auction' && r.current && !r.paused && now >= r.deadline) {
    throw Error('Current window expired; try on the next player');
  }
  r.bidSeconds = seconds;
  if (r.phase === 'auction' && r.current) {
    if (r.paused) r.remain = seconds;
    else r.deadline = now + seconds;
  }
  if (r.phase === 'lobby') r.remain = seconds;
  event(r, 'timer', `Host set bidding window to ${seconds}s`);
  return true;
}

// SQUAD VALIDATION
export const counts = ids => {
  const a = [0, 0, 0, 0, 0]; // [indian, overseas, wk, bowling, indianBowling]
  for (const id of ids) {
    const p = P[id];
    a[+p.overseas]++;
    if (p.role === 'WK') a[2]++;
    if (['BOWL', 'AR'].includes(p.role)) {
      a[3]++;
      if (!p.overseas) a[4]++;
    }
  }
  return a;
};

export const valid = ids => {
  const [i, o, w, b, ib] = counts(ids);
  const a = CONFIG.auction;
  return (
    ids.length >= a.minimumSquadSize &&
    ids.length <= a.maximumSquadSize &&
    i >= a.minimumIndianPlayers &&
    i <= a.maximumIndianPlayers &&
    o >= a.minimumOverseasPlayers &&
    o <= a.maximumOverseasPlayers &&
    w >= a.minimumWicketkeepers &&
    b >= a.minimumBowlingOptions &&
    ib >= a.minimumIndianBowlingOptions
  );
};

export const strength = ids =>
  Math.round(10 * ids.reduce((s, i) => s + P[i].rating, 0) / Math.max(1, ids.length)) / 10;

export const xiValid = (ids, squad) =>
  Array.isArray(ids) &&
  ids.length === 11 &&
  new Set(ids).size === 11 &&
  ids.every(i => squad.includes(i)) &&
  counts(ids)[1] <= CONFIG.simulation.maximumPlayingXIOverseas &&
  counts(ids)[2] >= 1 &&
  counts(ids)[3] >= 5;

export function bestXI(squad) {
  const dp = new Map([['0,0,0,0', { s: 0, ids: [] }]]);
  for (const id of squad) {
    const p = P[id];
    for (const [key, v] of [...dp]) {
      const [n, o, w, b] = key.split(',').map(Number);
      if (n >= 11 || o + +p.overseas > 4) continue;
      const k = [n + 1, o + +p.overseas, Math.min(1, w + +(p.role === 'WK')), Math.min(5, b + +['BOWL', 'AR'].includes(p.role))].join(',');
      const s = v.s + p.rating + (p.role === 'AR' ? 2 : 0);
      if (!dp.has(k) || dp.get(k).s < s) dp.set(k, { s, ids: [...v.ids, id] });
    }
  }
  const out = [...dp].filter(([k]) => k.startsWith('11,') && k.endsWith(',1,5')).map(x => x[1]).sort((a, b) => b.s - a.s)[0];
  if (!out) throw Error('No valid XI');
  return optimizeBattingOrder(out.ids, P);
}

export function newRoom(code, seed, demo = false, configOverrides = {}) {
  return {
    code,
    seed,
    demo,
    phase: 'lobby',
    host: null,
    config: mergeRoomConfig(configOverrides),
    teams: Object.fromEntries(keys.map(k => [k, {
      owner: null,
      device: null,
      ready: false,
      purse: CONFIG.auction.startingPurseLakhs,
      squad: [],
      xi: [],
      captain: null,
      keeper: null,
      impact: null,
      bowlingPlan: null
    }])),
    queue: auctionOrder(seed),
    lot: 0,
    cursor: 0,
    sold: {},
    unsold: [],
    current: null,
    highest: null,
    bid: 0,
    deadline: 0,
    paused: false,
    bidSeconds: 5,
    remain: 5,
    events: [],
    version: 0,
    round: 0,
    matches: [],
    champion: null,
    rotationSchedules: null,
    rotationReports: null,
    auctionEvaluation: null,
    ai_mode: 'IPL Arena V11 Intelligent AI',
    strategyLifecycle: 'IDLE',
    nominations: []
  };
}

// FEASIBLE SQUAD COMPLETION RESERVES (OVERLAP-AWARE)
const cat = id => +P[id].overseas * 3 + (P[id].role === 'WK' ? 1 : ['BOWL', 'AR'].includes(P[id].role) ? 2 : 0);

const groups = pool => {
  const g = Array.from({ length: 6 }, () => []);
  for (const id of pool.sort((a, b) => P[a].base - P[b].base || P[b].rating - P[a].rating || a - b)) {
    g[cat(id)].push(id);
  }
  return g;
};

function options(g, offset, min, max) {
  const a = g.slice(offset, offset + 3);
  const pref = a.map(x => x.reduce((r, id) => (r.push(r.at(-1) + P[id].base), r), [0]));
  const out = [];
  for (let n = min; n <= max; n++) {
    for (let x = 0; x <= Math.min(n, a[0].length); x++) {
      for (let y = 0; y <= Math.min(n - x, a[1].length); y++) {
        const z = n - x - y;
        if (z <= a[2].length) out.push([pref[0][x] + pref[1][y] + pref[2][z], x, y, z, n]);
      }
    }
  }
  return out;
}

export function cheapest(ids, g) {
  const [i, o, w, b, ib] = counts(ids);
  const di = Math.max(0, 12 - i);
  const doo = Math.max(0, 6 - o);
  if (ids.length > 24 || i > 18 || o > 8 || ids.length + di + doo > 24) return null;
  if (valid(ids)) return { cost: 0, ids: [] };

  const extra = Math.min(24 - ids.length - di - doo, Math.max(0, 1 - w) + Math.max(0, 5 - b) + Math.max(0, 2 - ib));
  let best = null;
  for (const lim of extra ? [0, extra] : [0]) {
    const ia = options(g, 0, di, Math.min(18 - i, di + lim));
    const oa = options(g, 3, doo, Math.min(8 - o, doo + lim));
    for (const a of ia) {
      if (ib + a[3] < 2) continue;
      for (const c of oa) {
        if (a[4] + c[4] > 24 - ids.length || w + a[2] + c[2] < 1 || b + a[3] + c[3] < 5) continue;
        const cost = a[0] + c[0];
        if (!best || cost < best.cost) best = { cost, parts: [...a.slice(1, 4), ...c.slice(1, 4)] };
      }
    }
    if (best) break;
  }
  return best ? { cost: best.cost, ids: best.parts.flatMap((n, j) => g[j].slice(0, n)) } : null;
}

export function witness(r, buyer = null, pid = null, price = 0) {
  const pool = ORDER.filter(i => !r.sold[i] && i !== pid);
  const ids = {}, budgets = {};
  for (const k of keys) {
    ids[k] = [...r.teams[k].squad, ...(k === buyer && pid ? [pid] : [])];
    budgets[k] = r.teams[k].purse - (k === buyer ? price : 0);
    if (budgets[k] < 0) return null;
  }
  const byBudget = [...keys].sort((a, b) => budgets[a] - budgets[b]);
  const need = k => counts(ids[k]).reduce((s, v, j) => s + Math.max(0, [12, 6, 1, 5, 2][j] - v), 0);
  const orders = [
    ...(buyer ? [[...byBudget.filter(k => k !== buyer), buyer]] : []),
    byBudget,
    [...keys].sort((a, b) => need(b) - need(a) || budgets[a] - budgets[b]),
    keys
  ];
  for (const order of orders) {
    const g = groups([...pool]);
    const out = {};
    let ok = true;
    for (const k of order) {
      const a = cheapest(ids[k], g);
      if (!a || a.cost > budgets[k]) { ok = false; break; }
      out[k] = a;
      for (const i of a.ids) g[cat(i)].splice(g[cat(i)].indexOf(i), 1);
    }
    if (ok) return out;
  }
  return null;
}

const caches = new WeakMap();
export function maxBid(r, k, pid) {
  const key = `${pid}:${Object.keys(r.sold).length}`;
  let entry = caches.get(r);
  if (!entry || entry.key !== key) { entry = { key, values: {} }; caches.set(r, entry); }
  if (k in entry.values) return entry.values[k];

  const t = r.teams[k], p = P[pid];
  const [i, o] = counts(t.squad);
  let v = 0;
  if (t.squad.length < 24 && (p.overseas ? o < 8 : i < 18)) {
    const w = witness(r, k, pid, 0);
    if (w) v = Math.max(0, t.purse - w[k].cost);
  }
  return entry.values[k] = v;
}

// SECTION 9: STANDARD (1x), DOUBLE (2x) AND TRIPLE (3x) BIDDING
export function bidIncrement(currentBidLakhs) {
  if (currentBidLakhs >= 2000) return 100;
  if (currentBidLakhs >= 1000) return 50;
  if (currentBidLakhs >= 500)  return 25;
  if (currentBidLakhs >= 200)  return 20;
  if (currentBidLakhs >= 100)  return 10;
  return 5;
}

export const nextBid = r => !r.current ? 0 : !r.highest ? P[r.current].base : r.bid + bidIncrement(r.bid);
export const aggressiveBid = r => !r.current ? 0 : !r.highest ? P[r.current].base : r.bid + 2 * bidIncrement(r.bid);
export const tripleBid = r => !r.current ? 0 : !r.highest ? P[r.current].base : r.bid + 3 * bidIncrement(r.bid);

export function event(r, kind, text, extra = {}) {
  r.events.push({ kind, text, at: clock(), ...extra });
  r.events = r.events.slice(-500);
  r.version++;
}

export function start(r, now = clock()) {
  r.phase = 'auction';
  event(r, 'start', r.geminiRequired ? `Preparing initial ${CONFIG.auction.strategyBatchSize}-player Gemini AI strategy` : 'The IPL Arena V11 mega auction is live');
  advance(r, now);
}

const botDelay = r => 0.55 + 0.55 * rng(`${r.seed}:delay:${r.version}`)();

export function advance(r, now) {
  if (r.cursor >= r.queue.length) {
    if (!r.round && r.unsold.length && !keys.every(k => r.teams[k].squad.length === 24)) {
      r.round = 1;
      r.queue = shuffled([...new Set(r.unsold)], `${r.seed}:accelerated`)
        .sort((a, b) => +!r.nominations.includes(a) - +!r.nominations.includes(b));
      delete r.activeStrategy;
      delete r.previousStrategy;
      delete r.stagedStrategy;
      delete r.strategyRequested;
      delete r.strategyError;
      r.strategyLifecycle = 'IDLE';
      r.cursor = 0;
      r.unsold = [];
      event(r, 'set', 'Accelerated auction: unsold players restart at base price');
    } else {
      finish(r);
      return;
    }
  }

  const nextLot = (r.lot || 0) + 1;
  const nextId = r.queue[r.cursor];

  const covers = plan =>
    plan?.round === r.round &&
    keys.filter(k => !r.teams[k].owner).every(k => plan.teams?.[k]?.bids?.[nextLot]?.id === nextId);

  if (covers(r.stagedStrategy)) {
    r.previousStrategy = r.activeStrategy;
    r.activeStrategy = r.stagedStrategy;
    delete r.stagedStrategy;
    delete r.nextBatchRange;
    r.strategyLifecycle = 'ACTIVE';
    r.strategyStatus = 'active';
  }

  if (r.geminiRequired && !covers(r.activeStrategy)) {
    if (!r.strategyWaiting) {
      r.strategyWaiting = true;
      r.version++;
    }
    r.deadline = 0;
    return;
  }

  r.strategyWaiting = false;
  r.current = r.queue[r.cursor++];
  r.lot = nextLot;
  r.skipVotes = [];
  r.bid = 0;
  r.highest = null;
  r.deadline = now + bidWindow(r);
  r.bot_at = now + botDelay(r);
  r.version++;
}

export function bid(r, k, amount, now, expected, version) {
  if (r.phase !== 'auction' || r.paused || !r.current || now >= r.deadline) {
    throw Error('Bidding window closed');
  }
  if (expected !== undefined && expected !== r.current) throw Error('Player has changed');
  if (version !== undefined && version !== r.version) throw Error('Bid state changed; try again');
  if (k === r.highest) throw Error('You already lead the bidding');

  const legalAmounts = !r.highest ? [P[r.current].base] : [nextBid(r), aggressiveBid(r), tripleBid(r)];
  if (!legalAmounts.includes(amount)) throw Error('Price changed; use Standard, Double, or Triple legal bid');
  if (amount > maxBid(r, k, r.current)) throw Error('Bid blocked: purse, slot limit or reserved squad completion');
  if (r.skipVotes?.includes(k)) throw Error('Cancel skip before bidding');

  const mult = !r.highest ? 1 : amount === tripleBid(r) ? 3 : amount === aggressiveBid(r) ? 2 : 1;
  r.highest = k;
  r.bid = amount;
  r.deadline = now + bidWindow(r);
  r.bot_at = now + botDelay(r);

  event(r, 'bid', `${k} bids ₹${(amount / 100).toFixed(2)} Cr${mult > 1 ? ` (${mult}×)` : ''}`, {
    team: k, price: amount, player: r.current, multiplier: mult
  });
}

export function sell(r, now) {
  const id = r.current;
  const k = r.highest;
  if (k) {
    const t = r.teams[k];
    const remainingPool = PLAYERS.filter(q => !r.sold[q.id]);
    const fmv = fairMarketValue(P[id], remainingPool, r);
    const marg = marginalXIImprovement(t.squad, id, P);
    t.purse -= r.bid;
    t.squad.push(id);
    r.sold[id] = {
      team: k,
      price: r.bid,
      sequence: r.version,
      fairValue: fmv.fairValue,
      historicalRef: fmv.historicalRef,
      confidence: fmv.confidence,
      marginalXiGain: marg
    };
    event(r, 'sold', `${P[id].name} → ${k} · ₹${(r.bid / 100).toFixed(2)} Cr`, {
      player: id, team: k, price: r.bid, fairValue: fmv.fairValue
    });
  } else {
    r.unsold.push(id);
    event(r, 'unsold', P[id].name + ' remains unsold', { player: id });
  }
  r.current = null;
  r.highest = null;
  r.bid = 0;
  r.deadline = now + 0.8;
}

export function optimize(t, eligible = t.squad) {
  t.xi = bestXI(eligible);
  t.keeper = t.xi.find(i => P[i].role === 'WK');
  t.captain = [...t.xi].sort((a, b) => P[b].rating - P[a].rating)[0];
  t.impact = null;
}

export function finish(r) {
  const w = witness(r);
  if (!w) {
    r.phase = 'blocked';
    event(r, 'error', 'No valid completion allocation found');
    return;
  }
  for (const k of keys) {
    const t = r.teams[k];
    for (const i of w[k].ids) {
      const fmv = fairMarketValue(P[i], [], r);
      t.squad.push(i);
      t.purse -= P[i].base;
      r.sold[i] = { team: k, price: P[i].base, sequence: r.version, fairValue: fmv.fairValue, historicalRef: fmv.historicalRef, confidence: fmv.confidence, marginalXiGain: 0 };
      event(r, 'completion', `${P[i].name} → ${k} at base price`, { player: i, team: k, price: P[i].base });
    }
    optimize(t);
    if (!valid(t.squad)) throw Error('Invalid completion');
  }
  r.unsold = ORDER.filter(i => !r.sold[i]);
  r.current = null;
  r.highest = null;
  r.phase = 'selection';
  if (r.activeStrategy) r.strategyLifecycle = 'COMPLETED';
  event(r, 'complete', 'All ten squads complete! Review evaluations, league rotation & playing XIs.');
}

export function valuation(r, k, p) {
  return franchiseValuation(r, k, p, P, PLAYERS, counts, rng).maxBid;
}

function strategyItem(r, k, p) {
  const item = r.activeStrategy?.teams?.[k]?.bids?.[r.lot];
  return item?.id === p.id ? item : undefined;
}

export function strategyCap(r, k, p) {
  const plan = r.activeStrategy;
  const item = plan?.teams?.[k]?.bids?.[r.lot];
  const localInfo = franchiseValuation(r, k, p, P, PLAYERS, counts, rng);
  const legalMax = maxBid(r, k, p.id);
  const currentAsk = nextBid(r);
  const t = r.teams[k];

  // Marquee expenditure pacing (soft brake after marquee bucket target ₹40-50 Cr)
  const marqueeSpent = t.squad
    .filter(id => P[id].rating >= 94)
    .reduce((sum, id) => sum + (r.sold[id]?.price || 0), 0);
  const marqueeHeadroom = p.rating >= 94 && r.round === 0
    ? Math.max(p.base, 5400 - marqueeSpent)
    : Infinity;

  if (item?.id === p.id) {
    // Respect explicit Gemini pass unless it's a deep bargain for an urgent gap
    if (item.max === 0) {
      if (localInfo.needMult >= 1.15 && currentAsk <= localInfo.fairValue * 0.50) {
        return Math.min(Math.round(localInfo.fairValue * 0.65), legalMax, CONFIG.auction.individualPurchaseLimitLakhs);
      }
      return 0;
    }

    // Track actual batch spend since snapshot to enforce batchBudget discipline
    const planTeam = plan.teams[k];
    const batchSpent = Object.entries(r.sold)
      .filter(([id, rec]) => rec.team === k && !(plan.soldIds || []).includes(id))
      .reduce((sum, [, rec]) => sum + rec.price, 0);
    // Allow up to 15% soft flex on batchBudget ONLY for priority-5 essential targets
    const flexFactor = item.priority >= 5 ? 1.15 : 1.0;
    const remainingBatchBudget = Math.max(0, Math.floor((planTeam.batchBudget || 0) * flexFactor) - batchSpent);

    // Stronger role-saturation decay when team already signed players of this role during the batch
    const ownNow = t.squad.filter(id => P[id].role === p.role).length;
    const added = Math.max(0, ownNow - (planTeam.roles[p.role] || 0));
    const decay = Math.pow(0.76, added);
    const baseMax = item.max * decay;

    // Blend Gemini strategy with live local squad-aware valuation (55/45 so live purse/gaps matter)
    const reconciled = Math.round(0.55 * baseMax + 0.45 * localInfo.maxBid);
    const bounded = Math.max(Math.round(baseMax * 0.50), Math.min(Math.round(baseMax * 1.25), reconciled));
    const boosted = bargainBoostCap(r, k, p, currentAsk, bounded, localInfo);

    // Enforce batchBudget (still allowing deep bargain steals at <= 45% fair value)
    const budgetCap = currentAsk <= localInfo.fairValue * 0.45 && localInfo.needMult >= 0.85
      ? Math.max(remainingBatchBudget, Math.round(localInfo.fairValue * 0.55))
      : remainingBatchBudget;

    return Math.max(0, Math.min(boosted, budgetCap, marqueeHeadroom, legalMax, CONFIG.auction.individualPurchaseLimitLakhs));
  }

  if (r.geminiRequired) return 0;
  const boosted = bargainBoostCap(r, k, p, currentAsk, localInfo.maxBid, localInfo);
  return Math.max(0, Math.min(boosted, marqueeHeadroom, legalMax, CONFIG.auction.individualPurchaseLimitLakhs));
}

// Resolve AI-vs-AI bidding war cleanly when all connected humans skip a lot
export function resolveSkippedLot(r, now = clock()) {
  if (r.phase !== 'auction' || !r.current) return;
  const p = P[r.current];
  for (let guard = 0; guard < 180 && r.current; guard++) {
    const amount = nextBid(r);
    const random = rng(`${r.seed}:skip:${r.version}:${guard}`);
    const choices = keys
      .filter(k => !r.teams[k].owner && k !== r.highest && r.teams[k].purse >= amount)
      .map(k => ({
        k,
        v: strategyCap(r, k, p),
        jitter: 0.90 + 0.20 * random(),
        item: strategyItem(r, k, p)
      }))
      .filter(c => c.v >= amount)
      .sort((a, b) =>
        b.v * b.jitter * (0.8 + 0.08 * (b.item?.priority ?? 3)) -
        a.v * a.jitter * (0.8 + 0.08 * (a.item?.priority ?? 3))
      );

    let placed = false;
    for (const { k, v, item } of choices) {
      try {
        const legal = Math.min(v, maxBid(r, k, p.id));
        let chosenAmount = amount;
        if (r.highest) {
          const aggr = item?.aggressiveness ?? 0;
          const tri = tripleBid(r), dbl = aggressiveBid(r);
          if (aggr === 2 && tri <= legal && random() < 0.45) chosenAmount = tri;
          else if (aggr >= 1 && dbl <= legal && random() < 0.50) chosenAmount = dbl;
          else if (dbl <= legal && (legal - dbl) >= 200 && random() < 0.25) chosenAmount = dbl;
        }
        // Keep deadline valid during synchronous fast-forward
        r.deadline = now + bidWindow(r);
        bid(r, k, chosenAmount, now);
        placed = true;
        break;
      } catch {
        // Try next eligible AI franchise
      }
    }
    if (!placed) break;
  }
  sell(r, now);
}

export function tick(r, now = clock()) {
  if (r.phase !== 'auction' || r.paused) return false;

  if (!r.current) {
    if (now >= r.deadline) {
      const version = r.version, phase = r.phase;
      advance(r, now);
      return r.version !== version || r.phase !== phase;
    }
    return false;
  }

  if (now >= r.deadline) {
    sell(r, now);
    return true;
  }

  if (now < r.bot_at) return false;

  const amount = nextBid(r);
  const p = P[r.current];
  const random = rng(`${r.seed}:${r.version}`);

  const choices = keys
    .filter(k => !r.teams[k].owner && k !== r.highest && r.teams[k].purse >= amount)
    .map(k => ({
      k,
      v: strategyCap(r, k, p),
      jitter: 0.88 + 0.24 * random(),
      item: strategyItem(r, k, p)
    }))
    .filter(c => c.v >= amount)
    .sort((a, b) =>
      b.v * b.jitter * (0.8 + 0.08 * (b.item?.priority ?? 3)) -
      a.v * a.jitter * (0.8 + 0.08 * (a.item?.priority ?? 3))
    );

  for (const { k, v, item } of choices) {
    try {
      const legal = Math.min(v, maxBid(r, k, p.id));
      let chosenAmount = amount;
      if (r.highest) {
        const aggr = item?.aggressiveness ?? 0;
        const tri = tripleBid(r), dbl = aggressiveBid(r);
        if (aggr === 2 && tri <= legal && random() < 0.40) chosenAmount = tri;
        else if (aggr >= 1 && dbl <= legal && random() < 0.45) chosenAmount = dbl;
        else if (dbl <= legal && (legal - dbl) >= 200 && random() < 0.18) chosenAmount = dbl;
      }
      bid(r, k, chosenAmount, now);
      return true;
    } catch {
      // Try next interested AI franchise
    }
  }

  r.bot_at = now + 0.65;
  return false;
}
