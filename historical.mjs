import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { P, PLAYERS } from './engine.mjs';
import { buildBowlingProfiles, phaseOfOver } from './bowling-profile.mjs';
import { batterSettlingBucket } from './match-context.mjs';

const styles = JSON.parse(readFileSync(new URL('./bowling-styles.json', import.meta.url), 'utf8'));
const aliases = JSON.parse(readFileSync(new URL('./aliases.json', import.meta.url), 'utf8'));
const spin = new Set(styles.spin);
const pace = new Set(styles.pace);

const norm = n => String(n || '').normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '');
const ignored = new Set(['retired hurt', 'retired not out']);
const BOWLER_WICKETS = new Set(['bowled', 'caught', 'caught and bowled', 'lbw', 'stumped', 'hit wicket']);

const byName = new Map();
const mapping = new Map();
const typeCache = new Map();
// Phase-indexed pools by catalog player ID: id -> [ { records, legalCount }, ...3 phases ]
const batPhasePools = new Map();
const bowlPhasePools = new Map();
const rawBowlPoolsByPlayerId = new Map();

export let coverage = { loaded: false, checksum: null, matched: 0, battingMatched: 0, missing: [], players: [] };

const typeOfName = n => (spin.has(n) ? 'spin' : pace.has(n) ? 'pace' : 'unknown');

