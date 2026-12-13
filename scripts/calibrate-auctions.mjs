import { newRoom, start, tick, keys, P, valid } from '../engine.mjs';

const RUNS = Number(process.env.CALIBRATION_RUNS || 100);
const t0 = Date.now();

const byBand = {};
let totalSold = 0, soldAtBase = 0, totalUnsold = 0, totalPurseLeft = 0, totalSquadSize = 0, validSquads = 0;

for (let i = 0; i < RUNS; i++) {
  const r = newRoom(`CAL${i}`, `cal-auction-seed-${i}`);
  start(r, 1);
  let now = 1;
  for (let step = 0; step < 60000 && r.phase === 'auction'; step++) { now += 0.7; tick(r, now); }

  for (const [id, rec] of Object.entries(r.sold)) {
    const p = P[id];
    totalSold++;
    if (rec.price === p.base) soldAtBase++;
    const band = p.rating >= 94 ? '94-100' : p.rating >= 88 ? '88-93' : p.rating >= 82 ? '82-87' : '70-81';
    (byBand[band] ??= []).push(rec.price);
  }
  totalUnsold += r.unsold.length;
  for (const k of keys) {
    totalPurseLeft += r.teams[k].purse;
    totalSquadSize += r.teams[k].squad.length;
    if (valid(r.teams[k].squad)) validSquads++;
  }
}

const stats = arr => {
  const s = [...arr].sort((a, b) => a - b);
  return {
    count: s.length,
    avgLakhs: Math.round(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)),
    medianLakhs: s[Math.floor(s.length / 2)] || 0
  };
};

console.log(JSON.stringify({
  runs: RUNS,
  elapsedMs: Date.now() - t0,
  validSquadPct: Number(((validSquads / (RUNS * 10)) * 100).toFixed(2)),
  avgSquadSize: Number((totalSquadSize / (RUNS * 10)).toFixed(2)),
  avgRemainingPurseLakhs: Math.round(totalPurseLeft / (RUNS * 10)),
  soldAtBasePct: Number(((soldAtBase / Math.max(1, totalSold)) * 100).toFixed(2)),
  avgUnsoldPerAuction: Number((totalUnsold / RUNS).toFixed(1)),
  pricesByRatingBand: Object.fromEntries(Object.entries(byBand).map(([k, v]) => [k, stats(v)]))
}, null, 2));
