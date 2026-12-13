import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTimeline } from '../js/replay.js';
import { choosePlaySearch } from '../js/ai.js';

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
