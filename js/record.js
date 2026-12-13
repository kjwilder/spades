// Deal records: every bid and card of a hand, with the computer players' reasoning, in a
// form that can be exported as JSON or readable text for review and analysis.
//
// The bids, plays and tricks themselves come from the game state, so a record can always be
// rebuilt for the hand in progress. Only the extras that the state doesn't keep (who made each
// decision and why) are collected as the hand is played, in state.notes. When a hand ends its
// record is frozen into state.deals.

import {
  SUIT_SYMBOL, SUITS, SEAT_NAMES, TEAM_NAMES, suitOf, rankLabel, sortHand, dealtHand, nilValueOf,
} from './engine.js';

export const RECORD_FORMAT = 'spades-deal';
export const GAME_FORMAT = 'spades-game';
const SEAT_FULL = ['You (South)', 'West', 'North (partner)', 'East'];

// Annotations for the hand in progress: { handNo, bids: {seat: note}, plays: [note per card] }.
function notes(state) {
  if (!state.notes || state.notes.handNo !== state.handNo) {
    state.notes = { handNo: state.handNo, bids: {}, plays: [], scoresBefore: state.scores.slice(), bagsBefore: state.bags.slice() };
  }
  return state.notes;
}

// Call right after applyBid. `by` is 'human' or 'ai'; `ai` is the reasoning object, if any.
export function noteBid(state, seat, by, ai = null) {
  notes(state).bids[seat] = ai ? { by, ai } : { by };
}

// Call right after applyPlay.
export function notePlay(state, by, ai = null) {
  const n = notes(state);
  n.plays[state.played.length - 1] = ai ? { by, ai } : { by };
}

// Builds the record for the current hand from the game state and the notes collected so far.
export function currentRecord(state) {
  const n = state.notes && state.notes.handNo === state.handNo ? state.notes : null;
  const first = (state.dealer + 1) % 4;
  const bids = [];
  for (let i = 0; i < 4; i++) {
    const seat = (first + i) % 4;
    if (state.bids[seat] === null) break;
    bids.push({ seat, bid: state.bids[seat], blind: state.blind[seat], ...(n?.bids[seat] || {}) });
  }
  const plays = state.played.map((p, i) => ({
    seat: p.seat, card: p.card, trick: p.trickNo, pos: p.pos, ...(n?.plays[i] || {}),
  }));
  const complete = state.phase === 'handEnd' || state.phase === 'gameOver';
  return {
    format: RECORD_FORMAT,
    version: 1,
    seed: state.seed ?? null,
    dealId: state.dealId ?? null,
    handNo: state.handNo,
    dealer: state.dealer,
    options: { ...state.options, nilValue: nilValueOf(state.options) },
    scoresBefore: n ? n.scoresBefore : complete ? state.lastResult.teams.map((t, i) => state.scores[i] - t.points) : state.scores.slice(),
    bagsBefore: n ? n.bagsBefore : null,
    seats: SEAT_NAMES.slice(),
    hands: [0, 1, 2, 3].map((s) => sortHand(dealtHand(state, s))),
    bids,
    plays,
    tricks: state.completedTricks.map((t) => ({ leader: t.leader, cards: t.cards.slice(), winner: t.winner })),
    result: complete ? state.lastResult : null,
    complete,
  };
}

// Call once a hand has been scored: stores its record with the game's other deals.
export function archiveHand(state) {
  if (!state.deals) state.deals = [];
  if (state.deals.some((d) => d.handNo === state.handNo)) return;
  state.deals.push(currentRecord(state));
}

// All records for the game: finished hands, plus the hand in progress if it has started.
export function allRecords(state) {
  const done = state.deals || [];
  const inProgress = !done.some((d) => d.handNo === state.handNo);
  return inProgress ? [...done, currentRecord(state)] : done.slice();
}

export function gameExport(state) {
  return {
    format: GAME_FORMAT,
    version: 1,
    seed: state.seed ?? null,
    options: state.options,
    exported: new Date().toISOString(),
    scores: state.scores.slice(),
    deals: allRecords(state),
  };
}

// ---------------------------------------------------------------------------
// Readable text
// ---------------------------------------------------------------------------

const cardStr = (c) => rankLabel(c) + SUIT_SYMBOL[suitOf(c)];

function handStr(hand) {
  return SUITS.map((s) => {
    const cards = hand.filter((c) => suitOf(c) === s).reverse().map(rankLabel);
    return `${SUIT_SYMBOL[s]} ${cards.length ? cards.join(' ') : '—'}`;
  }).join('   ');
}

const bidStr = (b) => (b.bid === 0 ? (b.blind ? 'blind nil' : 'nil') : String(b.bid));

function bidReason(ai) {
  if (!ai) return '';
  const parts = [];
  if (ai.estimate !== undefined) parts.push(`estimate ${ai.estimate}`);
  if (ai.adjusted !== undefined && ai.adjusted !== ai.estimate) parts.push(`adjusted ${ai.adjusted}`);
  if (ai.nilDanger !== undefined) parts.push(`nil danger ${ai.nilDanger}${ai.nilLimit !== undefined ? ` (limit ${ai.nilLimit})` : ''}`);
  if (ai.reason) parts.push(ai.reason);
  if (ai.bidSearch) {
    const list = ai.bidSearch.candidates.map((c) => `${c.bid === 0 ? 'nil' : c.bid} ${c.avg > 0 ? '+' : ''}${c.avg}`).join(', ');
    parts.push(`simulated ${ai.bidSearch.samples} deals: ${list}`);
  }
  if (ai.suggested !== undefined) parts.push(`computer would bid ${ai.suggested === 0 ? 'nil' : ai.suggested}`);
  return parts.join('; ');
}

