import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, nextHand, applyBid, applyPlay, collectTrick, encodeDeal, decodeDeal,
  dealIdFor, firstDealer, randomSeed, normalizeSeed, seededRng, makeDeck, sortHand,
} from '../js/engine.js';
import { chooseBid, choosePlay } from '../js/ai.js';

// Plays the current hand to the end with the rule-based AI in every seat.
function playOutHand(state) {
  while (state.phase === 'bidding') applyBid(state, state.turn, chooseBid(state, state.turn));
  while (state.phase === 'playing' || state.phase === 'trickEnd') {
    if (state.phase === 'trickEnd') collectTrick(state);
    else applyPlay(state, state.turn, choosePlay(state, state.turn));
  }
}

test('deal IDs round-trip and spell out who holds each card', () => {
  const s = newGame({}, 'round-trip');
  assert.match(s.dealId, /^[SWNE]-[0-9a-f]{26}$/);
  const d = decodeDeal(s.dealId);
  assert.equal(d.dealer, s.dealer);
  assert.deepEqual(d.hands, s.hands);
  assert.equal(encodeDeal(d.hands, d.dealer), s.dealId);
  // Lowercase dealer and a missing dash are accepted too.
  assert.deepEqual(decodeDeal(s.dealId.toLowerCase().replace('-', '')), d);
});

test('a hand-built deal encodes as documented', () => {
  const deck = makeDeck(); // spades, hearts, clubs, diamonds
  const hands = [0, 1, 2, 3].map((i) => deck.slice(i * 13, i * 13 + 13));
  // Cards 0-12 to seat 0, 13-25 to seat 1, ...: hex digits pair cards 2i and 2i+1.
  const id = encodeDeal(hands, 2);
  assert.equal(id, 'N-0000001555555aaaaaabffffff');
  assert.deepEqual(decodeDeal(id).hands, hands.map((h) => sortHand(h)));
});

test('invalid deal IDs are rejected', () => {
  assert.equal(decodeDeal('X-0000001555555aaaaaabffffff'), null);
  assert.equal(decodeDeal('N-0000001555555aaaaaabfffff'), null); // too short
  assert.equal(decodeDeal('N-00000000000000000000000000'), null); // all to South
  assert.equal(decodeDeal(null), null);
  assert.throws(() => newGame({}, 'x', { deal: 'nonsense' }));
  assert.throws(() => encodeDeal([[], [], [], []], 0));
});

test('the same seed gives the same sequence of deals', () => {
  const a = newGame({}, 'repeat-me');
  const b = newGame({}, 'repeat-me');
  const ids = [[], []];
  for (const [i, s] of [a, b].entries()) {
    for (let h = 0; h < 4; h++) {
      ids[i].push(s.dealId);
      assert.equal(s.dealId, dealIdFor('repeat-me', s.handNo));
      playOutHand(s);
      if (s.phase === 'handEnd') nextHand(s);
    }
  }
  assert.deepEqual(ids[0], ids[1]);
  assert.equal(new Set(ids[0]).size, 4);
  // The dealer rotates clockwise from the seed's first dealer.
  const dealers = ids[0].map((id) => decodeDeal(id).dealer);
  const d0 = firstDealer('repeat-me');
  assert.deepEqual(dealers, [0, 1, 2, 3].map((n) => (d0 + n) % 4));
  assert.deepEqual(a.history.map((h) => h.dealId), ids[0].slice(0, a.history.length));
});

test('different seeds give different deals', () => {
  assert.notEqual(newGame({}, 'one').dealId, newGame({}, 'two').dealId);
});

test('hand n depends only on the seed and n, so a saved game deals the same next hand', () => {
  const s = newGame({}, 'resume');
  playOutHand(s);
  const copy = JSON.parse(JSON.stringify(s));
  nextHand(s);
  nextHand(copy);
  assert.equal(copy.dealId, s.dealId);
  assert.equal(s.dealId, dealIdFor('resume', 2));
});

test('a game started from a deal ID plays that deal first, then follows the seed', () => {
  const id = dealIdFor('source', 3);
  const s = newGame({}, 'after', { deal: id });
  assert.equal(s.dealId, id);
  assert.equal(s.startDeal, id);
  assert.equal(s.dealer, decodeDeal(id).dealer);
  assert.equal(s.seed, 'after');
  playOutHand(s);
  nextHand(s);
  assert.equal(s.dealId, dealIdFor('after', 2).replace(/^./, 'SWNE'[(decodeDeal(id).dealer + 1) % 4]));
  // A deal ID written without the dash is stored in canonical form.
  assert.equal(newGame({}, 'x', { deal: id.replace('-', '') }).startDeal, id);
});

test('seeded hands play out identically, AI decisions included', () => {
  const run = () => {
    const s = newGame({}, 'whole-hand');
    playOutHand(s);
    return s.completedTricks;
  };
  assert.deepEqual(run(), run());
});

test('games get a random seed when none is given; bad seeds are replaced', () => {
  const s = newGame();
  assert.match(s.seed, /^[a-z2-9]{8}$/);
  assert.notEqual(newGame().seed, s.seed);
  assert.match(randomSeed(), /^[a-z2-9]{8}$/);
  assert.equal(normalizeSeed(' abc-123_X '), 'abc-123_X');
  assert.equal(normalizeSeed('has space'), null);
  assert.equal(normalizeSeed(''), null);
  assert.equal(normalizeSeed('<script>'), null);
  assert.match(newGame({}, 'bad seed!').seed, /^[a-z2-9]{8}$/);
});

test('games started from an rng function still record deal IDs', () => {
  let x = 0.5;
  const s = newGame({}, () => (x = (x * 9301 + 0.49297) % 1));
  assert.equal(s.seed, null);
  assert.deepEqual(decodeDeal(s.dealId).hands, s.hands);
});

test('seededRng is deterministic and in [0, 1)', () => {
  const a = seededRng('abc'), b = seededRng('abc');
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
});
