import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, makeDeck } from '../js/engine.js';
import {
  normalizeRecord, buildTimeline, recordFromState, completeWithAi, compareWithAi, decodeDealId,
  findRecords, aiChoice,
} from '../js/replay.js';
import { mulberry32 } from './sim.js';

// A deal ID that encodes the given hands (inverse of decodeDealId), for tests.
function encode(hands, dealer) {
  const seatOf = {};
  hands.forEach((h, s) => h.forEach((c) => { seatOf[c] = s; }));
  const deck = makeDeck();
  let hex = '';
  for (let i = 0; i < 52; i += 2) hex += ((seatOf[deck[i]] << 2) | seatOf[deck[i + 1]]).toString(16);
  return 'SWNE'[dealer] + '-' + hex;
}

const game = newGame({}, mulberry32(7));
const dealOnly = { dealer: game.dealer, hands: game.hands.map((h) => h.slice()) };
const full = completeWithAi(dealOnly);

test('completeWithAi plays a whole hand from a deal', () => {
  assert.equal(full.bids.length, 4);
  assert.equal(full.plays.length, 52);
  assert.ok(full.complete);
  assert.equal(full.result.tricks.reduce((a, b) => a + b, 0), 13);
});

test('buildTimeline replays a full record and scores it', () => {
  const tl = buildTimeline(full);
  assert.equal(tl.error, null);
  assert.equal(tl.steps.length, 1 + 4 + 52);
  assert.ok(tl.complete);
  assert.deepEqual(tl.final.lastResult.tricks, full.result.tricks);
  // The first bid comes from the seat left of the dealer.
  assert.equal(tl.steps[1].seat, (full.dealer + 1) % 4);
  // Before the 5th card the previous trick has been collected.
  assert.equal(tl.steps[9].before.trick.length, 0);
  assert.equal(tl.steps[8].after.phase, 'trickEnd');
});

test('the AI is deterministic: recomputing every decision matches the record', () => {
  assert.deepEqual(compareWithAi(buildTimeline(full)), []);
});

test('aiChoice reports the rule-based card alongside the search pick', () => {
  const tl = buildTimeline(full);
  const c = aiChoice(tl.steps[5].before);
  assert.equal(c.kind, 'play');
  assert.ok(tl.steps[5].before.hands[c.seat].includes(c.ruleCard));
});

test('an illegal play stops the replay with a message', () => {
  const bad = structuredClone(full);
  // Swap the first two plays' cards so a seat plays a card it does not hold.
  [bad.plays[0].card, bad.plays[1].card] = [bad.plays[1].card, bad.plays[0].card];
  const tl = buildTimeline(bad);
  assert.match(tl.error, /Trick 1/);
  assert.equal(tl.steps.length, 5);
});

test('normalizeRecord rejects broken hands', () => {
  const r = structuredClone(dealOnly);
  r.hands[0][0] = r.hands[1][0];
  assert.throws(() => normalizeRecord(r), /appears twice/);
});

test('deal IDs decode to the hands they encode', () => {
  const id = encode(dealOnly.hands, dealOnly.dealer);
  const d = decodeDealId(id);
  assert.equal(d.dealer, dealOnly.dealer);
  d.hands.forEach((h, s) => assert.deepEqual(new Set(h), new Set(dealOnly.hands[s])));
  const fromId = completeWithAi({ dealId: id });
  assert.deepEqual(fromId.plays, full.plays);
});

test('completeWithAi can branch from a point in the record', () => {
  const branched = completeWithAi(full, 20);
  assert.deepEqual(branched.plays.slice(0, 16), full.plays.slice(0, 16));
  assert.equal(branched.plays.length, 52);
});

test('recordFromState rebuilds the hand from a saved game, mid-hand and finished', () => {
  const tl = buildTimeline(full);
  const mid = { ...tl.steps[30].after, history: [] };
  const rec = recordFromState(mid);
  assert.equal(rec.plays.length, 26);
  assert.deepEqual(rec.hands.map((h) => new Set(h)), full.hands.map((h) => new Set(h)));
  assert.equal(buildTimeline(rec).error, null);

  const done = { ...tl.final, scores: [55, 20], history: [tl.final.lastResult] };
  done.scores = [0, 1].map((t) => tl.final.lastResult.teams[t].points + 10);
  const rec2 = recordFromState(done);
  assert.deepEqual(rec2.scoresBefore, [10, 10]);
  assert.equal(rec2.plays.length, 52);
});

test('findRecords finds deals inside exported games', () => {
  const r = { ...full, format: 'spades-deal' };
  assert.equal(findRecords({ format: 'spades-game', deals: [r, r] }).length, 2);
  assert.equal(findRecords(r).length, 1);
});
