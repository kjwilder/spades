import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeDeck, newGame, startHand, applyBid, applyPlay, collectTrick, legalPlays, currentWinner,
  scoreTeam, finishHand, gameWinner, canBlindNil, sortHand, nextHand, handSuitOrder, dealtHand,
  DEFAULT_OPTIONS,
} from '../js/engine.js';
import {
  chooseBid, chooseBidSearch, choosePlay, choosePlaySearch, estimateTricks, nilDanger,
} from '../js/ai.js';
import { playGame, mulberry32 } from './sim.js';

const bids = (a) => a;

test('deck has 52 unique cards', () => {
  const deck = makeDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck).size, 52);
});

test('deal gives 13 cards each, all distinct', () => {
  const s = newGame({}, mulberry32(1));
  const all = s.hands.flat();
  assert.equal(all.length, 52);
  assert.equal(new Set(all).size, 52);
  s.hands.forEach((h) => assert.equal(h.length, 13));
  assert.equal(s.phase, 'bidding');
  assert.equal(s.turn, (s.dealer + 1) % 4);
});

test('sortHand groups suits spades, hearts, clubs, diamonds, low to high', () => {
  assert.deepEqual(sortHand(['D2', 'S14', 'H3', 'S2', 'C10']), ['S2', 'S14', 'H3', 'C10', 'D2']);
  assert.deepEqual(sortHand(['D2', 'S14', 'C10', 'S2'], ['S', 'D', 'C', 'H']), ['S2', 'S14', 'D2', 'C10']);
});

test('display suit order: spades first, default order unless a void allows better alternation', () => {
  const deck = makeDeck();
  const order = (suits) => handSuitOrder(deck.filter((c) => suits.includes(c[0]))).join('');
  assert.equal(order('SHCD'), 'SHCD');
  assert.equal(order('SCD'), 'SDC'); // void in hearts: keep spades first and alternate colors
  assert.equal(order('SHD'), 'SHD'); // void in clubs: nothing alternates with spades first
  assert.equal(order('SHC'), 'SHC');
  assert.equal(order('HCD'), 'HCD');
  assert.equal(order('SD'), 'SD');
});

test('display suit order comes from the dealt hand, so it holds when a suit runs out', () => {
  const s = newGame({}, mulberry32(12));
  s.hands[0] = ['S2', 'S9', 'H4', 'D7'];
  s.played = [{ seat: 0, card: 'C5' }, { seat: 1, card: 'C9' }];
  assert.deepEqual(dealtHand(s, 0).sort(), ['C5', 'D7', 'H4', 'S2', 'S9']);
  assert.deepEqual(handSuitOrder(dealtHand(s, 0)), ['S', 'H', 'C', 'D']);
});

test('default options: blind nil off, nil worth 50', () => {
  const s = newGame({}, mulberry32(13));
  assert.equal(s.options.blindNil, false);
  assert.equal(s.options.nilValue, 50);
  assert.equal(DEFAULT_OPTIONS.nilValue, 50);
});

function stateWith(hands, { spadesBroken = false, trick = [], turn = 0 } = {}) {
  const s = newGame({}, mulberry32(2));
  s.hands = hands;
  s.phase = 'playing';
  s.bids = [3, 3, 3, 3];
  s.spadesBroken = spadesBroken;
  s.trick = trick;
  s.turn = turn;
  return s;
}

test('cannot lead spades until broken unless only spades are held', () => {
  let s = stateWith([['S5', 'H3'], [], [], []]);
  assert.deepEqual(legalPlays(s, 0), ['H3']);
  s = stateWith([['S5', 'H3'], [], [], []], { spadesBroken: true });
  assert.deepEqual(legalPlays(s, 0), ['S5', 'H3']);
  s = stateWith([['S5', 'S9'], [], [], []]);
  assert.deepEqual(legalPlays(s, 0), ['S5', 'S9']);
});