function playReason(p) {
  const ai = p.ai;
  if (!ai) return '';
  const parts = [];
  if (ai.suggested) parts.push(`computer would play ${cardStr(ai.suggested)}`);
  if (ai.mode) parts.push(ai.mode === 'attack nil' && ai.nilSeat !== undefined ? `attack ${SEAT_NAMES[ai.nilSeat]}'s nil` : ai.mode);
  if (ai.want && ai.mode !== 'only legal card') parts.push(`team wants to ${ai.want}, needs ${ai.need}, opponents need ${ai.oppNeed}`);
  if (ai.ruleCard && ai.ruleCard !== (ai.suggested || p.card)) parts.push(`rules chose ${cardStr(ai.ruleCard)}`);
  if (ai.search) {
    const list = ai.search.candidates
      .map((c) => `${cardStr(c.card)} ${c.avg > 0 ? '+' : ''}${c.avg}${typeof c.se === 'number' ? ` ±${c.se}` : ''}`).join(', ');
    parts.push(`search over ${ai.search.samples} deals${ai.search.exact ? ' (solved exactly)' : ''}: ${list}${ai.search.overrodeRule ? ' (overrode the rules)' : ''}`);
  }
  return parts.join('; ');
}

export function recordToText(r) {
  const name = (s) => SEAT_NAMES[s];
  const lines = [];
  lines.push(`Spades deal record: hand ${r.handNo}${r.complete ? '' : ' (in progress)'}`);
  if (r.seed !== null || r.dealId !== null) lines.push(`Seed: ${r.seed ?? 'none'}   Deal ID: ${r.dealId ?? 'none'}`);
  lines.push(`Dealer: ${name(r.dealer)}. Game to ${r.options.target}, nil worth ${r.options.nilValue}, blind nil ${r.options.blindNil ? 'allowed' : 'off'}.`);
  const bags = r.bagsBefore ? r.bagsBefore : null;
  lines.push(`Score before the hand: ${TEAM_NAMES[0]} ${r.scoresBefore[0]}${bags ? ` (${bags[0]} bags)` : ''}, ${TEAM_NAMES[1]} ${r.scoresBefore[1]}${bags ? ` (${bags[1]} bags)` : ''}.`);
  lines.push('Seats clockwise: South (you), West, North (partner), East. Cards: S=♠ H=♥ C=♣ D=♦.');
  lines.push('');
  lines.push('Hands as dealt:');
  for (const s of [2, 1, 3, 0]) lines.push(`  ${SEAT_FULL[s].padEnd(16)} ${handStr(r.hands[s])}`);
  lines.push('');
  lines.push('Bidding:');
  for (const b of r.bids) {
    const why = bidReason(b.ai);
    lines.push(`  ${name(b.seat).padEnd(5)} ${bidStr(b).padEnd(9)}${b.by === 'human' ? ' [human]' : ''}${why ? `  (${why})` : ''}`);
  }
  if (r.plays.length) {
    lines.push('');
    lines.push('Play:');
    for (let t = 0; t <= r.plays[r.plays.length - 1].trick; t++) {
      const cards = r.plays.filter((p) => p.trick === t);
      const done = r.tricks[t];
      const summary = cards.map((p) => `${name(p.seat)} ${cardStr(p.card)}`).join(', ');
      lines.push(`  Trick ${t + 1}: ${summary}${done ? `  → ${name(done.winner)} wins` : ''}`);
      for (const p of cards) {
        const why = playReason(p);
        if (why || p.by === 'human') lines.push(`      ${name(p.seat)} ${cardStr(p.card)}${p.by === 'human' ? ' [human]' : ''}${why ? `: ${why}` : ''}`);
      }
    }
  }
  if (r.result) {
    lines.push('');
    lines.push('Result:');
    for (const t of [0, 1]) {
      const team = r.result.teams[t];
      const seats = [t, t + 2];
      const won = seats.map((s) => `${name(s)} ${r.result.tricks[s]}`).join(', ');
      const parts = [];
      if (team.contract) parts.push(team.made ? `made ${team.contract} (${team.contractPoints > 0 ? '+' : ''}${team.contractPoints})` : `set on ${team.contract} (${team.contractPoints})`);
      for (const nl of team.nils) parts.push(`${name(nl.seat)} ${nl.blind ? 'blind nil' : 'nil'} ${nl.made ? 'made' : 'failed'} (${nl.points > 0 ? '+' : ''}${nl.points})`);
      if (team.bagsAdded) parts.push(`${team.bagsAdded} bags`);
      if (team.bagPenalty) parts.push(`bag penalty -${team.bagPenalty}`);
      lines.push(`  ${TEAM_NAMES[t]}: tricks ${won}; ${parts.join(', ') || 'no score'}; hand ${team.points > 0 ? '+' : ''}${team.points}, total ${r.result.scores[t]}`);
    }
  }
  return lines.join('\n');
}

export function gameToText(g) {
  return g.deals.map(recordToText).join('\n\n' + '-'.repeat(60) + '\n\n');
}
