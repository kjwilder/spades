import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTimeline, decodeDealId, initialState } from '../js/replay.js';
import { chooseBidSearch, choosePlay, choosePlaySearch, winChance } from '../js/ai.js';
import { newGame, applyBid, applyPlay, collectTrick } from '../js/engine.js';

const deal = JSON.parse(readFileSync(new URL('./fixtures/draw-trumps-deal.json', import.meta.url)));

// Trick 10 of a recorded deal: North (S10 S11 D11 D13) and partner have 3 tricks of the 7 they
// bid and need all 4 left. East is secretly out of diamonds, and partner holds the S12 and S13
// that partner's bid of 3 points to. Leading D11 lets East trump it; drawing trumps with S11
// and S10 makes the contract. The search used to pick D11: its rule-based follow-up abandoned
// the trump draw after S11, and its sampled deals ignored the bids. The rules now draw trumps
// here themselves.
test('look-ahead draws the last trumps when the side needs every remaining trick', () => {
  const { steps, error } = buildTimeline(deal);
  assert.equal(error, null);
  const step = steps.find((s) => s.kind === 'play' && s.trickNo === 9 && s.seat === 2);
  assert.deepEqual(step.before.hands[2], ['S10', 'S11', 'D11', 'D13']);
  const explain = {};
  const card = choosePlaySearch(structuredClone(step.before), 2, { explain });
  assert.equal(explain.ruleCard, 'S11');
  assert.equal(explain.search.exact, true);
  assert.equal(card, 'S11');
});

const spadeLead = JSON.parse(readFileSync(new URL('./fixtures/spade-lead-deal.json', import.meta.url)));

// Trick 10 of a recorded deal: North (S4 S10 D4 D8) and partner have 3 tricks of the 7 they bid
// and need all 4 left. Partner (bid 2, no tricks yet) holds S6 S9 S12 D9. D8 can only win if
// partner ruffs it, and here East trumps it and West overtrumps; S10 draws the trumps and makes the
// contract. Over every layout North can't rule out, S10 makes about 25% of the time and D8 22%,
// an edge the look-ahead's 96 deals can't tell from luck, so the rule-based card has to be right.
test('leads a trump when the side needs every remaining trick', () => {
  const { steps, error } = buildTimeline(spadeLead);
  assert.equal(error, null);
  const step = steps.find((s) => s.kind === 'play' && s.trickNo === 9 && s.seat === 2);
  assert.deepEqual(step.before.hands[2], ['S4', 'S10', 'D4', 'D8']);
  assert.equal(choosePlay(structuredClone(step.before), 2), 'S10');
  assert.equal(choosePlaySearch(structuredClone(step.before), 2), 'S10');
});

const topOfSequence = JSON.parse(readFileSync(new URL('./fixtures/top-of-sequence-deal.json', import.meta.url)));

