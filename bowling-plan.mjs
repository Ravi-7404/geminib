import { getBowlingProfile, phaseOfOver } from './bowling-profile.mjs';

const planCache = new Map();

function pitchMultiplier(profile, pitchType) {
  if (!pitchType || pitchType === 'balanced') return 1.0;
  if (pitchType === 'green') return profile?.style === 'pace' ? 1.08 : 0.94;
  if (pitchType === 'dry') return profile?.style === 'spin' ? 1.10 : 0.95;
  if (pitchType === 'slow') return profile?.style === 'spin' ? 1.06 : 0.97;
  return 1.0;
}

export function isLegalPlan(plan, eligibleIds) {
  if (!Array.isArray(plan) || plan.length !== 20) return false;
  const used = new Map();
  for (let i = 0; i < 20; i++) {
    const id = plan[i];
    if (!eligibleIds.includes(id)) return false;
    if (i > 0 && plan[i - 1] === id) return false;
    const c = (used.get(id) || 0) + 1;
    if (c > 4) return false;
    used.set(id, c);
  }
  return true;
}

export function optimizeBowlingPlan(xi, P, pitchType = 'balanced', startOver = 0, alreadyUsed = {}, prevBowler = null) {
  const eligible = xi.filter(id => P[id] && ['BOWL', 'AR'].includes(P[id].role));
  if (eligible.length < 5) throw Error('Playing XI must contain at least 5 eligible bowlers');

  const cacheKey = startOver === 0 ? `${[...eligible].sort().join(',')}:${pitchType}` : null;
  if (cacheKey && planCache.has(cacheKey)) return structuredClone(planCache.get(cacheKey));

  const scoreMatrix = Object.fromEntries(eligible.map(id => {
    const prof = getBowlingProfile(id);
    const p = P[id];
    const specBonus = p.role === 'BOWL' ? 0.14 : 0.0;
    const pm = pitchMultiplier(prof, pitchType);
    const arr = Array.from({ length: 20 }, (_, ov) => {
      const base = prof?.overSuitability?.[ov] ?? (p.role === 'BOWL' ? 0.55 : 0.42);
      return (base + specBonus) * pm;
    });
    return [id, arr];
  }));

  const counts = Object.fromEntries(eligible.map(id => [id, alreadyUsed[id] || 0]));
  const plan = Array(20).fill(null);

  const canCompleteFrom = (nextOver, lastId) => {
    const rem = 20 - nextOver;
    let totalCap = 0;
    for (const id of eligible) {
      const left = 4 - counts[id];
      if (left < 0) return false;
      const maxSlots = id === lastId ? Math.floor(rem / 2) : Math.ceil(rem / 2);
      totalCap += Math.min(left, maxSlots);
    }
    return totalCap >= rem;
  };

  let last = prevBowler;
  for (let ov = startOver; ov < 20; ov++) {
    const cands = eligible
      .filter(id => id !== last && counts[id] < 4)
      .filter(id => {
        counts[id]++;
        const ok = canCompleteFrom(ov + 1, id);
        counts[id]--;
        return ok;
      })
      .sort((a, b) => scoreMatrix[b][ov] - scoreMatrix[a][ov] || P[b].rating - P[a].rating || a - b);

    if (!cands.length) throw Error('Unable to construct legal bowling plan');
    const pick = cands[0];
    plan[ov] = pick;
    counts[pick]++;
    last = pick;
  }

  const totalScore = pl => {
    let s = 0;
    const used = {};
    for (let ov = startOver; ov < 20; ov++) {
      const id = pl[ov];
      s += scoreMatrix[id][ov];
      used[id] = (used[id] || 0) + 1;
    }
    for (const id of eligible) {
      if (P[id].role === 'BOWL' && (used[id] || 0) + (alreadyUsed[id] || 0) === 4) s += 0.08;
    }
    return s;
  };

  let bestScore = totalScore(plan);
  for (let iter = 0; iter < 60; iter++) {
    let improved = false;
    for (let i = startOver; i < 20; i++) {
      for (let j = i + 2; j < 20; j++) {
        if (plan[i] === plan[j]) continue;
        const bi = plan[i], bj = plan[j];
        if ((i > startOver ? plan[i - 1] : prevBowler) === bj || (i < 19 && plan[i + 1] === bj)) continue;
        if ((j > startOver ? plan[j - 1] : prevBowler) === bi || (j < 19 && plan[j + 1] === bi)) continue;
        [plan[i], plan[j]] = [bj, bi];
        const sc = totalScore(plan);
        if (sc > bestScore + 1e-6) { bestScore = sc; improved = true; }
        else [plan[i], plan[j]] = [bi, bj];
      }
    }
    for (let i = startOver; i < 20; i++) {
      const cur = plan[i];
      for (const alt of eligible) {
        if (alt === cur) continue;
        const altTotal = (alreadyUsed[alt] || 0) + plan.slice(startOver).filter(x => x === alt).length;
        if (altTotal >= 4) continue;
        if ((i > startOver ? plan[i - 1] : prevBowler) === alt || (i < 19 && plan[i + 1] === alt)) continue;
        plan[i] = alt;
        const sc = totalScore(plan);
        if (sc > bestScore + 1e-6) { bestScore = sc; improved = true; break; }
        else plan[i] = cur;
      }
    }
    if (!improved) break;
  }

  const oversSummary = {};
  for (let ov = startOver; ov < 20; ov++) oversSummary[plan[ov]] = (oversSummary[plan[ov]] || 0) + 1;

  const result = {
    plan,
    score: Number(bestScore.toFixed(3)),
    oversPerBowler: oversSummary,
    details: plan.map((id, ov) => {
      if (id == null) return null;
      const prof = getBowlingProfile(id);
      const pm = prof?.phaseMetrics?.[phaseOfOver(ov)];
      return {
        over: ov + 1,
        phase: ['PP', 'MID', 'DEATH'][phaseOfOver(ov)],
        bowlerId: id,
        suitability: prof?.overSuitability?.[ov] ?? 0.5,
        phaseEconomy: pm?.economy ?? null,
        phaseSR: pm?.sr ?? null
      };
    })
  };

  if (cacheKey) planCache.set(cacheKey, structuredClone(result));
  return result;
}

