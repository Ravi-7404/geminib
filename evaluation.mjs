import { P, keys, counts, bestXI } from './engine.mjs';
import { CONFIG } from './config.mjs';
import { getBowlingProfile } from './bowling-profile.mjs';

export function evaluateAuction(r) {
  const franchises = {};
  for (const k of keys) {
    const t = r.teams[k];
    const xi = t.xi?.length === 11 ? t.xi : bestXI(t.squad);
    const [ind, ov, wk, bowl, indBowl] = counts(t.squad);
    const xiAvg = xi.reduce((s, id) => s + P[id].rating, 0) / 11;
    const batIds = xi.filter(id => ['BAT', 'WK', 'AR'].includes(P[id].role));
    const batAvg = batIds.reduce((s, id) => s + P[id].rating, 0) / Math.max(1, batIds.length);
    const bowlIds = xi.filter(id => ['BOWL', 'AR'].includes(P[id].role));
    const bowlAvg = bowlIds.reduce((s, id) => s + P[id].rating, 0) / Math.max(1, bowlIds.length);
    const arIds = t.squad.filter(id => P[id].role === 'AR');
    const arScore = arIds.length ? Math.min(100, (arIds.reduce((s, id) => s + P[id].rating, 0) / arIds.length) * Math.min(1, arIds.length / 3)) : 45;
    const backups = t.squad.filter(id => !xi.includes(id));
    const depthScore = backups.length ? backups.reduce((s, id) => s + P[id].rating, 0) / backups.length : 60;
    const wkIds = t.squad.filter(id => P[id].role === 'WK');
    const wkScore = wkIds.length ? Math.max(...wkIds.map(id => P[id].rating)) : 50;
    const paceCount = bowlIds.filter(id => getBowlingProfile(id)?.style === 'pace').length;
    const spinCount = bowlIds.filter(id => getBowlingProfile(id)?.style === 'spin').length;
    const balanceScore = Math.min(100, 60 + (paceCount >= 2 ? 15 : 0) + (spinCount >= 1 ? 15 : 0) + (indBowl >= 2 ? 10 : 0));

    const total =
      0.25 * xiAvg +
      0.20 * batAvg +
      0.20 * bowlAvg +
      0.10 * arScore +
      0.10 * depthScore +
      0.10 * balanceScore +
      0.05 * wkScore;

    let totalFair = 0, totalPaid = 0;
    for (const id of t.squad) {
      totalFair += r.sold[id]?.fairValue || P[id].base;
      totalPaid += r.sold[id]?.price || P[id].base;
    }

    franchises[k] = {
      team: k,
      strengthScore: Number(total.toFixed(1)),
      xiScore: Number(xiAvg.toFixed(1)),
      battingQuality: Number(batAvg.toFixed(1)),
      bowlingQuality: Number(bowlAvg.toFixed(1)),
      allRounderQuality: Number(arScore.toFixed(1)),
      depthQuality: Number(depthScore.toFixed(1)),
      roleBalance: Number(balanceScore.toFixed(1)),
      wkQuality: Number(wkScore.toFixed(1)),
      valueRatio: Number((totalFair / Math.max(1, totalPaid)).toFixed(2)),
      remainingPurse: t.purse,
      counts: { total: t.squad.length, ind, ov, wk, bowl, indBowl, paceInXI: paceCount, spinInXI: spinCount }
    };
  }

  const purchases = Object.entries(r.sold).map(([id, rec]) => {
    const p = P[id];
    const fair = rec.fairValue || p.base;
    return {
      id: +id, name: p.name, role: p.role, rating: p.rating, overseas: p.overseas, capped: p.capped,
      team: rec.team, price: rec.price, fairValue: fair,
      bargainDelta: fair - rec.price,
      valueScore: Number((fair / Math.max(1, rec.price)).toFixed(2))
    };
  });

  const bestBy = (fn, cmp = (a, b) => b.bargainDelta - a.bargainDelta) => [...purchases.filter(fn)].sort(cmp)[0] || null;
  const fList = Object.values(franchises);

  return {
    franchises,
    rankings: [...fList].sort((a, b) => b.strengthScore - a.strengthScore),
    awards: {
      bestBargain: bestBy(x => x.rating >= 82),
      mostExpensive: bestBy(() => true, (a, b) => b.price - a.price),
      mostOverpriced: bestBy(() => true, (a, b) => a.bargainDelta - b.bargainDelta),
      bestMarquee: bestBy(x => x.rating >= 94),
      bestUncapped: bestBy(x => !x.capped),
      bestIndian: bestBy(x => !x.overseas),
      bestOverseas: bestBy(x => x.overseas),
      bestBatsman: bestBy(x => x.role === 'BAT'),
      bestBowler: bestBy(x => x.role === 'BOWL'),
      bestAllRounder: bestBy(x => x.role === 'AR'),
      bestWicketkeeper: bestBy(x => x.role === 'WK'),
      strongestXI: [...fList].sort((a, b) => b.xiScore - a.xiScore)[0]?.team || null,
      strongestBowling: [...fList].sort((a, b) => b.bowlingQuality - a.bowlingQuality)[0]?.team || null,
      bestBatting: [...fList].sort((a, b) => b.battingQuality - a.battingQuality)[0]?.team || null,
      bestOverallSquad: [...fList].sort((a, b) => b.strengthScore - a.strengthScore)[0]?.team || null,
      bestRecruitmentValue: [...fList].sort((a, b) => b.valueRatio - a.valueRatio)[0]?.team || null
    }
  };
}

