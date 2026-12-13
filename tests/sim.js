// Plays complete computer-vs-computer games to check rule invariants and measure AI quality.
// Usage: node tests/sim.js [games] [mode] [--seed=N] [--jobs=N] [--swap] [--json]
//   mode = "ai" (default: both teams use the fast rule-based AI),
//          "random" (team 1 plays random legal cards),
//          "search" (team 0 uses the look-ahead player the game uses; team 1 stays rule-based), or
//          "search-both" (all four seats use the look-ahead player, as the game's computer seats do)
//   --seed=N  first game's seed (default 1000); game g uses seed N + g
//   --jobs=N  games played in parallel worker threads (default: all cores for the search modes, 1 otherwise)
//   --swap    play every seed a second time with the teams' players swapped, so both sides get the
//             same deals; this cancels most of the luck of the cards when comparing two players
//   --json    print the totals as JSON instead of text
// The search modes are slow (several seconds a game per core).

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  newGame, applyBid, applyPlay, collectTrick, nextHand, legalPlays, teamOf,
} from '../js/engine.js';
import {
  chooseBid, chooseBidSearch, chooseBlindNil, choosePlay, choosePlaySearch, estimateTricks,
} from '../js/ai.js';

export function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function newSearchStats() {
  return {
    decisions: 0, // plays made by the look-ahead player
    searched: 0, // ...where it actually played out deals (not a forced or single-choice play)
    overrides: 0, // ...where it played something other than the rule-based card
    leads: 0, leadOverrides: 0, // the same two counts for plays that lead a trick
    samples: 0, // deals played out, summed over searched decisions
    ms: 0, msMax: 0, // time spent choosing, over all decisions
    gain: 0, // estimated points gained over the rule-based card, summed over overrides
  };
}

function recordSearch(s, info, ms, leading) {
  s.decisions++;
  s.ms += ms;
  if (ms > s.msMax) s.msMax = ms;
  const r = info.search;
  if (!r) return;
  s.searched++;
  s.samples += r.samples;
  if (leading) s.leads++;
  if (!r.overrodeRule) return;
  s.overrides++;
  if (leading) s.leadOverrides++;
  const avg = (card) => r.candidates.find((c) => c.card === card)?.avg ?? 0;
  s.gain += avg(r.chosen) - avg(r.base);
}

