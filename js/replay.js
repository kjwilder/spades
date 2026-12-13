// Deal replay: turns a recorded deal into a step-by-step timeline of engine states, and
// recomputes what the computer players would have chosen at each step.
// No DOM access, so it runs in the browser review page and in Node tests.
//
// A deal record (format "spades-deal") holds the dealt hands, the bids and plays in order,
// and the scores and bags before the hand. Because the computer players are deterministic,
// every AI decision in a record can be recomputed from the position it was made in.

import {
  DEFAULT_OPTIONS, applyBid, applyPlay, collectTrick, nextSeat, sortHand, dealtHand, makeDeck,
} from './engine.js';
import { chooseBidSearch, chooseBlindNil, choosePlay, choosePlaySearch } from './ai.js';

const clone = (x) => JSON.parse(JSON.stringify(x));

// Checks and fills in a deal record. Accepts a "spades-deal" record, or anything with
// dealer, hands, bids and plays. Throws an Error that says what is wrong.
export function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Not a deal record');
  const r = raw;
  let hands = r.hands;
  let dealer = r.dealer;
  if (!Array.isArray(hands) && typeof r.dealId === 'string') ({ hands, dealer } = decodeDealId(r.dealId));
  if (!Array.isArray(hands) || hands.length !== 4) throw new Error('Record needs four hands');
  if (!Number.isInteger(dealer) || dealer < 0 || dealer > 3) throw new Error('Record has no valid dealer');
  const deck = new Set(makeDeck());
  const seen = new Set();
  hands.forEach((h, seat) => {
    if (!Array.isArray(h) || h.length !== 13) throw new Error(`Hand ${seat} does not have 13 cards`);
    for (const c of h) {
      if (!deck.has(c)) throw new Error(`Unknown card ${c}`);
      if (seen.has(c)) throw new Error(`Card ${c} appears twice`);
      seen.add(c);
    }
  });
  const bids = (r.bids || []).map((b) => ({ ...b, blind: !!b.blind }));
  const plays = (r.plays || []).map((p) => ({ ...p }));
  return {
    ...r,
    format: 'spades-deal',
    dealer,
    handNo: r.handNo ?? 1,
    options: { ...DEFAULT_OPTIONS, ...(r.options || {}) },
    scoresBefore: r.scoresBefore || [0, 0],
    bagsBefore: r.bagsBefore || [0, 0],
    hands: hands.map((h) => h.slice()),
    bids,
    plays,
  };
}

// Decodes a deal ID: the dealer's initial (S, W, N or E), a dash, then 26 hex digits.
// Each hex digit holds the seats (0-3, high bits first) of two cards in deck order
// S2..SA, H2..HA, C2..CA, D2..DA. Returns {dealer, hands}.
export function decodeDealId(id) {
  const m = /^([SWNE])-([0-9a-f]{26})$/i.exec(String(id).trim());
  if (!m) throw new Error(`Not a deal ID: ${id}`);
  const dealer = 'SWNE'.indexOf(m[1].toUpperCase());
  const hands = [[], [], [], []];
  makeDeck().forEach((card, i) => {
    const digit = parseInt(m[2][i >> 1], 16);
    hands[i % 2 ? digit & 3 : digit >> 2].push(card);
  });
  return { dealer, hands };
}

// Finds deal records in any loaded JSON: a single record, an exported game
// ({format: "spades-game", deals: [...]}), an array of records, or a saved game state
// that keeps records somewhere inside it. Returns an array (possibly empty).
export function findRecords(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 4) return [];
  if (data.format === 'spades-deal') return [data];
  if (Array.isArray(data)) return data.flatMap((d) => findRecords(d, depth + 1));
  return Object.values(data).flatMap((v) => findRecords(v, depth + 1));
}

