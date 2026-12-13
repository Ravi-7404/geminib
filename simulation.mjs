import { getPhaseBattingPool, getPhaseBowlingPool, historicalType, coverage } from './historical.mjs';
import { P, keys, counts, rng } from './engine.mjs';
import { CONFIG } from './config.mjs';
import { sampleBattingFallback, sampleBowlingFallback, historicalSmoothingProb } from './fallback.mjs';
import { choosePitch, contextualSample } from './match-context.mjs';
import { optimizeBowlingPlan, adaptiveRevisePlan } from './bowling-plan.mjs';
import { buildLeagueRotation } from './rotation.mjs';
import { selectPlayoffXI } from './playoff-xi.mjs';

const BOWLER_WICKETS = new Set(['bowled', 'caught', 'caught and bowled', 'lbw', 'stumped', 'hit wicket']);
const FREE_HIT_OUTS = new Set(['run out', 'obstructing the field', 'hit the ball twice']);

export function generateOverPartition(random, balancedMode = false) {
  const minK = balancedMode ? 1 : CONFIG.simulation.battingInfluenceMinimum;
  const maxK = balancedMode ? 5 : CONFIG.simulation.battingInfluenceMaximum;
  const K = minK + Math.floor(random() * (maxK - minK + 1));
  const slots = [...Array(K).fill('BAT'), ...Array(6 - K).fill('BOWL')];
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return { K, batCount: K, bowlCount: 6 - K, partition: slots };
}

