import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTimeline } from '../js/replay.js';
import { chooseBidSearch, choosePlaySearch } from '../js/ai.js';
import { newGame, applyBid } from '../js/engine.js';

const deal = JSON.parse(readFileSync(new URL('./fixtures/draw-trumps-deal.json', import.meta.url)));

// Trick 10 of a recorded deal: North (S10 S11 D11 D13) and partner have 3 tricks of the 7 they
// bid and need all 4 left. East is secretly out of diamonds, and partner holds the S12 and S13
// that partner's bid of 3 points to. Leading D11 lets East trump it; drawing trumps with S11
// and S10 makes the contract. The search used to pick D11: its rule-based follow-up abandoned
// the trump draw after S11, and its sampled deals ignored the bids.
test('look-ahead draws the last trumps when the side needs every remaining trick', () => {
  const { steps, error } = buildTimeline(deal);
  assert.equal(error, null);
  const step = steps.find((s) => s.kind === 'play' && s.trickNo === 9 && s.seat === 2);
  assert.deepEqual(step.before.hands[2], ['S10', 'S11', 'D11', 'D13']);
  const explain = {};
  const card = choosePlaySearch(structuredClone(step.before), 2, { explain });
  assert.equal(explain.ruleCard, 'D11');
  assert.equal(explain.search.exact, true);
  assert.equal(card, 'S11');
});

// Hand 2 of a recorded game (scores 92 to 61, game to 200): East bid 5, South 2, West 2, and
// North holds S12, H A K J, five small clubs and four small diamonds (estimate 2.2). The
// simulated hands used to be scored twice (once by the engine at the end of the hand, then again
// on top of that), so making a 6 contract looked like reaching 200 and North bid 4.
test('bid search does not count a simulated hand twice', () => {
  const state = newGame({ target: 200, blindNil: false, nilValue: 50 }, 'x', { deal: 'N-f1d34b71fcc9a522a91d2b9870' });
  state.handNo = 2;
  state.scores = [92, 61];
  state.bags = [2, 1];
  applyBid(state, 3, 5);
  applyBid(state, 0, 2);
  applyBid(state, 1, 2);
  const info = {};
  const bid = chooseBidSearch(state, 2, {}, undefined, info);
  assert.ok(bid === 2 || bid === 3, `bid ${bid}`);
  // Neither team can reach 200 this hand, so no result should include the game bonus.
  for (const c of info.bidSearch.candidates) assert.ok(Math.abs(c.avg) < 150, JSON.stringify(c));
});
