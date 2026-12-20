import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, applyBid, applyPlay, collectTrick, nextHand } from '../js/engine.js';
import { chooseBid, choosePlay, choosePlaySearch, DEFAULT_PARAMS } from '../js/ai.js';
import { noteBid, notePlay, archiveHand, currentRecord, allRecords, gameExport, recordToText } from '../js/record.js';
import { mulberry32 } from './sim.js';

// Plays one hand the way the UI does, noting every decision. Seat 0 plays the rule-based card
// as a stand-in for the human.
function playHand(state) {
  while (state.phase === 'bidding') {
    const seat = state.turn;
    const info = {};
    const bid = chooseBid(state, seat, DEFAULT_PARAMS, info);
    applyBid(state, seat, bid);
    noteBid(state, seat, seat === 0 ? 'human' : 'ai', seat === 0 ? { suggested: bid, ...info } : info);
  }
  while (state.phase === 'playing' || state.phase === 'trickEnd') {
    if (state.phase === 'trickEnd') { collectTrick(state); continue; }
    const seat = state.turn;
    const explain = {};
    if (seat === 0) {
      const suggested = choosePlaySearch(state, 0, { explain, samples: 4 });
      applyPlay(state, 0, choosePlay(state, 0));
      notePlay(state, 'human', { suggested, ...explain });
    } else {
      applyPlay(state, seat, choosePlaySearch(state, seat, { explain, samples: 4 }));
      notePlay(state, 'ai', explain);
    }
  }
  archiveHand(state);
}

test('a played hand produces a complete record with reasoning', () => {
  const state = newGame({}, mulberry32(7));
  const dealt = state.hands.map((h) => h.slice());
  playHand(state);
  const [r] = allRecords(state);
  assert.equal(r.format, 'spades-deal');
  assert.equal(r.complete, true);
  assert.deepEqual(r.hands, dealt);
  assert.equal(r.bids.length, 4);
  assert.equal(r.bids[0].seat, (state.dealer + 1) % 4);
  assert.equal(r.plays.length, 52);
  assert.equal(r.tricks.length, 13);
  assert.deepEqual(r.plays.slice(0, 4).map((p) => p.card), r.tricks[0].cards.map((c) => c.card));
  for (const b of r.bids) assert.equal(typeof b.ai.estimate, 'number');
  for (const p of r.plays) {
    assert.ok(p.by === 'human' || p.by === 'ai');
    assert.ok(p.ai.mode, `play ${p.card} has a mode`);
    if (p.by === 'human') assert.ok(p.ai.suggested);
    if (p.ai.search) assert.ok(p.ai.search.candidates.some((c) => c.card === (p.ai.suggested || p.card)));
  }
  assert.deepEqual(r.scoresBefore, [0, 0]);
  assert.deepEqual(r.result.scores, state.scores);
  // Plain JSON: survives a round trip unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  const text = recordToText(r);
  assert.match(text, /Hands as dealt/);
  assert.match(text, /Trick 13/);
  assert.match(text, /Result:/);
});

test('records accumulate across hands, plus the hand in progress', () => {
  const rng = mulberry32(11);
  const state = newGame({}, rng);
  playHand(state);
  archiveHand(state); // archiving twice keeps one copy
  nextHand(state, rng);
  const bidder = state.turn;
  applyBid(state, bidder, 3);
  noteBid(state, bidder, 'ai', { reason: 'test' });
  const recs = allRecords(state);
  assert.equal(recs.length, 2);
  assert.equal(recs[1].complete, false);
  assert.equal(recs[1].bids.length, 1);
  assert.equal(recs[1].bids[0].ai.reason, 'test');
  assert.deepEqual(recs[1].scoresBefore, recs[0].result.scores);
  assert.deepEqual(gameExport(state).deals.map((d) => d.handNo), [1, 2]);
  assert.match(recordToText(currentRecord(state)), /in progress/);
});

test('the record and result views show every trick and each team score', async () => {
  const { recordHtml, resultHtml } = await import('../js/record-view.js');
  const state = newGame({}, mulberry32(7));
  playHand(state);
  const [r] = allRecords(state);
  const html = recordHtml(r);
  assert.equal(html.match(/<details class="rv-trick">/g).length, 13);
  assert.equal(html.match(/class="rv-bid"/g).length, 4);
  for (const t of [0, 1]) assert.match(resultHtml(r.result), new RegExp(`<b>${r.result.scores[t]}</b>`));
  // Reasoning from the notes is escaped, not injected.
  r.bids[0].ai.reason = '<img src=x>';
  assert.doesNotMatch(recordHtml(r), /<img/);
});
