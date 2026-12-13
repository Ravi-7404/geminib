import { newRoom, start, tick, rng } from '../engine.mjs';
import { innings } from '../simulation.mjs';
import { CONFIG } from '../config.mjs';

const MATCHES = Number(process.env.CALIBRATION_MATCHES || 1000);
const t0 = Date.now();

const r = newRoom('MCAL', 'match-calibration-auction');
start(r, 1);
let now = 1;
for (let step = 0; step < 50000 && r.phase === 'auction'; step++) { now += 0.7; tick(r, now); }

function evalMode(label, simConfig) {
  const firstScores = [];
  let chasesWon = 0, ties = 0, totalWkts = 0, totalFours = 0, totalSixes = 0, totalExtras = 0, totalHist = 0, totalSyn = 0;
  for (let i = 0; i < MATCHES; i++) {
    const a = r.teams.CSK.xi, b = r.teams.MI.xi;
    const x = innings(rng(`${label}:m${i}:1`), a, b, { target: null, log: false, simConfig });
    const y = innings(rng(`${label}:m${i}:2`), b, a, { target: x.runs + 1, log: false, simConfig });
    firstScores.push(x.runs);
    if (y.runs > x.runs) chasesWon++;
    else if (y.runs === x.runs) ties++;
    for (const inn of [x, y]) {
      totalWkts += inn.wickets;
      totalExtras += inn.extras;
      totalHist += inn.historicalCount;
      totalSyn += inn.syntheticCount;
      for (const bt of Object.values(inn.bat)) { totalFours += bt.fours; totalSixes += bt.sixes; }
    }
  }
  firstScores.sort((a, b) => a - b);
  return {
    mode: label,
    matches: MATCHES,
    avgFirstInnings: Number((firstScores.reduce((a, b) => a + b, 0) / MATCHES).toFixed(1)),
    medianFirstInnings: firstScores[Math.floor(MATCHES / 2)],
    p10: firstScores[Math.floor(MATCHES * 0.1)],
    p90: firstScores[Math.floor(MATCHES * 0.9)],
    avgWicketsPerInnings: Number((totalWkts / (MATCHES * 2)).toFixed(2)),
    avgBoundariesPerInnings: Number(((totalFours + totalSixes) / (MATCHES * 2)).toFixed(2)),
    avgSixesPerInnings: Number((totalSixes / (MATCHES * 2)).toFixed(2)),
    avgExtrasPerInnings: Number((totalExtras / (MATCHES * 2)).toFixed(2)),
    chaseSuccessPct: Number(((chasesWon / MATCHES) * 100).toFixed(1)),
    tiedPct: Number(((ties / MATCHES) * 100).toFixed(2)),
    historicalDeliveryPct: Number(((totalHist / Math.max(1, totalHist + totalSyn)) * 100).toFixed(1))
  };
}

console.log(JSON.stringify({
  elapsedMs: Date.now() - t0,
  results: [
    evalMode('strict_default_K1_6', { ...CONFIG.simulation }),
    evalMode('balanced_K1_5', { ...CONFIG.simulation, balancedModeEnabled: true }),
    evalMode('smoothed_contextual', { ...CONFIG.simulation, historicalSmoothingEnabled: true, matchSituationEnabled: true, batterSettlingEnabled: true, pitchConditionsEnabled: true })
  ]
}, null, 2));