export function tournamentAwards(r, standingsList, leaderData) {
  const minBatBalls = CONFIG.awards.minBattingBallsForSR;
  const minBowlBalls = CONFIG.awards.minBowlingOversForEconomy * 6;
  const bat = leaderData.batting || [];
  const bowl = leaderData.bowling || [];
  const batMap = Object.fromEntries(bat.map(x => [x.id, x]));
  const bowlMap = Object.fromEntries(bowl.map(x => [x.id, x]));

  const allIds = [...new Set([...bat.map(x => x.id), ...bowl.map(x => x.id)])];
  const mvpRows = allIds.map(id => {
    const bt = batMap[id] || { runs: 0, balls: 0, fours: 0, sixes: 0, sr: 0 };
    const bw = bowlMap[id] || { wickets: 0, balls: 0, runs: 0, economy: 10 };
    const batPts = bt.runs + bt.fours * 1.5 + bt.sixes * 3 + (bt.balls >= 30 ? Math.max(0, (bt.sr - 130) * 0.5) : 0);
    const bowlPts = bw.wickets * 28 + (bw.balls >= 36 ? Math.max(0, (9 - bw.economy) * 12) : 0);
    return { id, name: P[id]?.name, role: P[id]?.role, mvpPoints: Number((batPts + bowlPts).toFixed(1)), runs: bt.runs, wickets: bw.wickets };
  }).sort((a, b) => b.mvpPoints - a.mvpPoints);

  const finalMatch = r.matches[73];
  return {
    champion: r.champion,
    runnerUp: finalMatch?.teams.find(k => k !== r.champion) || null,
    orangeCap: bat[0] || null,
    purpleCap: bowl[0] || null,
    mvp: mvpRows[0] || null,
    bestBatsman: bat.find(x => P[x.id]?.role === 'BAT') || bat[0] || null,
    bestBowler: bowl.find(x => P[x.id]?.role === 'BOWL') || bowl[0] || null,
    bestAllRounder: mvpRows.find(x => P[x.id]?.role === 'AR') || null,
    bestWicketkeeper: bat.find(x => P[x.id]?.role === 'WK') || null,
    highestStrikeRate: [...bat].filter(x => x.balls >= minBatBalls).sort((a, b) => b.sr - a.sr)[0] || null,
    bestEconomy: [...bowl].filter(x => x.balls >= minBowlBalls).sort((a, b) => a.economy - b.economy)[0] || null,
    mostSixes: [...bat].sort((a, b) => b.sixes - a.sixes)[0] || null,
    emergingPlayer: mvpRows.find(x => !P[x.id]?.capped) || null,
    bestXI: mvpRows.slice(0, 11)
  };
}