test('must follow suit; may trump or discard when void', () => {
  let s = stateWith([['S5', 'H3', 'H9', 'D4'], [], [], []], { trick: [{ seat: 3, card: 'H10' }] });
  assert.deepEqual(legalPlays(s, 0), ['H3', 'H9']);
  s = stateWith([['S5', 'D4'], [], [], []], { trick: [{ seat: 3, card: 'H10' }] });
  assert.deepEqual(legalPlays(s, 0), ['S5', 'D4']);
});

test('trick winner: highest of led suit, or highest spade', () => {
  const t = (cards) => cards.map((card, seat) => ({ seat, card }));
  assert.equal(currentWinner(t(['H10', 'H14', 'D14', 'H2'])).seat, 1);
  assert.equal(currentWinner(t(['H10', 'H14', 'S2', 'H2'])).seat, 2);
  assert.equal(currentWinner(t(['H10', 'S3', 'S2', 'S12'])).seat, 3);
  assert.equal(currentWinner(t(['C2', 'D14', 'H14', 'C3'])).seat, 3);
});

test('playing a spade breaks spades; completed trick goes to winner who leads next', () => {
  const s = stateWith([['H2', 'C2'], ['S3', 'C3'], ['H4', 'C4'], ['H5', 'C5']]);
  applyPlay(s, 0, 'H2');
  applyPlay(s, 1, 'S3');
  assert.equal(s.spadesBroken, true);
  applyPlay(s, 2, 'H4');
  applyPlay(s, 3, 'H5');
  assert.equal(s.phase, 'trickEnd');
  collectTrick(s);
  assert.equal(s.tricks[1], 1);
  assert.equal(s.turn, 1);
  assert.equal(s.phase, 'playing');
});

test('illegal plays and out-of-turn actions throw', () => {
  const s = stateWith([['H2', 'C2'], ['S3', 'C3'], ['H4', 'C4'], ['H5', 'C5']]);
  assert.throws(() => applyPlay(s, 1, 'C3'));
  applyPlay(s, 0, 'H2');
  assert.throws(() => applyPlay(s, 1, 'C4'));
  assert.throws(() => applyPlay(s, 2, 'H4'));
});

test('bidding proceeds clockwise from dealer\'s left, then leader plays', () => {
  const s = newGame({}, mulberry32(3));
  s.dealer = 3;
  startHand(s, mulberry32(4));
  assert.equal(s.turn, 0);
  assert.throws(() => applyBid(s, 1, 3));
  applyBid(s, 0, 3);
  applyBid(s, 1, 2);
  applyBid(s, 2, 0);
  assert.throws(() => applyBid(s, 3, 14));
  applyBid(s, 3, 4);
  assert.equal(s.phase, 'playing');
  assert.equal(s.turn, 0);
});

test('scoring: made contract with bags, set contract', () => {
  // Team 0: bids 3 + 4 = 7, takes 5 + 3 = 8 -> 70 + 1 bag
  let r = scoreTeam(0, bids([3, 2, 4, 2]), [false, false, false, false], [5, 2, 3, 3], 0);
  assert.equal(r.points, 71);
  assert.equal(r.bagsAdded, 1);
  // Team 1: bids 2 + 2 = 4, takes 2 + 3 = 5 -> 40 + 1
  r = scoreTeam(1, bids([3, 2, 4, 2]), [false, false, false, false], [5, 2, 3, 3], 0);
  assert.equal(r.points, 41);
  // Set: bid 7, take 6 -> -70
  r = scoreTeam(0, bids([3, 2, 4, 2]), [false, false, false, false], [3, 4, 3, 3], 0);
  assert.equal(r.points, -70);
  assert.equal(r.made, false);
});