export function innings(random, xi, opp, opts = {}) {
  const {
    target = null,
    limit = 120,
    maxWickets = 10,
    log = true,
    planObj = null,
    manualPlan = null,
    pitch = { type: 'balanced', synthetic: true, enabled: false },
    inningsNo = 1,
    simConfig = CONFIG.simulation
  } = opts;

  const eligibleBowlers = opp.filter(id => ['BOWL', 'AR'].includes(P[id].role));
  if (eligibleBowlers.length < 5 && limit > 6) throw Error('Need at least 5 eligible bowling options');

  let computedPlan;
  if (limit === 120) {
    if (Array.isArray(manualPlan) && manualPlan.length === 20) {
      computedPlan = {
        plan: [...manualPlan],
        details: manualPlan.map((id, ov) => ({ over: ov + 1, phase: ['PP', 'MID', 'DEATH'][ov < 6 ? 0 : ov < 15 ? 1 : 2], bowlerId: id, suitability: null, phaseEconomy: null, phaseSR: null }))
      };
    } else {
      computedPlan = planObj || optimizeBowlingPlan(opp, P, pitch.type);
    }
  } else {
    computedPlan = { plan: [eligibleBowlers[0] || opp[0]], details: [] };
  }

  let activePlan = [...computedPlan.plan];
  const plannedBowlers = [...computedPlan.plan];
  const tacticalChanges = [];

  const bat = Object.fromEntries(xi.map((id, idx) => [id, {
    id, pos: idx + 1, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null, bowlerId: null, entered: false
  }]));
  const bow = Object.fromEntries((eligibleBowlers.length ? eligibleBowlers : [opp[0]]).map(id => [id, {
    id, balls: 0, runs: 0, wickets: 0, dots: 0, wides: 0, noballs: 0, boundaries: 0, maidens: 0
  }]));

  let a = 0, b = 1, nextIdx = 2;
  bat[xi[a]].entered = bat[xi[b]].entered = true;

  let runs = 0, wickets = 0, balls = 0, extras = 0, stand = 0, freeHit = false;
  const extraBreakdown = { wides: 0, noballs: 0, byes: 0, legbyes: 0, penalty: 0 };
  const phaseScores = { PP: { runs: 0, wickets: 0 }, MID: { runs: 0, wickets: 0 }, DEATH: { runs: 0, wickets: 0 } };
  const fow = [], partnerships = [], events = [], overLogs = [];
  const sourceCounts = { HISTORICAL_BATTING: 0, HISTORICAL_BOWLING: 0, FALLBACK_BATTING: 0, FALLBACK_BOWLING: 0 };

  const totalOvers = Math.ceil(limit / 6);
  let lastBowler = null;

  for (let overIdx = 0; overIdx < totalOvers; overIdx++) {
    if (balls >= limit || wickets >= maxWickets || (target !== null && runs >= target)) break;

    if (limit === 120 && simConfig.adaptiveBowlingEnabled && overIdx > 0 && !manualPlan) {
      const usedOvers = Object.fromEntries(eligibleBowlers.map(id => [id, Math.floor(bow[id].balls / 6)]));
      const rrr = target !== null ? (6 * Math.max(0, target - runs)) / Math.max(1, limit - balls) : null;
      const rev = adaptiveRevisePlan({
        xi: opp, P, currentOver: overIdx, usedOvers, lastBowler, currentPlan: activePlan, pitchType: pitch.type,
        matchState: { rrr, partnership: stand, bowlerStats: bow }
      });
      if (rev.changed) {
        activePlan = rev.plan;
        tacticalChanges.push({ over: overIdx + 1, planned: plannedBowlers[overIdx], actual: activePlan[overIdx], reason: rev.reason });
      }
    }

    const bowlerId = activePlan[overIdx];
    const bo = bow[bowlerId];
    const phaseIdx = overIdx < 6 ? 0 : overIdx < 15 ? 1 : 2;
    const phaseName = ['PP', 'MID', 'DEATH'][phaseIdx];
    const part = generateOverPartition(random, simConfig.balancedModeEnabled);
    const overRecord = {
      over: overIdx + 1,
      phase: phaseName,
      plannedBowler: plannedBowlers[overIdx],
      actualBowler: bowlerId,
      K: part.K,
      batSlots: part.batCount,
      bowlSlots: part.bowlCount,
      partition: part.partition,
      deliveries: []
    };

    let overRunsCharged = 0;
    let legalInOver = 0;
    let illegalStreak = 0;

    while (legalInOver < 6 && balls < limit && wickets < maxWickets && (target === null || runs < target)) {
      const slotType = part.partition[legalInOver];
      const strikerId = xi[a];
      const nonStrikerId = xi[b];
      const bb = bat[strikerId];
      const rrr = target !== null ? (6 * Math.max(0, target - runs)) / Math.max(1, limit - balls) : null;

      let d, smoothed = false, contextual = false;
      const minBalls = simConfig.minimumPhaseHistoricalBalls;

      if (slotType === 'BAT') {
        const pool = getPhaseBattingPool(strikerId, phaseIdx);
        let useHist = pool.legalCount >= minBalls;
        if (useHist && simConfig.historicalSmoothingEnabled) {
          const pHist = historicalSmoothingProb(pool.legalCount);
          if (pHist < 1) { smoothed = true; useHist = random() < pHist; }
        }
        if (useHist) {
          const res = contextualSample(random, pool.records, {
            isBat: true, ballsFaced: bb.balls, target, rrr, pitchType: pitch.type, bowlerStyle: historicalType(bowlerId), inningsNo
          }, simConfig);
          d = { ...res.delivery, sourceType: 'HISTORICAL_BATTING' };
          contextual = res.contextualApplied;
        } else {
          d = sampleBattingFallback(random);
        }
      } else {
        const pool = getPhaseBowlingPool(bowlerId, phaseIdx);
        let useHist = pool.legalCount >= minBalls;
        if (useHist && simConfig.historicalSmoothingEnabled) {
          const pHist = historicalSmoothingProb(pool.legalCount);
          if (pHist < 1) { smoothed = true; useHist = random() < pHist; }
        }
        if (useHist) {
          const res = contextualSample(random, pool.records, {
            isBat: false, ballsFaced: bb.balls, target, rrr, pitchType: pitch.type, bowlerStyle: historicalType(bowlerId), inningsNo
          }, simConfig);
          d = { ...res.delivery, sourceType: 'HISTORICAL_BOWLING' };
          contextual = res.contextualApplied;
        } else {
          d = sampleBowlingFallback(random);
        }
      }

      const isLegal = !d.wd && !d.nb;
      if (!isLegal) {
        if (++illegalStreak > 4) {
          d = slotType === 'BAT' ? sampleBattingFallback(random) : sampleBowlingFallback(random);
        }
      } else {
        illegalStreak = 0;
      }

      const legalNow = !d.wd && !d.nb;
      sourceCounts[d.sourceType]++;

      const validStrikerOut = d.out && (!(freeHit || d.nb) || FREE_HIT_OUTS.has(d.out));
      const validNonStrikerOut = Boolean(d.non);
      const victimId = validStrikerOut ? strikerId : validNonStrikerOut ? nonStrikerId : null;
      const dismissalKind = validStrikerOut ? d.out : validNonStrikerOut ? 'run out' : null;

      const score = d.r + d.e;
      runs += score;
      extras += d.e;
      stand += score;
      phaseScores[phaseName].runs += score;

      const chargedToBowler = score - (d.bye || 0);
      bo.runs += chargedToBowler;
      overRunsCharged += chargedToBowler;
      bo.wides += d.wd || 0;
      bo.noballs += d.nb || 0;
      if (legalNow && chargedToBowler === 0) bo.dots++;
      if ((d.r === 4 || d.r === 6) && d.boundary) bo.boundaries++;

      extraBreakdown.wides += d.wd || 0;
      extraBreakdown.noballs += d.nb || 0;
      extraBreakdown.byes += d.byesOnly || 0;
      extraBreakdown.legbyes += d.legbyesOnly || 0;
      extraBreakdown.penalty += d.penalty || 0;

      bb.runs += d.r;
      if (d.r === 4 && d.boundary) bb.fours++;
      if (d.r === 6 && d.boundary) bb.sixes++;
      if (!d.wd) bb.balls++;

      const slotIndexBefore = legalInOver;
      const label = `${overIdx}.${legalInOver + 1}${legalNow ? '' : '+'}`;
      if (legalNow) { balls++; legalInOver++; bo.balls++; freeHit = false; }
      if (d.nb) freeHit = true;

      const completedPhysicalRuns = score - (d.wd ? 1 : 0) - (d.nb ? 1 : 0) - (d.penalty || 0);
      if (completedPhysicalRuns % 2 === 1) [a, b] = [b, a];

      if (victimId !== null) {
        wickets++;
        phaseScores[phaseName].wickets++;
        bat[victimId].out = true;
        bat[victimId].dismissal = dismissalKind;
        if (validStrikerOut && BOWLER_WICKETS.has(dismissalKind)) {
          bo.wickets++;
          bat[victimId].bowlerId = bowlerId;
        }
        fow.push({ wicket: wickets, runs, over: label, playerId: victimId, dismissal: dismissalKind });
        partnerships.push({ runs: stand, wicket: wickets });
        stand = 0;
        if (nextIdx < xi.length && wickets < maxWickets) {
          const incoming = xi[nextIdx];
          if (xi[a] === victimId) a = nextIdx++;
          else b = nextIdx++;
          bat[incoming].entered = true;
        }
      }

      const ev = {
        ball: label,
        over: overIdx + 1,
        slotIndex: slotIndexBefore,
        slotType,
        sourceType: d.sourceType,
        smoothed,
        contextual,
        batter: strikerId,
        nonStriker: nonStrikerId,
        bowler: bowlerId,
        phase: phaseName,
        deliveryRuns: score,
        batterRuns: d.r,
        extras: d.e,
        legal: legalNow,
        outcome: victimId !== null ? 'W' : d.wd ? 'Wd' : d.nb ? 'Nb' : String(d.r),
        dismissed: victimId,
        dismissal: dismissalKind,
        runs,
        wickets,
        sourceMatchId: d.sourceMatchId ?? null,
        sourceDate: d.sourceDate ?? null,
        sourceDelivery: d.sourceDelivery ?? null
      };
      overRecord.deliveries.push(ev);
      if (log) events.push(ev);
    }

    if (legalInOver === 6) {
      [a, b] = [b, a];
      if (overRunsCharged === 0) bo.maidens++;
    }
    lastBowler = bowlerId;
    overLogs.push(overRecord);
  }

  if (stand > 0) partnerships.push({ runs: stand, wicket: null });
  for (const x of Object.values(bat)) x.sr = x.balls ? Number((100 * x.runs / x.balls).toFixed(2)) : 0;
  for (const x of Object.values(bow)) x.economy = x.balls ? Number((6 * x.runs / x.balls).toFixed(2)) : 0;

  return {
    runs, wickets, balls, extras, extraBreakdown, phaseScores,
    bat, bowl: bow, fow, partnerships, events, overLogs,
    bowlingPlan: { planned: plannedBowlers, actual: activePlan, details: computedPlan.details, tacticalChanges },
    sourceCounts,
    historicalCount: sourceCounts.HISTORICAL_BATTING + sourceCounts.HISTORICAL_BOWLING,
    syntheticCount: sourceCounts.FALLBACK_BATTING + sourceCounts.FALLBACK_BOWLING
  };
}