// Builds a record for the hand in a saved game state (the game's localStorage save), so the
// hand in progress or just finished can be reviewed even if no record was kept.
export function recordFromState(state) {
  if (!state || !Array.isArray(state.hands) || !Array.isArray(state.played)) {
    throw new Error('No hand found in the saved game');
  }
  const finished = state.phase === 'handEnd' || state.phase === 'gameOver';
  const result = finished ? state.lastResult : null;
  const prev = state.history?.[state.history.length - (finished ? 2 : 1)];
  const scoresBefore = result
    ? [0, 1].map((t) => state.scores[t] - result.teams[t].points)
    : state.scores.slice();
  const bagsBefore = result ? [0, 1].map((t) => prev?.teams[t].totalBags ?? 0) : state.bags.slice();
  const bids = [];
  for (let i = 1; i <= 4; i++) {
    const seat = (state.dealer + i) % 4;
    if (state.bids[seat] === null) break;
    bids.push({ seat, bid: state.bids[seat], blind: !!state.blind[seat], by: seat === 0 ? 'human' : 'ai' });
  }
  return normalizeRecord({
    format: 'spades-deal',
    version: 1,
    seed: state.seed ?? null,
    dealId: state.dealId ?? null,
    handNo: state.handNo,
    dealer: state.dealer,
    options: state.options,
    scoresBefore,
    bagsBefore,
    hands: [0, 1, 2, 3].map((s) => sortHand(dealtHand(state, s))),
    bids,
    plays: state.played.map((p) => ({ seat: p.seat, card: p.card, trick: p.trickNo, pos: p.pos, by: p.seat === 0 ? 'human' : 'ai' })),
    result,
    complete: finished,
  });
}

// The engine state at the start of the recorded hand, before any bid.
export function initialState(record) {
  const state = {
    version: 1,
    options: clone(record.options),
    scores: record.scoresBefore.slice(),
    bags: record.bagsBefore.slice(),
    dealer: record.dealer,
    handNo: record.handNo,
    history: [],
    winner: null,
    hands: record.hands.map((h) => sortHand(h)),
    bids: [null, null, null, null],
    blind: [false, false, false, false],
    tricks: [0, 0, 0, 0],
    turn: nextSeat(record.dealer),
    leader: nextSeat(record.dealer),
    trick: [],
    trickWinner: null,
    spadesBroken: false,
    played: [],
    completedTricks: [],
    lastResult: null,
    phase: 'bidding',
  };
  return state;
}

// Replays a record into a list of steps. Step 0 is the deal; each later step is one bid or
// one card. Each step has:
//   kind: 'deal' | 'bid' | 'play'
//   seat, bid, blind, card, by, ai: what happened (from the record)
//   before: the engine state just before the action (what the player saw; null for the deal)
//   after: the engine state just after it. After the fourth card of a trick, `after` shows
//          the full trick (phase 'trickEnd'); the next step starts from the collected state.
//   trickNo: the trick a play belongs to (0-12)
// If the record has an illegal action, replay stops there and `error` says why.
export function buildTimeline(rawRecord) {
  const record = normalizeRecord(rawRecord);
  let state = initialState(record);
  const steps = [{ kind: 'deal', before: null, after: clone(state) }];
  let error = null;

  for (const b of record.bids) {
    if (state.turn !== b.seat) {
      error = `Bid ${steps.length}: expected seat ${state.turn} to bid, but the record has seat ${b.seat}`;
      break;
    }
    const before = clone(state);
    try {
      applyBid(state, b.seat, b.bid, b.blind);
    } catch (e) {
      error = `Bid ${steps.length}: ${e.message}`;
      break;
    }
    steps.push({ kind: 'bid', seat: b.seat, bid: b.bid, blind: b.blind, by: b.by, ai: b.ai, before, after: clone(state) });
  }

  if (!error) {
    for (const p of record.plays) {
      if (state.phase === 'trickEnd') collectTrick(state);
      if (state.phase !== 'playing') {
        error = `Play ${p.card}: the hand is not in play (${state.phase})`;
        break;
      }
      const before = clone(state);
      const trickNo = state.completedTricks.length;
      try {
        applyPlay(state, p.seat, p.card);
      } catch (e) {
        error = `Trick ${trickNo + 1}: ${e.message}`;
        break;
      }
      steps.push({ kind: 'play', seat: p.seat, card: p.card, by: p.by, ai: p.ai, trickNo, before, after: clone(state) });
    }
  }

  // Score a finished hand so the last step shows the result.
  let final = null;
  if (!error && state.phase === 'trickEnd' && state.completedTricks.length === 12) {
    collectTrick(state);
    final = clone(state);
  }
  return { record, steps, error, final, complete: !!final };
}