test('scoring: nil made and failed; failed nil tricks are bags and do not help partner', () => {
  // Seat 0 nil and takes 0; seat 2 bids 4 takes 5 -> 100 + 40 + 1
  let r = scoreTeam(0, [0, 3, 4, 3], [false, false, false, false], [0, 4, 5, 4], 0, 100);
  assert.equal(r.points, 141);
  // Seat 0 nil takes 2; seat 2 bids 4 takes 3 -> -100, set -40, 2 bags
  r = scoreTeam(0, [0, 3, 4, 3], [false, false, false, false], [2, 4, 3, 4], 0, 100);
  assert.equal(r.points, -100 - 40 + 2);
  assert.equal(r.bagsAdded, 2);
  // Blind nil made: +200
  r = scoreTeam(0, [0, 3, 4, 3], [true, false, false, false], [0, 4, 5, 4], 0, 100);
  assert.equal(r.points, 241);
  // Both partners nil, one fails with 1 trick
  r = scoreTeam(0, [0, 6, 0, 6], [false, false, false, false], [0, 6, 1, 6], 0, 100);
  assert.equal(r.points, 100 - 100 + 1);
});

test('scoring: nil worth 50 (the default), blind nil 100', () => {
  let r = scoreTeam(0, [0, 3, 4, 3], [false, false, false, false], [0, 4, 5, 4], 0);
  assert.equal(r.points, 50 + 40 + 1);
  r = scoreTeam(0, [0, 3, 4, 3], [false, false, false, false], [2, 4, 3, 4], 0);
  assert.equal(r.points, -50 - 40 + 2);
  r = scoreTeam(0, [0, 3, 4, 3], [true, false, false, false], [0, 4, 5, 4], 0, 50);
  assert.equal(r.points, 100 + 40 + 1);
  r = scoreTeam(0, [0, 3, 4, 3], [true, false, false, false], [1, 4, 5, 4], 0, 50);
  assert.equal(r.points, -100 + 40 + 1 + 1);
});

test('finishHand scores nil from the game options; games saved without the option use 100', () => {
  const s = newGame({ nilValue: 100 }, mulberry32(14));
  s.bids = [0, 3, 4, 3];
  s.tricks = [0, 4, 5, 4];
  finishHand(s);
  assert.equal(s.scores[0], 141);
  const legacy = newGame({}, mulberry32(15));
  delete legacy.options.nilValue;
  legacy.bids = [0, 3, 4, 3];
  legacy.tricks = [0, 4, 5, 4];
  finishHand(legacy);
  assert.equal(legacy.scores[0], 141);
  const fifty = newGame({}, mulberry32(16));
  fifty.bids = [0, 3, 4, 3];
  fifty.tricks = [0, 4, 5, 4];
  finishHand(fifty);
  assert.equal(fifty.scores[0], 91);
});

test('scoring: 10 accumulated bags cost 100 points', () => {
  const r = scoreTeam(0, [3, 2, 3, 2], [false, false, false, false], [5, 1, 4, 3], 7);
  // bid 6, took 9: 60 + 3 bags -> 10 bags total -> -100, bags reset to 0
  assert.equal(r.bagPenalty, 100);
  assert.equal(r.totalBags, 0);
  assert.equal(r.points, 60 + 3 - 100);
});

test('game ends when a team reaches the target; higher score wins; ties continue', () => {
  const s = newGame({ target: 500 }, mulberry32(5));
  s.scores = [510, 480];
  assert.equal(gameWinner(s), 0);
  s.scores = [520, 530];
  assert.equal(gameWinner(s), 1);
  s.scores = [520, 520];
  assert.equal(gameWinner(s), null);
  s.scores = [499, 300];
  assert.equal(gameWinner(s), null);
});

test('finishHand updates scores, bags and history', () => {
  const s = newGame({}, mulberry32(6));
  s.bids = [3, 2, 4, 2];
  s.tricks = [5, 2, 3, 3];
  s.handNo = 1;
  finishHand(s);
  assert.deepEqual(s.scores, [71, 41]);
  assert.deepEqual(s.bags, [1, 1]);
  assert.equal(s.history.length, 1);
  assert.equal(s.phase, 'handEnd');
  nextHand(s, mulberry32(7));
  assert.equal(s.phase, 'bidding');
  assert.equal(s.handNo, 2);
});