// 70-MATCH SYMMETRIC LEAGUE FIXTURE (every team plays 14 matches: all 9 opponents once + 5 twice)
export function fixture() {
  let a = [...keys];
  const rounds = [];
  for (let j = 0; j < 9; j++) {
    rounds.push(Array.from({ length: 5 }, (_, i) => (j + i) % 2 === 0 ? [a[i], a.at(-i - 1)] : [a.at(-i - 1), a[i]]));
    a = [a[0], a.at(-1), ...a.slice(1, -1)];
  }
  return [...rounds.flat(), ...rounds.slice(0, 5).flat().map(([x, y]) => [y, x])];
}

export function ensureRotationSchedules(r) {
  if (r.rotationSchedules && r.rotationReports) return;
  r.rotationSchedules = {};
  r.rotationReports = {};
  for (const k of keys) {
    const res = buildLeagueRotation(r.teams[k].squad, P, counts, rng, `${r.seed}:rotation:${k}`);
    r.rotationSchedules[k] = res.matches;
    r.rotationReports[k] = res.report;
  }
}

export function standings(r) {
  const t = Object.fromEntries(keys.map(k => [k, {
    team: k, played: 0, wins: 0, losses: 0, ties: 0, points: 0, rf: 0, ra: 0, bf: 0, ba: 0, nrr: 0, high: 0, low: null
  }]));
  for (const m of r.matches) {
    if (m.stage !== 'League') continue;
    const [a, b] = m.teams;
    const [x, y] = m.innings;
    for (const [k, v, w] of [[a, x, y], [b, y, x]]) {
      const s = t[k];
      s.played++;
      s.wins += +(m.winner === k);
      s.losses += +(m.winner !== k);
      s.ties += +(Boolean(m.superover));
      s.points += 2 * (m.winner === k);
      s.rf += v.runs;
      s.ra += w.runs;
      // Official IPL NRR rule: all-out innings counts as full 20 overs (120 balls)
      s.bf += v.wickets === 10 ? 120 : v.balls;
      s.ba += w.wickets === 10 ? 120 : w.balls;
      s.high = Math.max(s.high, v.runs);
      s.low = s.low === null ? v.runs : Math.min(s.low, v.runs);
      s.nrr = Number((6 * s.rf / Math.max(1, s.bf) - 6 * s.ra / Math.max(1, s.ba)).toFixed(3));
    }
  }
  const sorted = Object.values(t).sort((a, b) => b.points - a.points || b.nrr - a.nrr || a.team.localeCompare(b.team));
  sorted.forEach((row, idx) => { row.qualified = idx < 4 && row.played > 0; });
  return sorted;
}

