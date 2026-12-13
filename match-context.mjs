export const PITCH_TYPES = ['balanced', 'flat', 'green', 'dry', 'slow', 'dew'];

export function choosePitch(random, enabled) {
  if (!enabled) return { type: 'balanced', synthetic: true, enabled: false };
  return { type: PITCH_TYPES[Math.floor(random() * PITCH_TYPES.length)], synthetic: true, enabled: true };
}

export function batterSettlingBucket(ballsFaced) {
  if (ballsFaced <= 5) return 0;
  if (ballsFaced <= 15) return 1;
  if (ballsFaced <= 30) return 2;
  return 3;
}

export function chaseApproach(rrr) {
  if (rrr == null) return 'normal';
  if (rrr < 6) return 'conservative';
  if (rrr < 9) return 'normal';
  if (rrr < 12) return 'attacking';
  if (rrr < 15) return 'highly_aggressive';
  return 'maximum_aggression';
}

export function contextualSample(random, pool, ctx, config) {
  if (!pool.length) return null;
  let candidates = pool;
  let contextualApplied = false;

  if (config.batterSettlingEnabled && ctx.isBat) {
    const bucket = batterSettlingBucket(ctx.ballsFaced);
    const sub = pool.filter(d => d.settlingBucket === bucket);
    if (sub.length >= 12) {
      candidates = sub;
      contextualApplied = true;
    }
  }

  const useSituation = config.matchSituationEnabled && ctx.target !== null;
  const usePitch = config.pitchConditionsEnabled && ctx.pitchType && ctx.pitchType !== 'balanced';

  if (!useSituation && !usePitch) {
    return { delivery: candidates[Math.floor(random() * candidates.length)], contextualApplied };
  }

  contextualApplied = true;
  const approach = useSituation ? chaseApproach(ctx.rrr) : 'normal';
  const weights = candidates.map(d => {
    let w = 1.0;
    const isBnd = (d.r === 4 || d.r === 6) && d.boundary;
    const isDot = d.r === 0 && d.e === 0 && !d.out;
    const isOut = Boolean(d.out);

    if (useSituation) {
      if (approach === 'conservative') { if (isOut) w *= 0.85; if (d.r === 1 || d.r === 2) w *= 1.12; if (isBnd) w *= 0.90; }
      else if (approach === 'attacking') { if (isBnd) w *= 1.12; if (isOut) w *= 1.08; if (isDot) w *= 0.94; }
      else if (approach === 'highly_aggressive') { if (isBnd) w *= 1.22; if (isOut) w *= 1.18; if (isDot) w *= 0.88; }
      else if (approach === 'maximum_aggression') { if (isBnd) w *= 1.32; if (isOut) w *= 1.28; if (isDot) w *= 0.84; }
    }
    if (usePitch) {
      if (ctx.pitchType === 'flat') { if (isBnd) w *= 1.09; if (isDot) w *= 0.94; }
      else if (ctx.pitchType === 'slow') { if (isBnd) w *= 0.91; if (isDot) w *= 1.07; }
      else if (ctx.pitchType === 'green' && ctx.bowlerStyle === 'pace') { if (isOut) w *= 1.08; if (isDot) w *= 1.05; }
      else if (ctx.pitchType === 'dry' && ctx.bowlerStyle === 'spin') { if (isOut) w *= 1.09; if (isDot) w *= 1.06; }
      else if (ctx.pitchType === 'dew' && ctx.inningsNo === 2) { if (isBnd) w *= 1.07; if (isDot) w *= 0.95; }
    }
    return w;
  });

  const total = weights.reduce((a, b) => a + b, 0);
  let x = random() * total;
  for (let i = 0; i < candidates.length; i++) {
    x -= weights[i];
    if (x <= 0) return { delivery: candidates[i], contextualApplied };
  }
  return { delivery: candidates.at(-1), contextualApplied };
}