// Trick 10 of a recorded deal: North (S10 C9 D4 D9) and partner need all 4 tricks left, and S9 and
// S11 are the other spades out. Partner led S8 two tricks earlier. The top of touching cards is led,
// so partner shouldn't hold S9 as well: an opponent has it, and S10 draws it. The search used to
// ignore that, giving partner both spades in many of its deals, where saving the trumps for
// separate tricks by leading D9 is better. West had S9 and trumped the D9.
test('look-ahead takes a lead to deny the touching card above it', () => {
  const { steps, error } = buildTimeline(topOfSequence);
  assert.equal(error, null);
  const step = steps.find((s) => s.kind === 'play' && s.trickNo === 9 && s.seat === 2);
  assert.deepEqual(step.before.hands[2], ['S10', 'C9', 'D4', 'D9']);
  assert.equal(choosePlaySearch(structuredClone(step.before), 2), 'S10');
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

// Hand 1 of seed a18: South bid nil, North 4, East 4, West 2. North leads the ace of hearts and
// East, out of hearts with South still to play, discards to keep the trick low for South. East
// used to throw the highest card it held, the ace of clubs: a sure trick its team still needs.
// It should shed a high card that isn't a winner instead. (East bid 7 in the real hand. Needing 9
// of 13 tricks it now trumps with S2, which scores about 46 points more than D12.)
test('attacking a nil keeps the boss cards the team still needs', () => {
  const state = newGame({ target: 500, blindNil: false, nilValue: 50 }, 'a18', { deal: 'W-e7baff9108216a72c10d6c1e75' });
  for (const bid of [4, 4, 0, 2]) applyBid(state, state.turn, bid);
  applyPlay(state, 2, 'H14');
  const info = {};
  const card = choosePlay(state, 3, undefined, info);
  assert.equal(info.mode, 'attack nil');
  assert.equal(card, 'D12');
});

// Hand 1 of seed d459: South and North bid 3 and 5, West and East 2 and 1. With four tricks left
// South and North have 3 tricks and can no longer make 8; East and West have 6 of their 3. East
// leads S8, South plays S7 and West S6. North (S5 S11 S12 S14) used to win it with S11, though a
// set team's tricks score nothing. Ducking with S5 gives East and West another bag.
test('once the contract is lost, ducks to give the opponents bags', () => {
  const state = newGame({ target: 500, blindNil: false, nilValue: 50 }, 'd459', { deal: 'N-6e4d28b69700dcc7f8a34d6927' });
  for (const bid of [1, 3, 2, 5]) applyBid(state, state.turn, bid);
  const moves = [[3, 'D14'], [0, 'D4'], [1, 'D3'], [2, 'D8'], [3, 'D2'], [0, 'D11'], [1, 'D13'], [2, 'D9'],
    [1, 'H14'], [2, 'H4'], [3, 'H2'], [0, 'H9'], [1, 'C6'], [2, 'C10'], [3, 'C2'], [0, 'C3'],
    [2, 'D12'], [3, 'D5'], [0, 'C5'], [1, 'D6'], [2, 'H5'], [3, 'H13'], [0, 'H10'], [1, 'H3'],
    [3, 'H8'], [0, 'H11'], [1, 'H6'], [2, 'C12'], [0, 'C14'], [1, 'S2'], [2, 'C13'], [3, 'C4'],
    [1, 'H7'], [2, 'S3'], [3, 'S4'], [0, 'H12'], [3, 'S8'], [0, 'S7'], [1, 'S6']];
  for (const [seat, card] of moves) {
    if (state.phase === 'trickEnd') collectTrick(state);
    applyPlay(state, seat, card);
  }
  assert.deepEqual(state.hands[2], ['S5', 'S11', 'S12', 'S14']);
  const info = {};
  assert.equal(choosePlay(state, 2, undefined, info), 'S5');
  assert.equal(info.want, 'duck');
});

// Hand 13 of seed h4 (game to 500): South and North have 347 and bid 5 and 2, West and East have
// 464 and bid 1 and 3, so West and East win the game by making 4. On trick 9 North leads D8, East
// plays D12, and South, out of diamonds with its 7 already made, used to discard C12 to avoid a
// bag. Only setting West and East keeps the game going, so South trumps with S5.
test('tries to set the opponents when making their bid would win them the game', () => {
  const state = newGame({ target: 500, blindNil: false, nilValue: 50 }, 'h4', { deal: 'N-b04b4f17f2c66b107823d5a9b6' });
  state.handNo = 13;
  state.scores = [347, 464];
  state.bags = [7, 4];
  for (const bid of [3, 5, 1, 2]) applyBid(state, state.turn, bid);
  const moves = [[3, 'C3'], [0, 'C14'], [1, 'C5'], [2, 'C2'], [0, 'H7'], [1, 'H2'], [2, 'H14'], [3, 'H4'],
    [2, 'D14'], [3, 'D2'], [0, 'C4'], [1, 'D4'], [2, 'C13'], [3, 'C9'], [0, 'C6'], [1, 'C8'],
    [2, 'D7'], [3, 'D3'], [0, 'S4'], [1, 'D5'], [0, 'S14'], [1, 'S6'], [2, 'S2'], [3, 'S3'],
    [0, 'H10'], [1, 'H13'], [2, 'H8'], [3, 'H5'], [1, 'H3'], [2, 'H12'], [3, 'H6'], [0, 'C7'],
    [2, 'D8'], [3, 'D12']];
  for (const [seat, card] of moves) {
    if (state.phase === 'trickEnd') collectTrick(state);
    applyPlay(state, seat, card);
  }
  assert.deepEqual(state.hands[0], ['S5', 'S7', 'S11', 'C11', 'C12']);
  const info = {};
  assert.equal(choosePlay(state, 0, undefined, info), 'S5');
  assert.equal(info.want, 'win');
});

test('bid search does not risk a set to win the game a hand early', () => {
  // East opens at 116-32 in a game to 200. Bidding 8 often ends the game at once, but it is set about
  // 3 times in 10; a steadier bid leaves East-West close to 200 and wins more games.
  const state = newGame({ target: 200, blindNil: false, nilValue: 50 }, '9ceu39qw', { deal: 'N-b9b5bef25848016cf1b209476f' });
  state.handNo = 4;
  state.scores = [32, 116];
  state.bags = [2, 6];
  const info = {};
  const bid = chooseBidSearch(state, 3, {}, undefined, info);
  const avg = (b) => info.bidSearch.candidates.find((c) => c.bid === b).avg;
  assert.ok(bid === 6 || bid === 7, `bid ${bid}`);
  assert.ok(avg(6) > avg(8), `6: ${avg(6)}, 8: ${avg(8)}`);
  assert.equal(chooseBidSearch(state, 3, { winChance: false }), 8);
});

test('winChance is even at level scores and grows with the lead and the nearness of the target', () => {
  assert.equal(winChance([0, 0], [0, 0], 500, 0), 0.5);
  const p = winChance([186, 60], [3, 2], 200, 0);
  assert.ok(p > 0.9 && p < 1);
  assert.ok(Math.abs(p + winChance([186, 60], [3, 2], 200, 1) - 1) < 1e-12);
  assert.ok(winChance([450, 400], [0, 0], 500, 0) > winChance([100, 50], [0, 0], 500, 0));
  assert.ok(winChance([100, 100], [8, 0], 500, 0) < 0.5);
});

// Trick 1 of a recorded deal: West leads C8 and North has no clubs. East, still to play, bid nil.
function ruffPastNil({ bids = [3, 2, 6, 0] } = {}) {
  const { dealer, hands } = decodeDealId('S-f78b88bab1e79c7443d760150a');
  const state = initialState({
    dealer, hands, handNo: 2, scoresBefore: [41, 62], bagsBefore: [1, 2],
    options: { target: 200, blindNil: false, nilValue: 50 },
  });
  for (const seat of [1, 2, 3, 0]) applyBid(state, seat, bids[seat]);
  applyPlay(state, 1, 'C8');
  return state;
}

// North and South bid nine. The rules used to throw H13 to keep the trick low for East's nil, and
// the look-ahead replaced it with S14 on a lucky run of 24 deals. Almost any spade holds the
// trick, so the rule trumps with the lowest.
test('trumps low past an opponent\'s nil when the contract needs half the tricks left', () => {
  const state = ruffPastNil();
  assert.equal(choosePlay(state, 2), 'S6');
  assert.notEqual(choosePlaySearch(state, 2), 'S14');
});

test('still discards behind an opponent\'s nil when the contract needs few tricks', () => {
  assert.equal(choosePlay(ruffPastNil({ bids: [1, 2, 4, 0] }), 2)[0], 'H');
});

test('does not trump partner\'s winning card to get past an opponent\'s nil', () => {
  const state = ruffPastNil();
  state.leader = 0;
  state.trick = [{ seat: 0, card: 'C10' }, { seat: 1, card: 'C8' }];
  assert.notEqual(choosePlay(state, 2)[0], 'S');
});