function leagueFormMap(r) {
  const map = {};
  for (const m of r.matches) {
    if (m.stage !== 'League') continue;
    for (const inn of m.innings) {
      for (const [id, b] of Object.entries(inn.bat)) {
        if (!b.entered && !b.balls) continue;
        const d = map[id] ??= { innings: 0, runs: 0, balls: 0, bowlBalls: 0, bowlRuns: 0, wickets: 0 };
        d.innings++; d.runs += b.runs; d.balls += b.balls;
      }
      for (const [id, bw] of Object.entries(inn.bowl)) {
        if (!bw.balls) continue;
        const d = map[id] ??= { innings: 0, runs: 0, balls: 0, bowlBalls: 0, bowlRuns: 0, wickets: 0 };
        d.bowlBalls += bw.balls; d.bowlRuns += bw.runs; d.wickets += bw.wickets;
      }
    }
  }
  return map;
}

export function nextMatch(r) {
  const j = r.matches.length;
  let a, b, stage = 'League';
  const fixtures = fixture();

  if (j < 70) {
    [a, b] = fixtures[j];
    ensureRotationSchedules(r);
  } else {
    const top = standings(r).map(x => x.team);
    stage = ['Qualifier 1', 'Eliminator', 'Qualifier 2', 'Final'][j - 70];
    if (!stage) return null;
    if (j === 70) [a, b] = top.slice(0, 2);
    else if (j === 71) [a, b] = top.slice(2, 4);
    else if (j === 72) [a, b] = [r.matches[70].teams.find(k => k !== r.matches[70].winner), r.matches[71].winner];
    else [a, b] = [r.matches[70].winner, r.matches[72].winner];
  }

  const simConfig = r.config?.simulation || CONFIG.simulation;
  const matchSeed = `${r.seed}:match:${j}`;
  const tossRand = rng(`${matchSeed}:toss`);
  const pitchRand = rng(`${matchSeed}:pitch`);
  const inn1Rand = rng(`${matchSeed}:inn1`);
  const inn2Rand = rng(`${matchSeed}:inn2`);
  const soRand = rng(`${matchSeed}:superover`);

  const pitch = choosePitch(pitchRand, simConfig.pitchConditionsEnabled);
  const tossWinner = tossRand() < 0.5 ? a : b;
  const tossDecision = tossRand() < 0.55 ? 'field' : 'bat';
  const [batFirst, batSecond] = (tossWinner === a && tossDecision === 'bat') || (tossWinner === b && tossDecision === 'field')
    ? [a, b] : [b, a];

  let xiFirst, xiSecond, planFirstBowl, planSecondBowl, playoffSelection = null;

  if (stage === 'League') {
    const idxA = r.matches.filter(m => m.stage === 'League' && m.teams.includes(batFirst)).length;
    const idxB = r.matches.filter(m => m.stage === 'League' && m.teams.includes(batSecond)).length;
    xiFirst = r.rotationSchedules[batFirst]?.[idxA] || r.teams[batFirst].xi;
    xiSecond = r.rotationSchedules[batSecond]?.[idxB] || r.teams[batSecond].xi;
    planFirstBowl = optimizeBowlingPlan(xiSecond, P, pitch.type);
    planSecondBowl = optimizeBowlingPlan(xiFirst, P, pitch.type);
  } else {
    const form = leagueFormMap(r);
    const sel1 = selectPlayoffXI(r.teams[batFirst].squad, P, counts, form, pitch.type);
    const sel2 = selectPlayoffXI(r.teams[batSecond].squad, P, counts, form, pitch.type);
    xiFirst = sel1.xi;
    xiSecond = sel2.xi;
    planFirstBowl = sel2.bowlingPlan;
    planSecondBowl = sel1.bowlingPlan;
    playoffSelection = { [batFirst]: { score: sel1.score, breakdown: sel1.breakdown }, [batSecond]: { score: sel2.score, breakdown: sel2.breakdown } };
  }

  const x = innings(inn1Rand, xiFirst, xiSecond, { target: null, limit: 120, maxWickets: 10, log: true, planObj: planFirstBowl, pitch, inningsNo: 1, simConfig });
  const y = innings(inn2Rand, xiSecond, xiFirst, { target: x.runs + 1, limit: 120, maxWickets: 10, log: true, planObj: planSecondBowl, pitch, inningsNo: 2, simConfig });

  let superover = null;
  let winner = x.runs > y.runs ? batFirst : batSecond;

  if (x.runs === y.runs) {
    let sa = 0, sb = 0;
    const soRounds = [];
    for (let attempt = 0; attempt < 10; attempt++) {
      const s1 = innings(soRand, xiFirst.slice(0, 3), xiSecond, { target: null, limit: 6, maxWickets: 2, log: false, pitch, inningsNo: 1, simConfig });
      const s2 = innings(soRand, xiSecond.slice(0, 3), xiFirst, { target: s1.runs + 1, limit: 6, maxWickets: 2, log: false, pitch, inningsNo: 2, simConfig });
      sa = s1.runs; sb = s2.runs;
      soRounds.push([sa, sb]);
      if (sa !== sb) break;
    }
    superover = { rounds: soRounds, final: [sa, sb] };
    winner = sa > sb ? batFirst : sb > sa ? batSecond : (soRand() < 0.5 ? batFirst : batSecond);
  }

  const m = {
    id: j,
    stage,
    matchSeed,
    simVersion: CONFIG.version,
    datasetChecksum: coverage.checksum,
    simMode: simConfig.balancedModeEnabled ? 'balanced (K=1..5)' : 'standard (K=1..6)',
    pitch,
    toss: { winner: tossWinner, decision: tossDecision },
    teams: [batFirst, batSecond],
    xis: { [batFirst]: xiFirst, [batSecond]: xiSecond },
    playoffSelection,
    innings: [x, y],
    winner,
    superover,
    winningMargin: superover
      ? `Super Over (${superover.final[0]}-${superover.final[1]})`
      : winner === batFirst
        ? `${x.runs - y.runs} runs`
        : `${10 - y.wickets} wickets`
  };

  r.matches.push(m);
  if (j === 73) {
    r.champion = winner;
    r.phase = 'finished';
  }
  return m;
}

