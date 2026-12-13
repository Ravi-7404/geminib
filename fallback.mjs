const BAT_TABLE = [
  { w: 194, r: 0, out: '' },
  { w: 240, r: 1, out: '' },
  { w: 78,  r: 2, out: '' },
  { w: 6,   r: 3, out: '' },
  { w: 33,  r: 4, out: '' },
  { w: 9,   r: 6, out: '' },
  { w: 40,  r: 0, out: 'caught' }
]; // Sum = 600; E[r] = 600/600 = 1.00 (SR 100); P(out) = 40/600 = 1/15

const BOWL_TABLE = [
  { w: 18, r: 0, out: '' },
  { w: 32, r: 1, out: '' },
  { w: 20, r: 2, out: '' },
  { w: 2,  r: 3, out: '' },
  { w: 17, r: 4, out: '' },
  { w: 9,  r: 6, out: '' },
  { w: 2,  r: 0, out: 'bowled' }
]; // Sum = 100; E[r] = 200/100 = 2.00 (Econ 12); P(wicket) = 2/100 = 1/50

function drawFromTable(random, table, totalWeight, sourceType) {
  let x = random() * totalWeight;
  for (const row of table) {
    x -= row.w;
    if (x <= 0) {
      return {
        r: row.r,
        e: 0,
        wd: 0,
        nb: 0,
        bye: 0,
        byesOnly: 0,
        legbyesOnly: 0,
        penalty: 0,
        boundary: row.r === 4 || row.r === 6,
        out: row.out,
        non: false,
        legal: true,
        bowlerWicket: Boolean(row.out),
        sourceType,
        sourceMatchId: null,
        sourceDate: null,
        sourceDelivery: null
      };
    }
  }
  return drawFromTable(() => 0, table, totalWeight, sourceType);
}

export const sampleBattingFallback = random => drawFromTable(random, BAT_TABLE, 600, 'FALLBACK_BATTING');
export const sampleBowlingFallback = random => drawFromTable(random, BOWL_TABLE, 100, 'FALLBACK_BOWLING');

export function historicalSmoothingProb(legalBalls) {
  if (legalBalls < 12) return 0;
  if (legalBalls < 30) return 0.50;
  if (legalBalls < 60) return 0.75;
  if (legalBalls < 120) return 0.90;
  return 1.0;
}