export function loadHistory(path = process.env.HISTORICAL_JSON_PATH || new URL('./ipl_2023_2026_all.json', import.meta.url)) {
  for (const m of [byName, mapping, typeCache, batPhasePools, bowlPhasePools, rawBowlPoolsByPlayerId]) m.clear();
  if (!existsSync(path)) {
    coverage = { loaded: false, checksum: null, matched: 0, battingMatched: 0, missing: PLAYERS.map(p => p.name), players: [] };
    buildBowlingProfiles(PLAYERS, rawBowlPoolsByPlayerId, historicalType);
    return coverage;
  }

  const rawText = readFileSync(path, 'utf8');
  const checksum = createHash('sha256').update(rawText).digest('hex').slice(0, 16);
  const matches = JSON.parse(rawText);
  if (!Array.isArray(matches) || !matches.length) throw Error('Historical JSON must contain an array of matches');

  const registry = new Map(), ambiguous = new Set();
  for (const m of matches) {
    for (const [n, id] of Object.entries(m.info?.registry?.people || {})) {
      if (registry.has(n) && registry.get(n) !== id) ambiguous.add(n);
      else registry.set(n, id);
    }
  }
  const identity = n => (registry.has(n) && !ambiguous.has(n) ? registry.get(n) : 'name:' + n);
  const recordName = n => { if (!n) return null; const id = identity(n); byName.set(n, id); return id; };
  for (const [n] of registry) recordName(n);

  const batByIdentity = new Map();
  const bowlByIdentity = new Map();
  const seasons = {};
  let deliveries = 0;

  matches.forEach((m, mIdx) => {
    const year = String(m.info?.season ?? 'unknown');
    seasons[year] = (seasons[year] || 0) + 1;
    const matchId = `${year}-M${m.info?.event?.match_number ?? mIdx + 1}`;
    const matchDate = m.info?.dates?.[0] ?? null;

    for (const inn of m.innings || []) {
      if (inn.super_over) continue; // Keep Super Over records separate
      const faced = new Map();
      for (const o of inn.overs || []) {
        const overIdx = Number(o.over);
        if (!Number.isInteger(overIdx) || overIdx < 0 || overIdx > 19) continue;
        const phase = phaseOfOver(overIdx);

        for (const d of o.deliveries || []) {
          if (!d.batter || !d.bowler || !d.runs || !Number.isInteger(d.runs.batter) || !Number.isInteger(d.runs.extras)) continue;
          const a = recordName(d.batter);
          const b = recordName(d.bowler);
          const x = d.extras || {};
          const wd = x.wides || 0;
          const nb = x.noballs || 0;
          const byesOnly = x.byes || 0;
          const legbyesOnly = x.legbyes || 0;
          const penalty = x.penalty || 0;
          const legal = !wd && !nb;
          const ws = (d.wickets || []).filter(w => !ignored.has(w.kind));
          const strikerOut = ws.find(w => w.player_out === d.batter)?.kind || '';
          const nonStrikerOut = ws.some(w => w.player_out === d.non_striker && w.kind === 'run out');
          const ballsBefore = faced.get(a) || 0;

          const rec = {
            r: d.runs.batter,
            e: d.runs.extras,
            wd,
            nb,
            bye: byesOnly + legbyesOnly + penalty,
            byesOnly,
            legbyesOnly,
            penalty,
            boundary: !d.runs.non_boundary,
            out: strikerOut,
            non: nonStrikerOut,
            legal,
            bowlerWicket: Boolean(strikerOut && BOWLER_WICKETS.has(strikerOut)),
            overIdx,
            phase,
            settlingBucket: batterSettlingBucket(ballsBefore),
            sourceMatchId: matchId,
            sourceDate: matchDate,
            sourceDelivery: d.actual_delivery ?? `${overIdx}.?`
          };

          if (!batByIdentity.has(a)) batByIdentity.set(a, []);
          batByIdentity.get(a).push(rec);
          if (!bowlByIdentity.has(b)) bowlByIdentity.set(b, []);
          bowlByIdentity.get(b).push(rec);
          deliveries++;
          if (!wd) faced.set(a, ballsBefore + 1);
        }
      }
    }
  });

  // Match catalog players to historical identities
  const names = [...byName.keys()].filter(n => batByIdentity.has(byName.get(n)) || bowlByIdentity.has(byName.get(n)));
  const seen = new Map();
  const conflicts = [];
  for (const p of PLAYERS) {
    const parts = p.name.toLowerCase().split(/\s+/);
    const last = parts.at(-1), initial = parts[0][0];
    const exact = names.filter(n => norm(n) === norm(p.name));
    const candidates = names.filter(n => n.toLowerCase().split(/\s+/).at(-1) === last && n[0].toLowerCase() === initial);
    const uniq = ns => [...new Set(ns.map(n => byName.get(n)))];
    const ids = uniq(exact.length ? exact : candidates);
    const alias = aliases[p.name];
    const id = alias ? byName.get(alias) : (ids.length === 1 ? ids[0] : null);
    if (!id || (!batByIdentity.has(id) && !bowlByIdentity.has(id))) continue;
    if (seen.has(id)) { conflicts.push([seen.get(id), p.name]); continue; }
    seen.set(id, p.name);
    mapping.set(p.id, id);

    // Build phase-indexed pools for fast O(1) runtime lookup
    const bRecs = batByIdentity.get(id) || [];
    const bp = Array.from({ length: 3 }, () => ({ records: [], legalCount: 0 }));
    for (const r of bRecs) { bp[r.phase].records.push(r); if (r.legal) bp[r.phase].legalCount++; }
    batPhasePools.set(p.id, bp);

    const wRecs = bowlByIdentity.get(id) || [];
    rawBowlPoolsByPlayerId.set(p.id, wRecs);
    const wp = Array.from({ length: 3 }, () => ({ records: [], legalCount: 0 }));
    for (const r of wRecs) { wp[r.phase].records.push(r); if (r.legal) wp[r.phase].legalCount++; }
    bowlPhasePools.set(p.id, wp);
  }

  buildBowlingProfiles(PLAYERS, rawBowlPoolsByPlayerId, historicalType);

  coverage = {
    loaded: true,
    checksum,
    matches: matches.length,
    seasons,
    deliveries,
    matched: mapping.size,
    battingMatched: PLAYERS.filter(p => hasHistory(p.id)).length,
    missing: PLAYERS.filter(p => !hasHistory(p.id)).map(p => p.name),
    conflicts,
    players: PLAYERS.map(p => {
      const bp = batPhasePools.get(p.id);
      const wp = bowlPhasePools.get(p.id);
      return {
        id: p.id,
        name: p.name,
        battingDeliveries: bp ? bp.reduce((s, x) => s + x.records.length, 0) : 0,
        battingPhaseLegal: bp ? bp.map(x => x.legalCount) : [0, 0, 0],
        bowlingDeliveries: wp ? wp.reduce((s, x) => s + x.records.length, 0) : 0,
        bowlingPhaseLegal: wp ? wp.map(x => x.legalCount) : [0, 0, 0],
        bowlingType: historicalType(p.id)
      };
    })
  };
  return coverage;
}

export function historicalType(id) {
  if (typeCache.has(id)) return typeCache.get(id);
  const key = mapping.get(id);
  let type = 'unknown';
  if (key) {
    for (const n of spin) if (byName.get(n) === key) { type = 'spin'; break; }
    if (type === 'unknown') for (const n of pace) if (byName.get(n) === key) { type = 'pace'; break; }
  }
  if (type === 'unknown') {
    const s = String(P[id]?.bowling_style || '').toLowerCase();
    type = /spin|break|orthodox|chinaman|googly/.test(s) ? 'spin' : /pace|fast|medium|seam/.test(s) ? 'pace' : 'unknown';
  }
  typeCache.set(id, type);
  return type;
}

export const hasHistory = id => {
  const bp = batPhasePools.get(id);
  return Boolean(bp && bp.some(x => x.legalCount > 0));
};

const EMPTY_POOL = Object.freeze({ records: [], legalCount: 0 });
export const getPhaseBattingPool = (playerId, phaseIdx) => batPhasePools.get(playerId)?.[phaseIdx] || EMPTY_POOL;
export const getPhaseBowlingPool = (playerId, phaseIdx) => bowlPhasePools.get(playerId)?.[phaseIdx] || EMPTY_POOL;

loadHistory();
