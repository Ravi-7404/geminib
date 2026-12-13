import { CONFIG } from './config.mjs';
import { getAuctionProfile } from './auction-history.mjs';

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const median = arr => {
  if (!arr.length) return 1;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const PERSONALITIES = {
  CSK: { label: 'Experience, spin & all-rounders', roleBias: { AR: 1.07, BOWL: 1.04, BAT: 0.99, WK: 1.02 }, indianBias: 1.03, marqueeAppetite: 0.96, bargainSensitivity: 1.12, aggression: 0.95 },
  MI:  { label: 'Strong Indian core & fast bowling', roleBias: { BOWL: 1.06, BAT: 1.03, AR: 1.03, WK: 1.02 }, indianBias: 1.07, marqueeAppetite: 1.06, bargainSensitivity: 1.05, aggression: 1.05 },
  RCB: { label: 'Explosive batting, finishers & wicket-takers', roleBias: { BAT: 1.06, WK: 1.04, BOWL: 1.03, AR: 1.00 }, indianBias: 1.00, marqueeAppetite: 1.09, bargainSensitivity: 0.98, aggression: 1.12 },
  KKR: { label: 'Power hitters, aggressive ARs & mystery spin', roleBias: { AR: 1.08, BOWL: 1.04, BAT: 1.01, WK: 1.00 }, indianBias: 1.01, marqueeAppetite: 1.04, bargainSensitivity: 1.04, aggression: 1.08 },
  GT:  { label: 'Consistency, balanced XI & quality bowling', roleBias: { BOWL: 1.07, BAT: 1.02, AR: 1.02, WK: 1.01 }, indianBias: 1.04, marqueeAppetite: 0.98, bargainSensitivity: 1.10, aggression: 0.96 },
  SRH: { label: 'Explosive openers & high-impact players', roleBias: { BAT: 1.07, BOWL: 1.03, WK: 1.03, AR: 0.99 }, indianBias: 0.98, marqueeAppetite: 1.08, bargainSensitivity: 1.00, aggression: 1.10 },
  RR:  { label: 'Young talent, balanced squads & upside', roleBias: { BAT: 1.03, BOWL: 1.04, WK: 1.05, AR: 1.01 }, indianBias: 1.05, marqueeAppetite: 0.97, bargainSensitivity: 1.14, aggression: 0.98 },
  DC:  { label: 'Indian core & flexible batting combinations', roleBias: { BAT: 1.04, WK: 1.05, AR: 1.02, BOWL: 1.01 }, indianBias: 1.06, marqueeAppetite: 1.02, bargainSensitivity: 1.06, aggression: 1.02 },
  PBKS:{ label: 'Aggressive marquee recruitment & impact', roleBias: { AR: 1.05, BAT: 1.05, BOWL: 1.02, WK: 1.02 }, indianBias: 1.00, marqueeAppetite: 1.14, bargainSensitivity: 0.96, aggression: 1.15 },
  LSG: { label: 'Versatile all-rounders & flexible bowling', roleBias: { AR: 1.08, BOWL: 1.05, WK: 1.03, BAT: 0.98 }, indianBias: 1.02, marqueeAppetite: 1.01, bargainSensitivity: 1.07, aggression: 1.01 }
};

export function ratingReferenceLakhs(rating, basePrice = 20) {
  let est;
  if (rating >= 97) est = 1800 + ((rating - 97) / 3) * 700;
  else if (rating >= 94) est = 1200 + ((rating - 94) / 3) * 600;
  else if (rating >= 91) est = 800 + ((rating - 91) / 3) * 400;
  else if (rating >= 88) est = 500 + ((rating - 88) / 3) * 300;
  else if (rating >= 85) est = 300 + ((rating - 85) / 3) * 200;
  else if (rating >= 82) est = 150 + ((rating - 82) / 3) * 150;
  else if (rating >= 79) est = 75 + ((rating - 79) / 3) * 75;
  else if (rating >= 76) est = 40 + ((rating - 76) / 3) * 35;
  else est = 20 + ((Math.max(70, rating) - 70) / 6) * 20;
  return Math.max(basePrice, Math.round(est));
}

export function estimatePartialXIScore(squadIds, P) {
  if (!squadIds.length) return 0;
  const players = squadIds.map(id => P[id]).filter(Boolean).sort((a, b) => b.rating - a.rating);
  const chosen = [];
  let ov = 0, wk = 0, bowl = 0;

  const tryAdd = p => {
    if (chosen.length >= 11 || chosen.includes(p)) return false;
    if (p.overseas && ov >= 4) return false;
    chosen.push(p);
    if (p.overseas) ov++;
    if (p.role === 'WK') wk++;
    if (p.role === 'BOWL' || p.role === 'AR') bowl++;
    return true;
  };

  const bestWK = players.find(p => p.role === 'WK');
  if (bestWK) tryAdd(bestWK);
  for (const p of players.filter(x => x.role === 'BOWL' || x.role === 'AR')) {
    if (bowl >= 5) break;
    tryAdd(p);
  }
  for (const p of players) tryAdd(p);

  const ratingSum = chosen.reduce((s, p) => s + p.rating + (p.role === 'AR' ? 1.5 : 0), 0);
  const missingSlots = 11 - chosen.length;
  const rolePenalty = (wk === 0 ? 12 : 0) + Math.max(0, 5 - bowl) * 6;
  return ratingSum + missingSlots * 72 - rolePenalty;
}

export function marginalXIImprovement(squadIds, candidateId, P) {
  const before = estimatePartialXIScore(squadIds, P);
  const after = estimatePartialXIScore([...squadIds, candidateId], P);
  return Number((after - before).toFixed(2));
}

export function recentPerformanceFactor(p) {
  const s = p.stats?.['2026'] || p.stats?.['2025'];
  if (!s) return 1.0;
  if (p.role === 'BOWL') {
    const w = Number.isFinite(s.wickets) ? s.wickets : 12;
    const ec = Number.isFinite(s.economy) ? s.economy : 8.5;
    return clip(1 + (w - 12) * 0.012 - (ec - 8.5) * 0.04, 0.85, 1.18);
  }
  const runs = Number.isFinite(s.runs) ? s.runs : 280;
  const sr = Number.isFinite(s.strike_rate) ? s.strike_rate : 138;
  return clip(1 + (runs - 280) / 2800 + (sr - 138) / 550, 0.85, 1.18);
}

export function marketInflation(room) {
  const ratios = [];
  for (const rec of Object.values(room?.sold || {})) {
    if (rec.fairValue > 0 && rec.price > 0) ratios.push(rec.price / rec.fairValue);
  }
  if (ratios.length < 6) return 1.0;
  return clip(median(ratios), 0.85, 1.20);
}

export function fairMarketValue(player, remainingPool = [], room = null) {
  const ratingEst = ratingReferenceLakhs(player.rating, player.base);
  const hist = getAuctionProfile(player.id);
  const w = CONFIG.valuation;

  let histEst = hist?.weightedValuation ?? null;
  let conf = hist?.confidenceScore ?? 0;
  let estimated = false;

  if (histEst === null || conf < 0.2) {
    estimated = true;
    histEst = hist?.comparableValuation ? Math.round(0.55 * hist.comparableValuation + 0.45 * ratingEst) : ratingEst;
    conf = hist?.comparableValuation ? 0.35 : 0;
  }

  const histRatio = clip(histEst / Math.max(1, ratingEst), 0.45, 1.85);
  const guardedHist = Math.round(ratingEst * histRatio);

  const effectiveHistW = w.historicalWeight * conf;
  const freed = w.historicalWeight - effectiveHistW;
  const effectiveRatingW = w.ratingWeight + freed * 0.65;
  const totalBaseW = effectiveRatingW + effectiveHistW;

  const baseAnchor = (effectiveRatingW * ratingEst + effectiveHistW * guardedHist) / Math.max(0.001, totalBaseW);

  const sameRoleLeft = remainingPool.filter(q => q.role === player.role && q.overseas === player.overseas && q.rating >= player.rating - 3).length;
  const rareSpecialistBonus = (!player.overseas && (player.role === 'WK' || player.role === 'BOWL' || player.role === 'AR') && player.rating >= 86) ? 0.05 : 0;
  const scarcityMult = clip(1 + (sameRoleLeft < 4 ? 0.10 : sameRoleLeft < 8 ? 0.04 : -0.03) + rareSpecialistBonus, 0.92, 1.18);
  const unsoldAdj = (hist?.unsoldCount >= 2 && hist?.soldCount === 0 && player.rating < 86) ? 0.88 : 1.0;
  const perfMult = recentPerformanceFactor(player);
  const infl = room ? marketInflation(room) : 1.0;

  const value = Math.max(
    player.base,
    Math.round(baseAnchor * (1 + (perfMult - 1) * 0.55) * (1 + (scarcityMult - 1) * 0.65) * unsoldAdj * infl)
  );

  return {
    fairValue: value,
    ratingRef: ratingEst,
    historicalRef: hist?.weightedValuation ?? null,
    confidence: conf,
    estimated,
    scarcityMult,
    inflation: infl
  };
}

export function franchiseValuation(room, teamKey, player, P, PLAYERS, countsFn, rngFn) {
  const t = room.teams[teamKey];
  const squad = t.squad;
  const [ind, ov, wk, bowl, indBowl] = countsFn(squad);
  const remainingPool = PLAYERS.filter(q => !room.sold[q.id]);
  const fmv = fairMarketValue(player, remainingPool, room);
  const pers = PERSONALITIES[teamKey] || PERSONALITIES.GT;

  const marginalGain = marginalXIImprovement(squad, player.id, P);
  const roleCount = squad.filter(id => P[id].role === player.role).length;
  const targets = { BAT: 5, WK: 2, BOWL: 6, AR: 5 };

  let needMult = 1.0;
  if (player.role === 'WK' && wk === 0) needMult = 1.28;
  else if ((player.role === 'BOWL' || player.role === 'AR') && bowl < 5 && (!player.overseas && indBowl < 2)) needMult = 1.24;
  else if (marginalGain >= 8 && roleCount < targets[player.role]) needMult = 1.18;
  else if (marginalGain >= 3 && roleCount < targets[player.role]) needMult = 1.05;
  else if (roleCount < targets[player.role]) needMult = 0.88;
  else if (marginalGain >= 4) needMult = 0.72;
  else needMult = 0.42;

  const strongOv = squad.filter(id => P[id].overseas && P[id].rating >= player.rating).length;
  const natMult = player.overseas
    ? (ov >= 8 ? 0 : ov >= 6 ? 0.68 : strongOv >= 4 ? 0.74 : 1.05)
    : (ind >= 18 ? 0 : ind < 12 ? 1.06 * pers.indianBias : 0.96);

  const roleBias = pers.roleBias[player.role] || 1.0;
  const marqueeBias = player.rating >= 94 ? pers.marqueeAppetite : 1.0;
  const persMult = clip(1 + ((roleBias * marqueeBias) - 1) * 0.6, 0.90, 1.12);

  const marqueeSpent = squad.filter(id => P[id].rating >= 94).reduce((s, id) => s + (room.sold[id]?.price || 0), 0);
  const bucketAdj = player.rating >= 94 && marqueeSpent > CONFIG.auction.expenditureTargets.marquee
    ? clip(1 - (marqueeSpent - 4000) / 6000, 0.55, 1.0)
    : 1.0;

  const jitter = 0.92 + 0.16 * rngFn(`${room.seed}:val:${teamKey}:${player.id}`)();
  let est = Math.round(fmv.fairValue * needMult * natMult * persMult * bucketAdj * jitter);

  const slotsLeftToMin = Math.max(0, CONFIG.auction.minimumSquadSize - squad.length - 1);
  const paceReserve = slotsLeftToMin * (room.round ? 75 : player.rating >= 92 ? 220 : 140);
  const paceCap = Math.max(player.base, t.purse - paceReserve);

  if (squad.length >= CONFIG.auction.preferredSquadSizeMax && marginalGain < 4) {
    est = Math.min(est, Math.round(player.base * 1.1));
  }

  const strategicMax = Math.min(est, paceCap, CONFIG.auction.individualPurchaseLimitLakhs, t.purse);

  return {
    fairValue: fmv.fairValue,
    historicalRef: fmv.historicalRef,
    confidence: fmv.confidence,
    marginalGain,
    needMult,
    idealBid: Math.max(0, Math.round(strategicMax * 0.80)),
    maxBid: Math.max(0, Math.floor(strategicMax)),
    priority: marginalGain >= 10 || needMult >= 1.24 ? 5 : marginalGain >= 5 ? 4 : needMult >= 1.0 ? 3 : needMult >= 0.7 ? 2 : needMult >= 0.45 ? 1 : 0,
    interest: Math.round(clip(needMult * 65 + marginalGain * 2.5, 0, 100)),
    aggressiveness: pers.aggression > 1.07 && marginalGain >= 8 ? 2 : pers.aggression > 1.0 && marginalGain >= 4 ? 1 : 0
  };
}

export function bargainBoostCap(room, teamKey, player, currentBid, baseCap, valInfo) {
  const pers = PERSONALITIES[teamKey] || PERSONALITIES.GT;
  if (valInfo.needMult < 0.65 || valInfo.fairValue <= 0) return baseCap;
  const discountRatio = currentBid / valInfo.fairValue;
  if (discountRatio <= 0.55 && player.rating >= 84 && room.teams[teamKey].squad.length < 22) {
    const bargainTarget = Math.round(valInfo.fairValue * 0.78 * pers.bargainSensitivity);
    return Math.max(baseCap, Math.min(bargainTarget, CONFIG.auction.individualPurchaseLimitLakhs));
  }
  return baseCap;
}
