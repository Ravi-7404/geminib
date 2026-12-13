import { CONFIG } from './config.mjs';
import { optimizeBowlingPlan } from './bowling-plan.mjs';
import { optimizeBattingOrder } from './batting-order.mjs';

export function selectPlayoffXI(squad, P, countsFn, leagueStats = {}, pitchType = 'balanced') {
  const w = CONFIG.playoffs;
  const sorted = [...squad].sort((a, b) => P[b].rating - P[a].rating || a - b);

  const pool = sorted.slice(0, Math.min(sorted.length, 16));
  for (const id of sorted.slice(16)) {
    const hasWK = pool.some(x => P[x].role === 'WK');
    const bowlers = pool.filter(x => ['BOWL', 'AR'].includes(P[x].role)).length;
    if ((!hasWK && P[id].role === 'WK') || (bowlers < 5 && ['BOWL', 'AR'].includes(P[id].role))) pool.push(id);
  }

  let best = null;
  const n = pool.length;
  const pick = [];

  function evaluate(xi) {
    const avgRating = xi.reduce((s, id) => s + P[id].rating, 0) / 11;
    const ratingNorm = (avgRating - 70) / 30;

    const bowlPlan = optimizeBowlingPlan(xi, P, pitchType);
    const bowlNorm = Math.min(1, bowlPlan.score / 18);

    const batters = xi.filter(id => ['BAT', 'WK', 'AR'].includes(P[id].role)).length;
    const battingNorm = Math.min(1, batters / 8);

    let formSum = 0;
    for (const id of xi) {
      const st = leagueStats[id];
      const batBonus = st?.balls >= 30 ? Math.min(1, Math.max(0, (st.runs / Math.max(1, st.innings)) / 45)) : 0.5;
      const bowlBonus = st?.bowlBalls >= 30 ? Math.min(1, Math.max(0, (11 - (6 * st.bowlRuns / st.bowlBalls)) / 5)) : 0.5;
      formSum += P[id].role === 'BOWL' ? bowlBonus : P[id].role === 'AR' ? 0.5 * (batBonus + bowlBonus) : batBonus;
    }
    const formNorm = formSum / 11;

    const score = w.ratingWeight * ratingNorm + w.bowlingWeight * bowlNorm + w.battingBalanceWeight * battingNorm + w.leagueFormWeight * formNorm;
    if (!best || score > best.score) {
      best = {
        xi: optimizeBattingOrder(xi, P),
        bowlingPlan: bowlPlan,
        score: Number((score * 100).toFixed(2)),
        breakdown: {
          rating: Number((ratingNorm * 100).toFixed(1)),
          bowling: Number((bowlNorm * 100).toFixed(1)),
          battingBalance: Number((battingNorm * 100).toFixed(1)),
          leagueForm: Number((formNorm * 100).toFixed(1))
        }
      };
    }
  }

  let evaluated = 0;
  function dfs(idx, ov, wk, bowl) {
    if (evaluated >= 350) return;
    const need = 11 - pick.length;
    if (need === 0) {
      if (wk >= 1 && bowl >= 5) { evaluated++; evaluate([...pick]); }
      return;
    }
    if (idx + need > n) return;
    const id = pool[idx];
    const p = P[id];
    if (!p.overseas || ov < 4) {
      pick.push(id);
      dfs(idx + 1, ov + +p.overseas, wk + +(p.role === 'WK'), bowl + +['BOWL', 'AR'].includes(p.role));
      pick.pop();
    }
    dfs(idx + 1, ov, wk, bowl);
  }

  dfs(0, 0, 0, 0);
  if (!best) throw Error('No legal playoff XI available');
  return best;
}
