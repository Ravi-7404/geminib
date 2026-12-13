import { CONFIG } from './config.mjs';
import { optimizeBattingOrder } from './batting-order.mjs';

export function buildLeagueRotation(squad, P, countsFn, rngFn, seedKey) {
  const M = CONFIG.rotation.leagueMatches; // 14
  const ranked = [...squad].sort((a, b) => P[b].rating - P[a].rating || a - b);
  const rand = rngFn(seedKey);

  const targets = {};
  const core = ranked.slice(0, CONFIG.rotation.corePlayerCount);
  const secondary = ranked.slice(CONFIG.rotation.corePlayerCount, CONFIG.rotation.corePlayerCount + CONFIG.rotation.secondaryPlayerCount);
  const backups = ranked.slice(CONFIG.rotation.corePlayerCount + CONFIG.rotation.secondaryPlayerCount);

  for (const id of core) targets[id] = CONFIG.rotation.corePlayerTarget;
  for (const id of secondary) targets[id] = CONFIG.rotation.secondaryPlayerTarget;

  const remSlots = M * 11 - (core.length * CONFIG.rotation.corePlayerTarget + secondary.length * CONFIG.rotation.secondaryPlayerTarget);
  const baseBack = backups.length ? Math.floor(remSlots / backups.length) : 0;
  let extraBack = backups.length ? remSlots % backups.length : 0;
  const shuffledBackups = [...backups].sort(() => rand() - 0.5);
  for (const id of shuffledBackups) {
    targets[id] = baseBack + (extraBack-- > 0 ? 1 : 0);
  }

  const remaining = { ...targets };
  const matches = [];

  for (let m = 0; m < M; m++) {
    const matchesLeft = M - m;
    const chosen = [];
    let ov = 0, wk = 0, bowl = 0;

    const legalToAdd = id => {
      if (chosen.includes(id) || chosen.length >= 11) return false;
      const p = P[id];
      if (p.overseas && ov >= 4) return false;
      const slotsAfter = 10 - chosen.length;
      const wkNeedAfter = Math.max(0, 1 - (wk + +(p.role === 'WK')));
      const bowlNeedAfter = Math.max(0, 5 - (bowl + +['BOWL', 'AR'].includes(p.role)));
      if (slotsAfter < wkNeedAfter + bowlNeedAfter) return false;
      return true;
    };

    const add = id => {
      chosen.push(id);
      const p = P[id];
      if (p.overseas) ov++;
      if (p.role === 'WK') wk++;
      if (p.role === 'BOWL' || p.role === 'AR') bowl++;
      remaining[id] = Math.max(0, (remaining[id] || 0) - 1);
    };

    const urgency = id => {
      const rem = remaining[id] || 0;
      const ratio = rem / matchesLeft;
      const jitter = 0.03 * rand();
      return ratio * 100 + P[id].rating * 0.15 + jitter;
    };

    const wkCands = ranked.filter(id => P[id].role === 'WK' && legalToAdd(id)).sort((a, b) => urgency(b) - urgency(a));
    if (wkCands.length) add(wkCands[0]);

    const bowlCands = ranked.filter(id => ['BOWL', 'AR'].includes(P[id].role) && !chosen.includes(id)).sort((a, b) => urgency(b) - urgency(a));
    for (const id of bowlCands) {
      if (bowl >= 5) break;
      if (legalToAdd(id)) add(id);
    }

    const rest = ranked.filter(id => !chosen.includes(id)).sort((a, b) => urgency(b) - urgency(a));
    for (const id of rest) {
      if (chosen.length >= 11) break;
      if (legalToAdd(id)) add(id);
    }

    // Fallback safety fill if strict order blocked a slot
    if (chosen.length < 11) {
      for (const id of ranked) {
        if (chosen.length >= 11) break;
        if (!chosen.includes(id) && (!P[id].overseas || ov < 4)) add(id);
      }
    }

    const [, fOv, fWk, fBowl] = countsFn(chosen);
    if (chosen.length !== 11 || fOv > 4 || fWk < 1 || fBowl < 5) {
      throw Error(`Rotation solver could not build legal XI for match ${m + 1}`);
    }
    matches.push(optimizeBattingOrder(chosen, P));
  }

  const report = ranked.map((id, idx) => {
    const scheduled = matches.filter(xi => xi.includes(id)).length;
    const target = targets[id];
    const deviation = scheduled - target;
    let reason = null;
    if (deviation !== 0) {
      if (P[id].overseas && core.filter(x => P[x].overseas).length > 4) reason = 'Max 4 overseas XI limit';
      else if (P[id].role === 'WK' || P[id].role === 'BOWL' || P[id].role === 'AR') reason = 'Mandatory WK / 20-over bowling coverage';
      else reason = 'Constrained squad balance trade-off';
    }
    return {
      playerId: id,
      name: P[id].name,
      role: P[id].role,
      rating: P[id].rating,
      overseas: P[id].overseas,
      group: idx < 5 ? 'Core (Top 5)' : idx < 10 ? 'Secondary (Next 5)' : 'Rotation',
      targetAppearances: target,
      scheduledAppearances: scheduled,
      missed: M - scheduled,
      deviation,
      reason
    };
  });

  return { matches, report };
}
