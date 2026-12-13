import { readFileSync, existsSync } from 'node:fs';

const CONFIG_PATH = process.env.GAMEPLAY_CONFIG_PATH || new URL('./gameplay-config.json', import.meta.url);

export function loadConfig(path = CONFIG_PATH) {
  if (!existsSync(path)) throw Error('gameplay-config.json missing');
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  const a = cfg.auction, s = cfg.simulation, r = cfg.rotation;
  if (!Number.isInteger(a?.startingPurseLakhs) || a.startingPurseLakhs <= 0) throw Error('Invalid startingPurseLakhs');
  if (!Number.isInteger(a?.strategyBatchSize) || a.strategyBatchSize < 1) throw Error('Invalid strategyBatchSize');
  if (!Number.isInteger(a?.prefetchAfterCompletedLots) || a.prefetchAfterCompletedLots < 1) throw Error('Invalid prefetchAfterCompletedLots');
  if (a.minimumSquadSize > a.maximumSquadSize) throw Error('Invalid squad size bounds');
  if (!Number.isInteger(r?.leagueMatches) || r.leagueMatches !== 14) throw Error('Invalid leagueMatches');
  if (!Number.isInteger(s?.minimumPhaseHistoricalBalls) || s.minimumPhaseHistoricalBalls < 1) throw Error('Invalid minimumPhaseHistoricalBalls');
  return cfg;
}

export const CONFIG = loadConfig();

export function mergeRoomConfig(overrides = {}) {
  const base = structuredClone(CONFIG);
  const sim = overrides?.simulation || {};
  for (const key of [
    'balancedModeEnabled',
    'historicalSmoothingEnabled',
    'matchSituationEnabled',
    'batterSettlingEnabled',
    'pitchConditionsEnabled',
    'adaptiveBowlingEnabled'
  ]) {
    if (typeof sim[key] === 'boolean') base.simulation[key] = sim[key];
  }
  return base;
}
