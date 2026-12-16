import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTimeline } from '../js/replay.js';
import { chooseBidSearch, choosePlay, choosePlaySearch, nilDanger, sampleSearchDeal } from '../js/ai.js';
import { newGame, applyBid, applyPlay, collectTrick, seededRng } from '../js/engine.js';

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

// Hand 3 of a recorded game: South bid nil, East led H8, South played H11 and West H7. North
// (H5 H6 H10 H12 H13 H14) must cover with H12 or better. Cards on the table were not counted as
// separating North's hearts, so H10 and H12 looked like equals and the search played H10,
// letting South's nil take the trick.
test('look-ahead covers partner nil over a card already on the table', () => {
  const state = newGame({ target: 200, blindNil: false, nilValue: 50 }, 'w9dj22vm', { deal: 'N-a31963d5a722a12c9ff4e0135f' });
  state.handNo = 3;
  state.scores = [154, 93];
  state.bags = [4, 3];
  applyBid(state, 3, 5);
  applyBid(state, 0, 0);
  applyBid(state, 1, 1);
  applyBid(state, 2, 4);
  applyPlay(state, 3, 'H8');
  applyPlay(state, 0, 'H11');
  applyPlay(state, 1, 'H7');
  assert.deepEqual(state.hands[2].filter((c) => c[0] === 'H'), ['H5', 'H6', 'H10', 'H12', 'H13', 'H14']);
  const explain = {};
  const card = choosePlaySearch(state, 2, { explain });
  assert.equal(explain.ruleCard, 'H12');
  assert.ok(['H12', 'H13', 'H14'].includes(card), `played ${card}`);
  assert.ok(explain.search.candidates.some((c) => c.card === 'H12'), 'H12 is tried apart from H10');
});

// Hand 2 of a recorded game (scores 101 to 52, game to 200): South bid 4 and West 2. North holds
// S K J 8 4 3 2, H K 9, C Q 7 3, D J 10 (rule-based bid 5). Bidding 6 wins the game if the side
// makes 10 tricks, so 6 is a gamble; 4 is the safe bid, and both beat 5. On the first 48 deals 6
// happened to average higher, both bids counted as proven better than 5, and the search bid 6
// without telling them apart. Over 1000 deals 4 averages about 12 points more than 6.
test('bid search does not pick a risky bid over a safer one on a lucky few deals', () => {
  const state = newGame({ target: 200, blindNil: false, nilValue: 50 }, 'x', { deal: 'E-a9f8e643158486f21f815fc6b3' });
  state.handNo = 2;
  state.scores = [101, 52];
  state.bags = [1, 2];
  applyBid(state, 0, 4);
  applyBid(state, 1, 2);
  assert.deepEqual([...state.hands[2]].sort(), ['C12', 'C3', 'C7', 'D10', 'D11', 'H13', 'H9', 'S11', 'S13', 'S2', 'S3', 'S4', 'S8']);
  const info = {};
  const bid = chooseBidSearch(state, 2, {}, undefined, info);
  assert.equal(info.bidSearch.ruleBid, 5);
  assert.equal(bid, 4);
});

// Hand 1 of seed c21: West bid nil. North leads D2 on trick 3 and East, out of diamonds, covers
// West's nil with S A 9 5. West has not shown out of diamonds, so any trump keeps West safe, even
// if South overtrumps; East used to trump with the ace and throw away a sure trick.
test('covers partner nil with the lowest winning trump', () => {
  const state = newGame({ target: 500, blindNil: false, nilValue: 50 }, 'c21', { deal: 'E-43274adef3b7e2505f4e5042aa' });
  for (const bid of [2, 0, 5, 3]) applyBid(state, state.turn, bid);
  for (const [seat, card] of [[0, 'C2'], [1, 'C4'], [2, 'C3'], [3, 'C10'], [3, 'C14'], [0, 'C13'], [1, 'C12'], [2, 'S7'], [2, 'D2']]) {
    if (state.phase === 'trickEnd') collectTrick(state);
    applyPlay(state, seat, card);
  }
  assert.deepEqual(state.hands[3].filter((c) => c[0] === 'S'), ['S5', 'S9', 'S14']);
  const info = {};
  assert.equal(choosePlay(state, 3, undefined, info), 'S5');
  assert.equal(info.mode, 'cover partner nil');
});

// Hand 1 of seed n1: South bid 1, West 6, North nil, East 3. Before the lead, East's look-ahead
// deals the unseen cards to the others. The deals used to be weighed by a rough trick estimate,
// which hardly constrains a nil bidder, so about one in five gave North the queen of spades or
// better, or five spades: hands the computer never bids nil with. Weighing each bid by what the
// rule-based bidder would have bid with the dealt hand, as the bid search does, rules most out.
test('look-ahead deals a nil bidder hands that fit a nil bid', () => {
  const state = newGame({ target: 500, blindNil: false, nilValue: 50 }, 'n1', { deal: 'E-a95f176cc2706a8581ccd27a3f' });
  for (const bid of [1, 6, 0, 3]) applyBid(state, state.turn, bid);
  const rng = seededRng('nil-fit');
  let unfit = 0;
  for (let i = 0; i < 200; i++) if (nilDanger(sampleSearchDeal(state, 3, rng)[2]) === Infinity) unfit++;
  assert.ok(unfit <= 20, `${unfit} of 200 deals gave the nil bidder a hand it would not bid nil with`);
});