// What the computer would choose in the position `before` for the player whose turn it is.
// For a bid: {kind: 'bid', bid, blind}. For a play: {kind: 'play', card, ruleCard} where
// ruleCard is the rule-based player's pick before the look-ahead search checks it.
// The search is seeded from the position, so this matches what the game's AI did.
export function aiChoice(before) {
  if (!before) return null;
  const s = clone(before);
  const seat = s.turn;
  if (s.phase === 'bidding') {
    const blind = chooseBlindNil(s, seat);
    return { kind: 'bid', seat, bid: blind ? 0 : chooseBidSearch(s, seat), blind };
  }
  if (s.phase === 'playing') {
    const ruleCard = choosePlay(clone(before), seat);
    const card = choosePlaySearch(clone(before), seat);
    return { kind: 'play', seat, card, ruleCard };
  }
  return null;
}

// Compares every recorded action with what the AI chooses in that position.
// Returns [{index, seat, by, actual, ai}] for the steps where they differ.
// For a computer seat a difference means the AI code has changed since the deal was played
// (or the record was edited); for your seat it shows where you disagreed with the AI.
export function compareWithAi(timeline) {
  const diffs = [];
  timeline.steps.forEach((step, index) => {
    if (step.kind === 'deal') return;
    const ai = aiChoice(step.before);
    if (!ai) return;
    const same = step.kind === 'bid'
      ? ai.bid === step.bid && ai.blind === step.blind
      : ai.card === step.card;
    if (!same) diffs.push({ index, seat: step.seat, by: step.by, actual: step.kind === 'bid' ? step.bid : step.card, ai });
  });
  return diffs;
}

// Fills in the missing bids and plays of a record with the computer's choices for every
// seat, yours included, so a deal can be played out from any point (or from just a deal ID).
// Returns a new record; added actions are marked by: 'ai-replay'.
export function completeWithAi(rawRecord, uptoStep = Infinity) {
  const record = normalizeRecord(rawRecord);
  const timeline = buildTimeline(record);
  if (timeline.error) throw new Error(timeline.error);
  const keep = Math.min(uptoStep, timeline.steps.length - 1);
  const out = { ...record, bids: [], plays: [], result: null, complete: false };
  for (const step of timeline.steps.slice(1, keep + 1)) {
    if (step.kind === 'bid') out.bids.push(record.bids[out.bids.length]);
    else out.plays.push(record.plays[out.plays.length]);
  }
  const state = clone(timeline.steps[keep].after);
  while (state.phase === 'bidding' || state.phase === 'playing' || state.phase === 'trickEnd') {
    if (state.phase === 'trickEnd') { collectTrick(state); continue; }
    const seat = state.turn;
    const ai = aiChoice(state);
    if (ai.kind === 'bid') {
      applyBid(state, seat, ai.bid, ai.blind);
      out.bids.push({ seat, bid: ai.bid, blind: ai.blind, by: 'ai-replay' });
    } else {
      const trick = state.completedTricks.length, pos = state.trick.length;
      applyPlay(state, seat, ai.card);
      out.plays.push({ seat, card: ai.card, trick, pos, by: 'ai-replay' });
    }
  }
  out.result = state.lastResult;
  out.complete = true;
  return out;
}
