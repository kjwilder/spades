import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame, parseArgs, summarize, report } from './sim.js';

test('sim records look-ahead statistics for the searching teams only', () => {
  const one = playGame(5, { searchTeam: 1, maxHands: 1 }).stats.search;
  assert.equal(one[0].decisions, 0);
  assert.equal(one[1].decisions, 26); // 13 tricks, two seats
  assert.ok(one[1].searched > 0 && one[1].searched <= 26);
  assert.ok(one[1].overrides <= one[1].searched && one[1].leadOverrides <= one[1].overrides);
  assert.ok(one[1].samples >= 24 * one[1].searched);

  const both = playGame(5, { searchTeam: 'both', maxHands: 1 }).stats.search;
  assert.equal(both[0].decisions + both[1].decisions, 52);
});

test('sim options parse, and swapped games add up by player', () => {
  assert.deepEqual(parseArgs(['10', 'search-both', '--seed=7', '--jobs=2', '--swap']),
    { games: 10, mode: 'search-both', seed: 7, jobs: 2, swap: true, json: false });
  assert.equal(parseArgs([]).mode, 'ai');
  assert.throws(() => parseArgs(['5', 'bogus']));

  const st = (points) => ({ hands: 1, contracts: [1, 1], made: [1, 0], nils: [0, 0], nilsMade: [0, 0],
    blindNils: 0, blindMade: 0, bags: [0, 0], points, calib: [],
    search: [{ decisions: 0 }, { decisions: 0 }].map((s) => ({ ...s, searched: 0, overrides: 0, leads: 0,
      leadOverrides: 0, samples: 0, ms: 0, msMax: 0, gain: 0 })) });
  const results = [
    { seed: 1, swapped: false, roles: ['search', 'rules'], winner: 0, scores: [300, 100], stats: st([60, -20]) },
    { seed: 1, swapped: true, roles: ['rules', 'search'], winner: 1, scores: [200, 320], stats: st([10, 40]) },
  ];
  const agg = summarize(results, { swap: true });
  assert.equal(agg.sides.search.wins, 2);
  assert.equal(agg.sides.rules.points, -10);
  assert.equal(agg.margin.of, 'search - rules');
  assert.equal(agg.margin.finalScore.n, 1);
  assert.equal(agg.margin.finalScore.mean, 160); // (200 + 120) / 2
  assert.match(report(agg, { mode: 'search', swap: true, seed: 1, jobs: 1, seconds: 0 }), /search: wins 2/);
});
