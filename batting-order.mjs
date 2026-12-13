export function optimizeBattingOrder(xi, P) {
  const posScore = id => {
    const p = P[id];
    const pos = String(p.position || '').toLowerCase();
    if (p.role === 'BOWL') return 90 - p.rating * 0.1;
    if (pos.includes('open')) return 10 - p.rating * 0.05;
    if (pos.includes('top')) return 20 - p.rating * 0.05;
    if (pos.includes('middle') && p.role !== 'AR') return 40 - p.rating * 0.05;
    if (pos.includes('finish') || p.role === 'AR') return 60 - p.rating * 0.05;
    if (p.role === 'WK') return 35 - p.rating * 0.05;
    return 30 - p.rating * 0.05;
  };
  return [...xi].sort((a, b) => posScore(a) - posScore(b) || P[b].rating - P[a].rating || a - b);
}