test('blind nil only when enabled and trailing by 100+', () => {
  const s = newGame({ blindNil: true }, mulberry32(8));
  s.scores = [100, 150];
  assert.equal(canBlindNil(s, 0), false);
  s.scores = [100, 200];
  assert.equal(canBlindNil(s, 0), true);
  assert.equal(canBlindNil(s, 1), false);
  s.options.blindNil = false;
  assert.equal(canBlindNil(s, 0), false);
});

test('AI trick estimates: strong hands rate higher than weak hands', () => {
  const strong = ['S14', 'S13', 'S12', 'S5', 'S3', 'H14', 'H13', 'C14', 'C4', 'D14', 'D6', 'D3', 'H2'];
  const weak = ['S2', 'S4', 'H3', 'H5', 'H7', 'C2', 'C6', 'C8', 'D2', 'D4', 'D7', 'D9', 'H9'];
  assert.ok(estimateTricks(strong) >= 7);
  assert.ok(estimateTricks(weak) < 1);
  assert.ok(nilDanger(weak) < 1);
  assert.equal(nilDanger(strong), Infinity);
});

test('AI bids nil on a safe hand and a number on a strong hand', () => {
  const s = newGame({}, mulberry32(9));
  s.dealer = 3;
  startHand(s, mulberry32(10));
  s.hands[0] = ['S2', 'S4', 'H3', 'H5', 'H7', 'C2', 'C6', 'C8', 'D2', 'D4', 'D7', 'D9', 'H9'];
  assert.equal(chooseBid(s, 0), 0);
  s.hands[0] = ['S14', 'S13', 'S12', 'S5', 'S3', 'H14', 'H13', 'C14', 'C4', 'D14', 'D6', 'D3', 'H2'];
  assert.ok(chooseBid(s, 0) >= 7);
});

// North's hand from deal E-1cb0b82c97d6a1588f037b79d9: about 3.5 tricks on its own.
const NORTH_3_5 = ['S6', 'S10', 'S12', 'H2', 'H5', 'H12', 'H13', 'H14', 'C6', 'C8', 'D5', 'D9', 'D13'];

test('AI bids low behind a partner who bid 9: their tricks come out of the same 13', () => {
  const s = newGame({ nilValue: 50 }, 'x', { deal: 'E-1cb0b82c97d6a1588f037b79d9' });
  applyBid(s, 0, 9);
  applyBid(s, 1, 0);
  const info = {};
  assert.ok(chooseBid(s, 2, undefined, info) <= 2);
  assert.ok(info.adjusted < info.estimate);
});

test('AI does not raise its bid because partner bid low', () => {
  const s = newGame({}, mulberry32(9));
  s.hands[2] = NORTH_3_5.slice();
  s.bids = [null, null, null, null];
  assert.equal(chooseBid(s, 2), 3);
  s.bids = [2, 3, null, null];
  assert.equal(chooseBid(s, 2), 3);
});

test('AI keeps the team contract at 12 or less against an opponent nil', () => {
  const s = newGame({}, mulberry32(9));
  s.hands[2] = ['S14', 'S13', 'S12', 'S11', 'S10', 'S9', 'H14', 'H13', 'C14', 'C13', 'D14', 'D2', 'H2'];
  s.bids = [6, 0, null, null];
  assert.ok(6 + chooseBid(s, 2) <= 12);
});

// Ken's deal: You bid nil, West 2; You & North have 104, West & East 184, playing to 200.
function nearEndDeal() {
  const s = newGame({ target: 200, nilValue: 50 }, 'x', { deal: 'E-518bba4394e1c7ec381ea3574b' });
  s.scores = [104, 184];
  s.bags = [4, 4];
  applyBid(s, 0, 0);
  applyBid(s, 1, 2);
  return s;
}

test('AI bids only the contract that wins the game when making it wins', () => {
  const s = nearEndDeal();
  applyBid(s, 2, 2);
  const info = {};
  assert.equal(chooseBid(s, 3, undefined, info), 1); // 184 + 10 * (2 + 1) passes 200
  assert.match(info.reason, /making 1 wins the game/);
  // Far from the target, the same hand bids its tricks.
  s.scores = [104, 84];
  assert.ok(chooseBid(s, 3) >= 2);
});