export function adaptiveRevisePlan({ xi, P, currentOver, usedOvers, lastBowler, currentPlan, pitchType, matchState }) {
  if (currentOver >= 19) return { plan: currentPlan, changed: false, reason: null };
  const plannedNext = currentPlan[currentOver];
  const bStat = matchState.bowlerStats?.[plannedNext];
  const economyToday = bStat?.balls >= 12 ? (6 * bStat.runs) / bStat.balls : 8;
  const highPressure = (matchState.rrr != null && matchState.rrr > 11.5) || (matchState.partnership >= 45 && currentOver >= 8);

  if (!highPressure && economyToday < 13.5) return { plan: currentPlan, changed: false, reason: null };

  const revised = optimizeBowlingPlan(xi, P, pitchType, currentOver, usedOvers, lastBowler);
  const next = revised.plan[currentOver];
  if (next && next !== plannedNext) {
    const merged = [...currentPlan.slice(0, currentOver), ...revised.plan.slice(currentOver)];
    const eligible = xi.filter(id => P[id] && ['BOWL', 'AR'].includes(P[id].role));
    if (!isLegalPlan(merged, eligible)) return { plan: currentPlan, changed: false, reason: null };
    return {
      plan: merged,
      changed: true,
      reason: economyToday >= 13.5
        ? `Rotated ${P[plannedNext].name} (econ ${economyToday.toFixed(1)}) for ${P[next].name}`
        : `Tactical match-pressure adjustment -> ${P[next].name}`
    };
  }
  return { plan: currentPlan, changed: false, reason: null };
}
