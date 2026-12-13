import { call } from './gemini.mjs';
import { standings, leaders } from './simulation.mjs';
import { tournamentAwards } from './evaluation.mjs';

export async function analyzeTournament(r) {
  if (r.phase !== 'finished' || r.matches.length !== 74) throw Error('Tournament incomplete');
  const st = standings(r);
  const ld = leaders(r);
  const aw = tournamentAwards(r, st, ld);
  const data = {
    champion: r.champion,
    runnerUp: aw.runnerUp,
    awards: { orangeCap: aw.orangeCap, purpleCap: aw.purpleCap, mvp: aw.mvp },
    standings: st,
    results: r.matches.map(m => ({ stage: m.stage, teams: m.teams, winner: m.winner, margin: m.winningMargin, scores: m.innings.map(i => `${i.runs}/${i.wickets}`) }))
  };
  const result = await call(
    'EVALUATION',
    'Summarize this completed simulated IPL Arena V11 tournament using ONLY the supplied facts. The champion is fixed; never alter outcomes or invent stats. Return JSON {"summary":string,"highlights":[string],"tactics":[string]}. Data: ' + JSON.stringify(data)
  );
  const clean = x => (typeof x === 'string' ? x.slice(0, 4000) : '');
  return {
    summary: clean(result?.summary),
    highlights: Array.isArray(result?.highlights) ? result.highlights.slice(0, 10).map(clean) : [],
    tactics: Array.isArray(result?.tactics) ? result.tactics.slice(0, 10).map(clean) : []
  };
}