test('AI keeps its bid when the opponents could pass the target with more', () => {
  const s = nearEndDeal();
  applyBid(s, 2, 2);
  s.scores = [180, 184]; // You & North reach 230 if North makes 2 and the nil is made
  assert.ok(chooseBid(s, 3) >= 2);
});

test('AI partner of a nil bids its tricks when the opponents only need to make theirs', () => {
  // The bid simulation lets East bid after North. Bidding low used to look better because the rule
  // bidder East then overbid and was set; East bids just enough to win instead.
  const s = nearEndDeal();
  assert.ok(chooseBidSearch(s, 2) >= 4);
});

test('AI nil bidder ducks under the current winner', () => {
  const s = stateWith([['H3', 'H9', 'H12', 'D4'], [], [], []], { trick: [{ seat: 3, card: 'H10' }] });
  s.bids = [0, 3, 3, 3];
  assert.equal(choosePlay(s, 0), 'H9');
});

test('AI takes a trick with the cheapest winner in last seat when it needs tricks', () => {
  const s = stateWith([['H3', 'H11', 'H14', 'D4'], ['H2'], ['H5'], ['H8']], {
    trick: [{ seat: 1, card: 'H6' }, { seat: 2, card: 'H4' }, { seat: 3, card: 'H10' }],
  });
  assert.equal(choosePlay(s, 0), 'H11');
});

test('full AI games complete with legal play and consistent scores', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { state } = playGame(seed);
    assert.equal(state.phase, 'gameOver');
    const sum = [0, 0];
    for (const h of state.history) for (const t of [0, 1]) sum[t] += h.teams[t].points;
    assert.deepEqual(sum, state.scores);
    assert.ok(Math.max(...state.scores) >= state.options.target);
  }
});

test('look-ahead AI plays legal cards, is repeatable, and falls back on hand-built positions', () => {
  const { state } = playGame(3, { searchTeam: 0, maxHands: 2 });
  assert.equal(state.history.length, 2);

  const s = newGame({}, mulberry32(11));
  while (s.phase === 'bidding') applyBid(s, s.turn, chooseBid(s, s.turn));
  const first = choosePlaySearch(s, s.turn);
  assert.ok(legalPlays(s, s.turn).includes(first));
  assert.equal(choosePlaySearch(s, s.turn), first);

  const built = stateWith([['H3', 'H11', 'H14', 'D4'], ['H2'], ['H5'], ['H8']], {
    trick: [{ seat: 1, card: 'H6' }, { seat: 2, card: 'H4' }, { seat: 3, card: 'H10' }],
  });
  assert.equal(choosePlaySearch(built, 0), 'H11');
});

test('simulated bidding returns a legal bid, is repeatable, and explains itself', () => {
  const s = newGame({}, mulberry32(21));
  const seat = s.turn;
  const info = {};
  const bid = chooseBidSearch(s, seat, { samples: 8, maxSamples: 8 }, undefined, info);
  assert.ok(Number.isInteger(bid) && bid >= 0 && bid <= 13);
  assert.equal(chooseBidSearch(s, seat, { samples: 8, maxSamples: 8 }), bid);
  assert.equal(info.bidSearch.chosen, bid);
  assert.ok(info.bidSearch.candidates.some((c) => c.bid === info.bidSearch.ruleBid));
});

test('simulated bidding keeps a nil on a hand that cannot take a trick', () => {
  const s = newGame({}, mulberry32(9));
  s.dealer = 3;
  startHand(s, mulberry32(10));
  s.hands[0] = ['S2', 'S4', 'H3', 'H5', 'H7', 'C2', 'C6', 'C8', 'D2', 'D4', 'D7', 'D9', 'H9'];
  assert.equal(chooseBidSearch(s, 0, { samples: 16, maxSamples: 16 }), 0);
});