// searchTeam: a team number, "both", or null. Returns the final state and per-team statistics.
export function playGame(seed, {
  randomTeam = null, searchTeam = null, bidSearchTeam = null, maxHands = 200, params = [undefined, undefined], options = {},
  searchOptions = {}, bidSearchOptions = {},
} = {}) {
  const rng = mulberry32(seed);
  const state = newGame(options, rng);
  const searches = (team) => searchTeam === 'both' || searchTeam === team;
  const stats = { hands: 0, contracts: [0, 0], made: [0, 0], nils: [0, 0], nilsMade: [0, 0],
    blindNils: 0, blindMade: 0, bags: [0, 0], points: [0, 0], calib: [],
    search: [newSearchStats(), newSearchStats()] };
  while (state.phase !== 'gameOver' && stats.hands < maxHands) {
    const ests = state.hands.map(estimateTricks);
    while (state.phase === 'bidding') {
      const seat = state.turn;
      if (randomTeam === teamOf(seat)) applyBid(state, seat, Math.max(1, Math.round(ests[seat])));
      else if (params[teamOf(seat)]?.blindNil !== false && chooseBlindNil(state, seat)) applyBid(state, seat, 0, true);
      else if (bidSearchTeam === 'both' || bidSearchTeam === teamOf(seat)) {
        applyBid(state, seat, chooseBidSearch(state, seat, bidSearchOptions, params[teamOf(seat)]));
      } else applyBid(state, seat, chooseBid(state, seat, params[teamOf(seat)]));
    }
    while (state.phase === 'playing' || state.phase === 'trickEnd') {
      if (state.phase === 'trickEnd') { collectTrick(state); continue; }
      const seat = state.turn;
      const team = teamOf(seat);
      const legal = legalPlays(state, seat);
      let card;
      if (randomTeam === team) card = legal[Math.floor(rng() * legal.length)];
      else if (searches(team)) {
        const explain = {};
        const leading = state.trick.length === 0;
        const t0 = performance.now();
        card = choosePlaySearch(state, seat, { ...searchOptions, explain }, params[team]);
        recordSearch(stats.search[team], explain, performance.now() - t0, leading);
      } else card = choosePlay(state, seat, params[team]);
      if (!legal.includes(card)) throw new Error(`AI chose illegal card ${card}`);
      applyPlay(state, seat, card);
    }
    const r = state.lastResult;
    if (r.tricks.reduce((a, b) => a + b, 0) !== 13) throw new Error('Trick count != 13');
    stats.hands++;
    for (const t of [0, 1]) {
      const tr = r.teams[t];
      if (tr.contract > 0) { stats.contracts[t]++; if (tr.made) stats.made[t]++; }
      for (const n of tr.nils) {
        if (n.blind) { stats.blindNils++; if (n.made) stats.blindMade++; continue; }
        stats.nils[t]++;
        if (n.made) stats.nilsMade[t]++;
      }
      stats.bags[t] += tr.bagsAdded;
      stats.points[t] += tr.points;
    }
    for (let s = 0; s < 4; s++) if (r.bids[s] > 0) stats.calib.push([ests[s], r.bids[s], r.tricks[s]]);
    if (state.phase === 'handEnd') nextHand(state, rng);
  }
  return { state, stats };
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

const MODES = {
  ai: { roles: ['rules', 'rules'] },
  random: { randomTeam: 1, roles: ['rules', 'random'] },
  search: { searchTeam: 0, roles: ['search', 'rules'] },
  'search-both': { searchTeam: 'both', roles: ['search', 'search'] },
  bid: { bidSearchTeam: 0, roles: ['bid-search', 'rules'] },
  'bid-search': { bidSearchTeam: 0, searchTeam: 'both', roles: ['bid-search', 'search'] },
};

// Plays one game of a run. With `swapped`, the two teams trade players (same deals).
function runTask({ mode, seed, swapped }) {
  const m = MODES[mode];
  const flip = (t) => (typeof t === 'number' && swapped ? 1 - t : t ?? null);
  const roles = swapped ? [m.roles[1], m.roles[0]] : m.roles;
  const { state, stats } = playGame(seed, {
    randomTeam: flip(m.randomTeam), searchTeam: flip(m.searchTeam), bidSearchTeam: flip(m.bidSearchTeam),
  });
  return { seed, swapped, roles, winner: state.winner, scores: state.scores, stats };
}

export function parseArgs(argv) {
  const opts = { games: 500, mode: 'ai', seed: 1000, jobs: null, swap: false, json: false };
  const pos = [];
  for (const a of argv) {
    const [flag, value] = a.split('=');
    if (flag === '--seed') opts.seed = Number(value);
    else if (flag === '--jobs') opts.jobs = Number(value);
    else if (flag === '--swap') opts.swap = true;
    else if (flag === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else pos.push(a);
  }
  if (pos[0] !== undefined) opts.games = Number(pos[0]);
  if (pos[1] !== undefined) opts.mode = pos[1];
  if (!MODES[opts.mode]) throw new Error(`unknown mode ${opts.mode} (use ${Object.keys(MODES).join(', ')})`);
  if (!(opts.games > 0) || !Number.isInteger(opts.seed)) throw new Error('games must be positive and the seed an integer');
  if (opts.jobs === null) opts.jobs = opts.mode !== 'ai' && opts.mode !== 'random' ? availableParallelism() : 1;
  return opts;
}

// Totals per side. A side is a role ("search", "rules", "random") when the two teams play
// differently, so --swap runs add up by player; otherwise it is the team ("team0", "team1").
export function summarize(results, { swap = false } = {}) {
  const sameRoles = results.every((r) => r.roles[0] === r.roles[1]);
  const sideOf = (r, t) => (sameRoles ? `team${t}` : r.roles[t]);
  const sides = sameRoles ? ['team0', 'team1'] : [...new Set(results.flatMap((r) => r.roles))];
  const side = () => ({ wins: 0, contracts: 0, made: 0, nils: 0, nilsMade: 0, bags: 0, points: 0,
    search: newSearchStats() });
  const agg = { games: results.length, hands: 0, unfinished: 0, blindNils: 0, blindMade: 0, calib: [],
    sides: Object.fromEntries(sides.map((s) => [s, side()])) };
  // Per-game (or, with --swap, per-seed) point margin of the first side over the second.
  const units = new Map();
  for (const r of results) {
    const st = r.stats;
    agg.hands += st.hands;
    agg.blindNils += st.blindNils;
    agg.blindMade += st.blindMade;
    agg.calib.push(...st.calib);
    if (r.winner === null) agg.unfinished++;
    const margin = { score: 0, perHand: 0 };
    for (const t of [0, 1]) {
      const a = agg.sides[sideOf(r, t)];
      if (r.winner === t) a.wins++;
      for (const k of ['contracts', 'made', 'nils', 'nilsMade', 'bags', 'points']) a[k] += st[k][t];
      for (const k of Object.keys(a.search)) {
        a.search[k] = k === 'msMax' ? Math.max(a.search[k], st.search[t][k]) : a.search[k] + st.search[t][k];
      }
      const sign = sideOf(r, t) === sides[0] ? 1 : -1;
      margin.score += sign * r.scores[t];
      margin.perHand += (sign * st.points[t]) / st.hands;
    }
    const key = swap ? r.seed : `${r.seed}/${r.swapped}`;
    if (!units.has(key)) units.set(key, []);
    units.get(key).push(margin);
  }
  const meanCi = (xs) => {
    const n = xs.length;
    const mean = xs.reduce((a, b) => a + b, 0) / n;
    const sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : NaN;
    return { mean, ci95: 1.96 * sd / Math.sqrt(n), n };
  };
  const avgOver = (ms, k) => ms.reduce((a, m) => a + m[k], 0) / ms.length;
  const us = [...units.values()];
  agg.margin = {
    of: sides.length === 2 ? `${sides[0]} - ${sides[1]}` : null,
    finalScore: meanCi(us.map((ms) => avgOver(ms, 'score'))),
    pointsPerHand: meanCi(us.map((ms) => avgOver(ms, 'perHand'))),
  };
  return agg;
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');

export function report(agg, { mode, swap, seed, jobs, seconds }) {
  const lines = [];
  const n = agg.games;
  lines.push(`mode ${mode}${swap ? ' (swapped teams)' : ''}, seeds ${seed}..${seed + (swap ? n / 2 : n) - 1}, ${jobs} job${jobs > 1 ? 's' : ''}, ${fmt(seconds)}s`);
  lines.push(`games ${n}, hands ${agg.hands} (${fmt(agg.hands / n)}/game), unfinished ${agg.unfinished}`);
  for (const [name, s] of Object.entries(agg.sides)) {
    const p = s.wins / n;
    lines.push(`${name}: wins ${s.wins} (${pct(s.wins, n)} ± ${fmt(196 * Math.sqrt(p * (1 - p) / n))}), ` +
      `points/hand ${fmt(s.points / agg.hands)}, contracts made ${pct(s.made, s.contracts)}, ` +
      `nils ${s.nils} made ${pct(s.nilsMade, s.nils)}, bags/hand ${fmt(s.bags / agg.hands, 2)}`);
  }
  const { margin } = agg;
  if (margin.of) {
    const ci = (m) => `${fmt(m.mean)} ± ${fmt(m.ci95)}`;
    lines.push(`margin (${margin.of}, 95% CI over ${margin.pointsPerHand.n} ${swap ? 'seeds' : 'games'}): ` +
      `final score ${ci(margin.finalScore)}, points/hand ${ci(margin.pointsPerHand)}`);
  }
  for (const [name, s] of Object.entries(agg.sides)) {
    const q = s.search;
    if (!q.decisions) continue;
    lines.push(`${name} look-ahead: ${q.decisions} plays, ${q.searched} searched (${pct(q.searched, q.decisions)}), ` +
      `${fmt(q.samples / q.searched)} deals/search, overrode the rules ${q.overrides} (${pct(q.overrides, q.searched)} of searches; ` +
      `leads ${pct(q.leadOverrides, q.leads)}, follows ${pct(q.overrides - q.leadOverrides, q.searched - q.leads)}), ` +
      `est. gain ${fmt(q.gain / q.overrides)}/override, ${fmt(q.ms / q.decisions)} ms/play (max ${fmt(q.msMax, 0)})`);
  }
  lines.push(`blind nils: ${agg.blindNils} made ${pct(agg.blindMade, agg.blindNils)}`);
  // Calibration: bid vs tricks taken by individual non-nil bidders
  const byBid = {};
  for (const [, bid, tricks] of agg.calib) (byBid[bid] ||= []).push(tricks);
  lines.push('bid -> avg tricks taken (count)');
  for (const b of Object.keys(byBid).sort((a, c) => a - c)) {
    const xs = byBid[b];
    lines.push(`  ${b.padStart(2)} -> ${(xs.reduce((a, c) => a + c, 0) / xs.length).toFixed(2)} (${xs.length})`);
  }
  return lines.join('\n');
}

function runTasks(tasks, jobs, onDone) {
  if (jobs <= 1) return Promise.resolve(tasks.map((t) => { const r = runTask(t); onDone(); return r; }));
  const chunks = Array.from({ length: Math.min(jobs, tasks.length) }, () => []);
  tasks.forEach((t, i) => chunks[i % chunks.length].push(t));
  return Promise.all(chunks.map((chunk) => new Promise((resolve, reject) => {
    const out = [];
    const w = new Worker(new URL(import.meta.url), { workerData: { simTasks: chunk } });
    w.on('message', (r) => { out.push(r); onDone(); });
    w.on('error', reject);
    w.on('exit', (code) => (code ? reject(new Error(`worker exited with ${code}`)) : resolve(out)));
  }))).then((parts) => parts.flat().sort((a, b) => a.seed - b.seed || a.swapped - b.swapped));
}

if (!isMainThread && workerData?.simTasks) {
  for (const t of workerData.simTasks) parentPort.postMessage(runTask(t));
} else if (import.meta.url === `file://${process.argv[1]}`) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const tasks = [];
  for (let g = 0; g < opts.games; g++) {
    tasks.push({ mode: opts.mode, seed: opts.seed + g, swapped: false });
    if (opts.swap) tasks.push({ mode: opts.mode, seed: opts.seed + g, swapped: true });
  }
  let done = 0;
  const progress = process.stderr.isTTY
    ? () => process.stderr.write(`\r${++done}/${tasks.length} games`)
    : () => {};
  const t0 = performance.now();
  const results = await runTasks(tasks, opts.jobs, progress);
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  const agg = summarize(results, { swap: opts.swap });
  const seconds = (performance.now() - t0) / 1000;
  if (opts.json) {
    const { calib, ...rest } = agg;
    console.log(JSON.stringify({ ...opts, seconds, ...rest }, null, 2));
  } else console.log(report(agg, { ...opts, seconds }));
}
