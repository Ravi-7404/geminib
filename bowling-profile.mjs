export const phaseOfOver = overIdx => (overIdx < 6 ? 0 : overIdx < 15 ? 1 : 2);
export const PHASE_NAMES = ['PP', 'MID', 'DEATH'];

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const bowlingProfiles = new Map();

export function buildBowlingProfiles(players, bowlingPoolsByPlayerId, bowlingTypeFn) {
  bowlingProfiles.clear();

  for (const p of players) {
    const recs = bowlingPoolsByPlayerId.get(p.id) || [];
    const overCounts = Array(20).fill(0);
    const matchSet = new Set();
    const phases = Array.from({ length: 3 }, () => ({
      legalBalls: 0, deliveries: 0, runs: 0, wickets: 0, dots: 0, boundaries: 0, extras: 0
    }));

    let totalLegal = 0;
    for (const d of recs) {
      const ov = clip(Number(d.overIdx) || 0, 0, 19);
      const ph = phaseOfOver(ov);
      const s = phases[ph];
      s.deliveries++;
      if (d.sourceMatchId) matchSet.add(d.sourceMatchId);
      if (d.legal) {
        totalLegal++;
        s.legalBalls++;
        overCounts[ov]++;
        if (d.r === 0 && d.e === 0) s.dots++;
      }
      const charged = d.r + d.e - (d.bye || 0);
      s.runs += charged;
      if (d.e > 0) s.extras += d.e;
      if ((d.r === 4 || d.r === 6) && d.boundary) s.boundaries++;
      if (d.bowlerWicket) s.wickets++;
    }

    const inningsCount = Math.max(1, matchSet.size);
    const avgOversPerInnings = totalLegal / 6 / inningsCount;
    const style = bowlingTypeFn(p.id);

    const phaseMetrics = phases.map(s => {
      const overs = s.legalBalls / 6;
      const share = totalLegal > 0 ? s.legalBalls / totalLegal : 0;
      const economy = overs >= 1 ? s.runs / overs : (style === 'spin' ? 7.9 : 8.8);
      const sr = s.wickets >= 1 ? s.legalBalls / s.wickets : 24;
      const dotPct = s.legalBalls >= 6 ? s.dots / s.legalBalls : 0.36;
      const bndPct = s.legalBalls >= 6 ? s.boundaries / s.legalBalls : 0.16;
      return { ...s, overs: Number(overs.toFixed(1)), share, economy: Number(economy.toFixed(2)), sr: Number(sr.toFixed(1)), dotPct, bndPct };
    });

    let specialization = 'Part-time bowler';
    if (totalLegal >= 36) {
      const [pp, mid, death] = phaseMetrics.map(m => m.share);
      if (pp >= 0.48 && death < 0.25) specialization = 'Powerplay specialist';
      else if (mid >= 0.58) specialization = 'Middle-over specialist';
      else if (death >= 0.42 && pp < 0.25) specialization = 'Death-over specialist';
      else if (pp >= 0.30 && death >= 0.30) specialization = 'Powerplay & death specialist';
      else if (pp >= 0.30 && mid >= 0.35) specialization = 'Powerplay & middle-over specialist';
      else if (mid >= 0.35 && death >= 0.28) specialization = 'Middle & death-over specialist';
      else specialization = 'All-phase bowler';
    } else if (p.role === 'BOWL') {
      specialization = style === 'spin' ? 'Middle-over specialist' : 'All-phase bowler';
    }

    const smoothing = Math.min(1, totalLegal / 90);
    const overSuitability = Array.from({ length: 20 }, (_, ov) => {
      const ph = phaseOfOver(ov);
      const pm = phaseMetrics[ph];
      const exactFreq = totalLegal >= 18
        ? clip((overCounts[ov] / 6) / inningsCount, 0, 1)
        : (style === 'spin' ? (ph === 1 ? 0.55 : 0.18) : (ph === 0 || ph === 2 ? 0.52 : 0.28));
      const phaseUse = totalLegal >= 18
        ? clip(pm.share * 1.6, 0, 1)
        : (style === 'spin' ? (ph === 1 ? 0.75 : 0.25) : (ph === 1 ? 0.45 : 0.70));
      const econScore = clip((12 - pm.economy) / 6.5, 0, 1);
      const srScore = clip((36 - pm.sr) / 24, 0, 1);
      const dotScore = clip(pm.dotPct / 0.55, 0, 1);
      const bndPrev = clip(1 - pm.bndPct / 0.30, 0, 1);
      const ratingScore = clip((p.rating - 70) / 30, 0, 1);

      const rawScore =
        0.35 * exactFreq +
        0.20 * phaseUse +
        0.15 * econScore +
        0.15 * srScore +
        0.05 * dotScore +
        0.05 * bndPrev +
        0.05 * ratingScore;

      const roleBase = p.role === 'BOWL' ? 0.56 : p.role === 'AR' ? 0.44 : 0.15;
      const styleBase = style === 'spin' ? (ph === 1 ? 0.10 : -0.06) : (ph === 0 || ph === 2 ? 0.08 : -0.03);
      return Number(clip(smoothing * rawScore + (1 - smoothing) * (roleBase + styleBase), 0.05, 1.0).toFixed(4));
    });

    bowlingProfiles.set(p.id, {
      playerId: p.id,
      style,
      totalLegalBalls: totalLegal,
      inningsCount,
      avgOversPerInnings: Number(avgOversPerInnings.toFixed(2)),
      specialization,
      phaseMetrics,
      overSuitability
    });
  }
  return bowlingProfiles;
}

export const getBowlingProfile = id => bowlingProfiles.get(id) || null;