export function leaders(r) {
  const bat = {}, bowl = {};
  for (const m of r.matches) {
    for (const inn of m.innings) {
      for (const [id, x] of Object.entries(inn.bat)) {
        const d = bat[id] ??= { id: +id, matches: 0, innings: 0, runs: 0, balls: 0, outs: 0, notOuts: 0, fours: 0, sixes: 0, hs: 0, fifties: 0, hundreds: 0 };
        d.matches++;
        if (!x.entered && !x.balls && !x.out) continue;
        d.innings++;
        if (x.out) d.outs++; else d.notOuts++;
        d.hs = Math.max(d.hs, x.runs);
        d.fifties += +(x.runs >= 50 && x.runs < 100);
        d.hundreds += +(x.runs >= 100);
        d.runs += x.runs; d.balls += x.balls; d.fours += x.fours; d.sixes += x.sixes;
      }
      for (const [id, x] of Object.entries(inn.bowl)) {
        if (!x.balls) continue;
        const d = bowl[id] ??= { id: +id, matches: 0, balls: 0, runs: 0, wickets: 0, dots: 0, maidens: 0, four: 0, five: 0, best: [0, 999] };
        d.matches++; d.balls += x.balls; d.runs += x.runs; d.wickets += x.wickets; d.dots += x.dots || 0; d.maidens += x.maidens || 0;
        d.four += +(x.wickets === 4); d.five += +(x.wickets >= 5);
        if (x.wickets > d.best[0] || (x.wickets === d.best[0] && x.runs < d.best[1])) d.best = [x.wickets, x.runs];
      }
    }
  }
  for (const d of Object.values(bat)) {
    d.average = Number((d.runs / Math.max(1, d.outs)).toFixed(2));
    d.sr = Number((100 * d.runs / Math.max(1, d.balls)).toFixed(2));
  }
  for (const d of Object.values(bowl)) {
    d.overs = `${Math.floor(d.balls / 6)}.${d.balls % 6}`;
    d.economy = Number((6 * d.runs / Math.max(1, d.balls)).toFixed(2));
    d.average = Number((d.runs / Math.max(1, d.wickets)).toFixed(2));
    d.sr = Number((d.balls / Math.max(1, d.wickets)).toFixed(2));
  }
  return {
    batting: Object.values(bat).sort((a, b) => b.runs - a.runs || b.sr - a.sr),
    bowling: Object.values(bowl).sort((a, b) => b.wickets - a.wickets || a.economy - b.economy)
  };
}
