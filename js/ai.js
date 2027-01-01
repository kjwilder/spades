// Computer player: bidding and card play.
//
// The AI only looks at public information (bids, tricks, cards already played) and its own
// hand. It counts cards and notices when a player shows out of a suit, but never peeks at
// other hands. Strategy follows the usual priorities: make your bid, set the opponents,
// then avoid bags; cover a partner's nil and attack an opponent's nil.

import {
  SUITS, makeDeck, suitOf, rankOf, teamOf, partnerOf, nextSeat,
  legalPlays, beats, currentWinner, canBlindNil, teamProgress, applyBid, applyPlay, collectTrick, seededRng,
  scoreTeam, gameWinner, nilValueOf, BAG_LIMIT, BAG_PENALTY,
} from './engine.js';

const bySuit = (hand) => {
  const out = { S: [], H: [], C: [], D: [] };
  for (const c of hand) out[suitOf(c)].push(c);
  for (const s of SUITS) out[s].sort((a, b) => rankOf(a) - rankOf(b));
  return out;
};
const lowest = (cards) => cards.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
const highest = (cards) => cards.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a));
const round2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : String(x));

// Tunable strategy parameters (tests/sim.js can compare variants).
export const DEFAULT_PARAMS = {
  bidRound: -0.1, // added to the trick estimate before rounding down
  nilLimit: 1.2, // highest nilDanger() accepted for a nil bid
  nilMaxEstimate: 2.3, // highest trick estimate accepted for a nil bid
  partnerDiscount: 1, // 0..1: how far to scale the estimate down behind a partner's above-average bid
  capVsNil: true, // keep the team contract at 12 or less against an opponent's nil
  attackNil: true, // play to set an opponent's nil
  ruffPastNil: 0.5, // attacking a nil, trump rather than discard once the team needs this share of the tricks left (Infinity: never)
  coverNil: true, // play to protect a partner's nil
  avoidBags: true, // duck tricks once the contract is safe
  trySet: true, // keep winning tricks when the opponents can be set
  scoreAware: true, // always try to set the opponents when making their bid would win them the game
  drawWhenAllNeeded: true, // lead trumps when the team needs every trick left
  bidToWin: true, // bid no more than the contract that wins the game if made
};

// ---------------------------------------------------------------------------
// Bidding
// ---------------------------------------------------------------------------

const AVERAGE_TRICKS = 13 / 4;

// Estimated tricks for a hand, as a fractional number. The weights are calibrated against
// simulated games (tests/sim.js) so the estimate matches the average tricks a hand takes;
// chooseBid's bidRound then sets how much safety margin the bid keeps below it.
// Jacks, tens and a third spade win more late tricks than face-card counting suggests.
export function estimateTricks(hand) {
  const suits = bySuit(hand);
  const spades = suits.S.map(rankOf);
  const n = spades.length;
  const hasS = (r) => spades.includes(r);
  let total = 0;

  // Spade honors, then one trick for every spade beyond the third.
  let spadeTricks = 0, honors = 0;
  if (hasS(14)) { spadeTricks += 1; honors++; }
  if (hasS(13)) {
    spadeTricks += hasS(14) ? 1 : n >= 3 ? 0.9 : n === 2 ? 0.6 : 0.2;
    honors++;
  }
  if (hasS(12)) {
    const above = (hasS(14) ? 1 : 0) + (hasS(13) ? 1 : 0);
    spadeTricks += above === 2 ? 1 : above === 1 && n >= 3 ? 0.7 : n >= 4 ? 0.6 : n === 3 ? 0.4 : 0.1;
    honors++;
  }
  if (hasS(11) && hasS(12) && hasS(13) && hasS(14)) spadeTricks += 1;
  else if (hasS(11)) spadeTricks += 0.3; // a jack of spades often wins once the honors are gone
  if (hasS(10)) spadeTricks += 0.2;
  if (n === 3) spadeTricks += 0.4; // three trumps outlast most opponents' spades
  spadeTricks += Math.max(0, n - 3) * 0.9;
  total += Math.min(spadeTricks, n);

  // Side-suit aces, kings and queens, discounted for long suits that get trumped.
  let ruffValue = 0;
  for (const s of ['H', 'C', 'D']) {
    const ranks = suits[s].map(rankOf);
    const len = ranks.length;
    const has = (r) => ranks.includes(r);
    if (has(14)) total += len <= 5 ? 0.9 : len === 6 ? 0.75 : 0.6;
    if (has(13)) {
      if (has(14)) total += len <= 4 ? 1 : len === 5 ? 0.8 : 0.4;
      else total += len === 1 ? 0.1 : len <= 4 ? 0.7 : len === 5 ? 0.5 : 0.2;
    }
    if (has(12)) {
      if (has(14) && has(13)) total += len <= 4 ? 0.8 : 0.3;
      else if ((has(14) || has(13)) && len >= 3 && len <= 4) total += 0.4;
      else if (len >= 3 && len <= 4) total += 0.2;
      total += 0.1;
    }
    if (has(11)) total += 0.15; // late tricks once the suit's honors have fallen
    if (has(10)) total += 0.07;
    ruffValue += len === 0 ? 1 : len === 1 ? 0.6 : len === 2 ? 0.3 : 0;
  }

  // Short side suits let low spades (within the first three) trump.
  const spareSpades = Math.max(0, Math.min(n, 3) - honors);
  total += Math.min(ruffValue, spareSpades * 0.9);
  return total;
}

// How likely a hand is to be forced to take a trick; lower is safer for nil.
// Each high card is dangerous unless protected by lower cards in the same suit.
export function nilDanger(hand) {
  const suits = bySuit(hand);
  const spades = suits.S.map(rankOf);
  if (spades.some((r) => r >= 12) || spades.length >= 5) return Infinity;
  let danger = 0;
  const decay = [1, 0.55, 0.3, 0.15, 0.1];
  spades.forEach((r, i) => {
    danger += Math.max(0, (r - 3) / 9) * (decay[i] ?? 0.1) * 1.3;
  });
  if (spades.length === 4) danger += 0.6;
  for (const s of ['H', 'C', 'D']) {
    suits[s].map(rankOf).forEach((r, i) => {
      danger += Math.max(0, (r - 7) / 7) * (decay[i] ?? 0.05);
    });
  }
  return danger;
}

// Blind nil is decided before looking at the cards, so it uses only the score.
export function chooseBlindNil(state, seat) {
  if (!canBlindNil(state, seat)) return false;
  const t = teamOf(seat);
  const deficit = state.scores[1 - t] - state.scores[t];
  // A long shot (it succeeds about a quarter of the time), so only when the game is nearly lost.
  const oppsNearWin = state.scores[1 - t] >= state.options.target - 70;
  return deficit >= 250 && oppsNearWin && state.bids[partnerOf(seat)] !== 0;
}

// Pass an object as `info` to receive the reasoning behind the bid (used for deal records).
export function chooseBid(state, seat, params = DEFAULT_PARAMS, info = null) {
  const hand = state.hands[seat];
  const t = teamOf(seat);
  const partner = partnerOf(seat);
  const partnerBid = state.bids[partner];
  const oppBids = [nextSeat(seat), partnerOf(nextSeat(seat))].map((s) => state.bids[s]);
  const known = state.bids.filter((b) => b !== null);
  const est = estimateTricks(hand);
  const note = (fields) => { if (info) Object.assign(info, fields); };
  note({ estimate: round2(est), nilDanger: round2(nilDanger(hand)) });

  // Nil: needs a safe hand; more attractive when partner is strong or we're behind.
  if (partnerBid !== 0) {
    let limit = params.nilLimit;
    if (partnerBid !== null && partnerBid >= 4) limit += 0.25;
    if (partnerBid !== null && partnerBid <= 2) limit -= 0.25;
    if (oppBids.includes(0)) limit += 0.1;
    const lead = state.scores[t] - state.scores[1 - t];
    if (lead <= -150) limit += 0.25;
    else if (lead >= 150) limit -= 0.2;
    note({ nilLimit: round2(limit) });
    if (est <= params.nilMaxEstimate && nilDanger(hand) <= limit) {
      note({ reason: `nil: estimate at most ${params.nilMaxEstimate} and nil danger within limit` });
      return 0;
    }
  }

  let adjusted = est;
  const reasons = [];
  // Partner's tricks come out of the same 13, and their winners and ruffs overlap ours, so a partner
  // who bid more than an average hand leaves fewer for us. A low partner bid doesn't make our hand
  // stronger, so there is no matching increase.
  if (partnerBid > AVERAGE_TRICKS && params.partnerDiscount > 0) {
    const scale = 1 - params.partnerDiscount * (1 - (13 - partnerBid) / (13 - AVERAGE_TRICKS));
    adjusted *= scale;
    reasons.push(`×${round2(scale)} for partner's bid of ${partnerBid}`);
  }
  if (oppBids.includes(0)) { adjusted += 0.3; reasons.push('+0.3 for an opponent nil'); } // a nil opponent won't compete for tricks
  if (state.bags[t] >= 7) { adjusted += 0.3; reasons.push('+0.3 near the bag limit'); } // near the bag penalty, lean toward the higher bid
  let bid = Math.floor(adjusted + params.bidRound);

  // Against a nil, a team contract of 13 is made only if the nil is made too.
  if (params.capVsNil && oppBids.includes(0) && partnerBid > 0 && partnerBid + bid > 12) {
    bid = 12 - partnerBid;
    reasons.push('team contract capped at 12 against an opponent nil');
  }

  // Last to bid: trim the bid when the table is overbid, stretch it when tricks are spare.
  if (known.length === 3) {
    const others = known.reduce((a, b) => a + b, 0);
    if (others + bid >= 14) { reasons.push(`last to bid, table would total ${others + bid}: -1`); bid -= 1; }
    else if (others + bid <= 9 && adjusted - bid >= 0.2) { reasons.push(`last to bid, table would total ${others + bid}: +1`); bid += 1; }
  }
  // Near the end of the game: if making a smaller contract already wins it, each extra trick bid adds
  // only the risk of being set. Bid the smallest contract that wins, as long as it also stays ahead
  // of the opponents making what they bid.
  bid = Math.max(1, Math.min(13, bid));
  if (params.bidToWin) {
    const winning = winningBid(state, seat, bid, adjusted);
    if (winning < bid) { reasons.push(`making ${winning} wins the game`); bid = winning; }
  }
  note({ adjusted: round2(adjusted), reason: [`floor(adjusted + ${params.bidRound})`, ...reasons].join('; ') });
  return bid;
}

// The smallest bid, up to `bid`, with which the team wins the game if it makes its contract: its
// score passes the target, and the opponents can't also pass it with a higher score. A partner's nil
// is not counted on. Bags are counted on the tricks we expect to take anyway, with some slack, since
// bidding low against them can bring the bag penalty.
const BAG_SLACK = 2; // tricks beyond the estimate allowed for when counting our bags

function winningBid(state, seat, bid, est) {
  const t = teamOf(seat);
  const target = state.options.target;
  const partnerBid = state.bids[partnerOf(seat)];
  const nilValue = nilValueOf(state.options);
  const ourTricks = (partnerBid === null ? AVERAGE_TRICKS : partnerBid) + Math.max(bid, est);
  // The opponents' best score this hand if they take every trick we don't: their nils made, the
  // contracts they bid (or, from an opponent yet to bid, a bid of all those tricks) and the rest as bags.
  const opps = [nextSeat(seat), partnerOf(nextSeat(seat))].map((s) => state.bids[s]);
  const theirTricks = Math.max(0, 13 - Math.round(ourTricks));
  const known = opps.reduce((sum, b) => sum + (b || 0), 0);
  const theirContract = opps.includes(null) ? Math.max(known, theirTricks) : known;
  const theirs = state.scores[1 - t] + nilValue * opps.filter((b) => b === 0).length
    + 10 * theirContract + Math.max(0, theirTricks - theirContract);
  for (let b = 1; b < bid; b++) {
    const contract = (partnerBid || 0) + b;
    const bags = Math.max(0, Math.round(ourTricks + BAG_SLACK - contract));
    const penalty = BAG_PENALTY * Math.floor((state.bags[t] + bags) / BAG_LIMIT);
    const ours = state.scores[t] + 10 * contract + bags - penalty;
    if (ours >= target && (theirs < target || ours > theirs)) return b;
  }
  return bid;
}

// ---------------------------------------------------------------------------
// Card play
// ---------------------------------------------------------------------------

// Public knowledge available to `seat`: unseen cards and suits each player has shown out of.
function knowledge(state, seat) {
  const hand = state.hands[seat];
  const seen = new Set([...hand, ...state.played.map((p) => p.card)]);
  const unknown = makeDeck().filter((c) => !seen.has(c));
  const voids = [0, 1, 2, 3].map(() => new Set());
  for (const p of state.played) {
    if (p.pos > 0 && suitOf(p.card) !== p.led) voids[p.seat].add(p.led);
    if (p.pos === 0 && suitOf(p.card) === 'S' && !p.brokenBefore) {
      for (const s of ['H', 'C', 'D']) voids[p.seat].add(s); // led spades early: only had spades
    }
  }
  return { hand, unknown, voids };
}

function buildContext(state, seat, params) {
  const k = knowledge(state, seat);
  const team = teamOf(seat);
  const partner = partnerOf(seat);
  const opps = [nextSeat(seat), partnerOf(nextSeat(seat))];
  const pos = state.trick.length;
  const led = pos ? suitOf(state.trick[0].card) : null;
  const win = currentWinner(state.trick);
  const after = []; // seats still to play after me in this trick
  for (let s = nextSeat(seat), i = pos + 1; i < 4; i++, s = nextSeat(s)) after.push(s);
  const nilAlive = (s) => state.bids[s] === 0 && state.tricks[s] === 0;
  const tricksLeft = 13 - state.completedTricks.length;
  const mine = teamProgress(state, team);
  const theirs = teamProgress(state, 1 - team);
  const need = Math.max(0, mine.contract - mine.taken);
  const oppNeed = Math.max(0, theirs.contract - theirs.taken);

  const ctx = {
    state, seat, k, team, partner, opps, pos, led, win, after, tricksLeft, need, oppNeed,
    nilAlive, suits: bySuit(k.hand), params,
    partnerPlayed: state.trick.find((t) => t.seat === partner) || null,
  };
  ctx.higherUnknown = (card) =>
    k.unknown.filter((c) => suitOf(c) === suitOf(card) && rankOf(c) > rankOf(card)).length;
  ctx.lowerUnknown = (card) =>
    k.unknown.filter((c) => suitOf(c) === suitOf(card) && rankOf(c) < rankOf(card)).length;
  ctx.unknownIn = (suit) => k.unknown.filter((c) => suitOf(c) === suit).length;
  // Could seat `s`, still to play, beat `card` in this trick (as far as we know)?
  ctx.canBeat = (s, card) => {
    const suit = ctx.led || suitOf(card);
    const voidLed = k.voids[s].has(suit);
    const mayTrump = !k.voids[s].has('S') && ctx.unknownIn('S') > 0;
    if (suitOf(card) === suit) {
      if (!voidLed && ctx.higherUnknown(card) > 0) return true;
      // A player out of the led suit may trump it.
      return suit !== 'S' && mayTrump && (voidLed || ctx.unknownIn(suit) <= 1);
    }
    // `card` is a spade on a non-spade lead: only a higher spade from a player out of the led suit beats it.
    return voidLed && mayTrump && ctx.higherUnknown(card) > 0;
  };
  // Will `card` win if played now, against the opponents still to play?
  ctx.sure = (card) => {
    if (ctx.win && !beats(card, ctx.win.card)) return false;
    return ctx.after.filter((s) => s !== partner).every((s) => !ctx.canBeat(s, card));
  };
  ctx.want = wantTricks(ctx, mine, theirs, params);
  return ctx;
}

// Should the team try to win tricks ('win') or avoid them ('duck')?
function wantTricks(ctx, mine, theirs, params) {
  const { state, need, oppNeed, tricksLeft, team } = ctx;
  // Once the contract can't be made, our tricks score nothing and bring no bags (a set team takes
  // none), so play only for what they do to the opponents: win while they can still be set,
  // otherwise duck so that their extra tricks become bags.
  if (need > tricksLeft && params.avoidBags) {
    const canSet = params.trySet && oppNeed > 0 && theirs.contract > 0 && oppNeed <= tricksLeft;
    return canSet ? 'win' : 'duck';
  }
  if (need > 0 || !params.avoidBags) return 'win';
  if (params.trySet && oppNeed > 0 && theirs.contract > 0) {
    const toSet = tricksLeft - oppNeed + 1; // tricks we must take to set them
    if (toSet <= 0) return 'duck'; // already set
    // If the opponents win the game unless they are set, setting them is worth any number of bags.
    if (params.scoreAware && setDecidesGame(ctx, toSet)) return 'win';
    const tableBid = mine.contract + theirs.contract;
    const bagRoom = 10 - state.bags[team] - (mine.taken - mine.contract);
    const worth = toSet <= Math.max(2, Math.floor(theirs.contract / 2)) || (tableBid >= 11 && toSet <= 3);
    if (worth && (bagRoom > toSet || theirs.contract >= 6)) return 'win';
  }
  return 'duck';
}

// Does setting the opponents stop them winning the game where ducking would not? Ducking at best
// hands them every trick left, which can still cost them the game through the bag penalty; setting
// them means we take `toSet` of the tricks left. Extra tricks go to a seat that didn't bid nil.
function setDecidesGame(ctx, toSet) {
  const { state, team, tricksLeft } = ctx;
  const winnerIf = (ours, theirs) => {
    const tricks = state.tricks.slice();
    for (const [t, extra] of [[team, ours], [1 - team, theirs]]) {
      const s = state.bids[t] !== 0 ? t : t + 2;
      tricks[s] += extra;
    }
    const nilValue = nilValueOf(state.options);
    const scores = [0, 1].map((t) => state.scores[t]
      + scoreTeam(t, state.bids, state.blind, tricks, state.bags[t], nilValue).points);
    return gameWinner({ scores, options: state.options });
  };
  const opp = 1 - team;
  return winnerIf(0, tricksLeft) === opp && winnerIf(toSet, tricksLeft - toSet) !== opp;
}

// Pass an object as `info` to receive which rule chose the card (used for deal records).
export function choosePlay(state, seat, params = DEFAULT_PARAMS, info = null) {
  const legal = legalPlays(state, seat);
  const note = (mode) => { if (info) info.mode = mode; };
  if (legal.length === 1) { note('only legal card'); return legal[0]; }
  const ctx = buildContext(state, seat, params);
  if (info) Object.assign(info, { want: ctx.want, need: ctx.need, oppNeed: ctx.oppNeed });
  if (ctx.nilAlive(seat)) { note('own nil'); return playNil(ctx, legal); }
  if (params.coverNil && ctx.nilAlive(ctx.partner)) {
    const card = coverPartnerNil(ctx, legal);
    if (card) { note('cover partner nil'); return card; }
  }
  const nilOpp = ctx.opps.find(ctx.nilAlive);
  if (params.attackNil && nilOpp !== undefined && !(ctx.need > 0 && ctx.need >= ctx.tricksLeft - 1)) {
    const card = attackNil(ctx, legal, nilOpp);
    if (card) { note('attack nil'); if (info) info.nilSeat = nilOpp; return card; }
  }
  note(ctx.want === 'win' ? 'play to win' : 'play to duck');
  return ctx.want === 'win' ? playToWin(ctx, legal) : playToDuck(ctx, legal);
}

// --- Bidding nil yourself: never win a trick if it can be avoided ---
function playNil(ctx, legal) {
  const { pos, win, after } = ctx;
  if (pos === 0) {
    // Lead the card with the most unseen cards above it; avoid spades.
    const score = (c) => ctx.higherUnknown(c) * 10 - rankOf(c) - (suitOf(c) === 'S' ? 30 : 0);
    return legal.reduce((a, b) => (score(b) > score(a) ? b : a));
  }
  const losers = legal.filter((c) => !beats(c, win.card));
  if (losers.length) {
    const offSuit = losers.filter((c) => suitOf(c) !== ctx.led);
    if (offSuit.length) {
      // Discard: shed the most dangerous card (high, poorly protected).
      const danger = (c) => rankOf(c) - ctx.suits[suitOf(c)].length * 0.5 + (suitOf(c) === 'S' ? 3 : 0);
      return offSuit.reduce((a, b) => (danger(b) > danger(a) ? b : a));
    }
    return highest(losers);
  }
  // Forced to go over: hope someone later beats it, or dump the highest if last.
  return after.length ? lowest(legal) : highest(legal);
}

// --- Partner bid nil: win tricks over partner so they can play safely underneath ---
function coverPartnerNil(ctx, legal) {
  const { pos, win, partnerPlayed, partner, k } = ctx;
  if (pos === 0) {
    // Lead high: boss cards first, else the highest card in a suit partner hasn't shown out of.
    const nonSpade = legal.filter((c) => suitOf(c) !== 'S');
    const pool = nonSpade.length ? nonSpade : legal;
    const score = (c) => (ctx.higherUnknown(c) === 0 ? 100 : 0) + rankOf(c) - ctx.higherUnknown(c) * 2
      + (k.voids[partner].has(suitOf(c)) ? 5 : 0);
    return pool.reduce((a, b) => (score(b) > score(a) ? b : a));
  }
  if (!partnerPlayed) {
    // Partner plays after me: set the bar as high as possible.
    const winners = legal.filter((c) => beats(c, win.card));
    if (!winners.length) return null;
    if (win.seat !== partner && ctx.after.length && ctx.higherUnknown(win.card) === 0 && suitOf(win.card) === ctx.led) {
      return null; // an opponent's boss card is already winning; partner can duck under it
    }
    const follow = winners.filter((c) => suitOf(c) === ctx.led);
    if (follow.length) return highest(follow);
    // Out of the led suit: a partner who can still follow is safe under any trump (and under an
    // opponent's overtrump), so trump with the lowest spade that wins and keep the high ones.
    // Only a partner who is also out of the suit may have to trump, so set the bar high then.
    return k.voids[partner].has(ctx.led) ? highest(winners) : lowest(winners);
  }
  if (win.seat === partner) {
    // Partner is winning: overtake with the cheapest card that beats them.
    const winners = legal.filter((c) => beats(c, win.card));
    if (winners.length) {
      const sameSuit = winners.filter((c) => suitOf(c) === suitOf(win.card));
      return lowest(sameSuit.length ? sameSuit : winners);
    }
  }
  return null; // otherwise play normally
}

// --- An opponent bid nil: keep the bar low so they're forced to win ---
function attackNil(ctx, legal, nilOpp) {
  const { pos, win, k, after } = ctx;
  // Shed the highest card to keep the bar low for the nil player, but while our own contract
  // still needs tricks, keep boss cards: each is a trick we will need, and a lower card under
  // the nil does the same job now.
  const shed = (cards) => {
    const spare = ctx.need > 0 ? cards.filter((c) => ctx.higherUnknown(c) > 0) : cards;
    return highest(spare.length ? spare : cards);
  };
  if (pos === 0) {
    // Lead the lowest card, relative to what's still out, in a suit the nil player still holds.
    const candidates = legal.filter((c) => !k.voids[nilOpp].has(suitOf(c)));
    if (!candidates.length) return null;
    const score = (c) => ctx.lowerUnknown(c) * 10 + rankOf(c) + (suitOf(c) === 'S' ? 5 : 0);
    return candidates.reduce((a, b) => (score(b) < score(a) ? b : a));
  }
  const nilPlayed = ctx.state.trick.find((t) => t.seat === nilOpp);
  if (nilPlayed) {
    if (win.seat !== nilOpp) return null;
    // Nil player is winning: stay under them, shedding high cards.
    const under = legal.filter((c) => !beats(c, win.card));
    if (under.length) {
      const offSuit = under.filter((c) => suitOf(c) !== ctx.led && suitOf(c) !== 'S');
      return offSuit.length ? shed(offSuit) : shed(under);
    }
    return null;
  }
  if (after.includes(nilOpp)) {
    // Nil player still to play: keep the winning card low, shed high cards, save low ones to lead.
    const inSuit = legal.filter((c) => suitOf(c) === ctx.led);
    if (inSuit.length) {
      const under = inSuit.filter((c) => !beats(c, win.card));
      return under.length ? shed(under) : lowest(inSuit);
    }
    // When our own contract needs many of the tricks left, take the one an opponent is winning,
    // with the lowest spade that does it. Seats behind can rarely overtrump, and the high spades
    // are tricks for later.
    if (win.seat !== ctx.partner && ctx.need >= ctx.params.ruffPastNil * ctx.tricksLeft) {
      const ruffs = legal.filter((c) => beats(c, win.card));
      if (ruffs.length) return lowest(ruffs);
    }
    const off = legal.filter((c) => suitOf(c) !== 'S');
    if (off.length) return shed(off); // otherwise discard rather than trump
  }
  return null;
}

// Cheapest card to throw away: low, not a boss, preferably from a short suit.
function lowestValue(ctx, cards) {
  const value = (c) => rankOf(c) + (ctx.higherUnknown(c) === 0 ? 20 : 0)
    - (ctx.suits[suitOf(c)].length <= 2 && ctx.suits.S.length ? 3 : 0)
    + (suitOf(c) === 'S' ? 30 : 0);
  return cards.reduce((a, b) => (value(b) < value(a) ? b : a));
}

// Lowest card in `cards` that is equivalent to `card` (no unseen card between them).
// Cards already on the table in the current trick still separate mine: with H11 played, H10
// loses to it and H12 beats it, so they are not equals until the trick is over.
function lowestEquivalent(ctx, cards, card) {
  const suit = suitOf(card);
  const live = [...ctx.k.unknown, ...ctx.state.trick.map((t) => t.card)];
  const unknownRanks = new Set(live.filter((c) => suitOf(c) === suit).map(rankOf));
  const mine = cards.filter((c) => suitOf(c) === suit).map(rankOf).sort((a, b) => b - a);
  let r = rankOf(card);
  for (const m of mine) {
    if (m >= r) continue;
    let gap = false;
    for (let x = m + 1; x < r; x++) if (unknownRanks.has(x)) gap = true;
    if (gap) break;
    r = m;
  }
  return suit + r;
}

function playToWin(ctx, legal) {
  const { pos, win, partner, after, k, opps } = ctx;
  if (pos === 0) return leadToWin(ctx, legal);

  const winners = legal.filter((c) => beats(c, win.card));
  const following = suitOf(legal[0]) === ctx.led && legal.every((c) => suitOf(c) === ctx.led);

  if (win.seat === partner) {
    const partnerSafe = after.every((s) => !ctx.canBeat(s, win.card));
    if (partnerSafe || !after.length) return following ? lowest(legal) : lowestValue(ctx, legal);
    // Partner's card may lose: take over with a sure winner, or play third hand high on a weak card.
    const sure = winners.filter(ctx.sure);
    if (sure.length) return lowest(sure);
    if (ctx.higherUnknown(win.card) >= 2 && winners.length) {
      return following ? lowestEquivalent(ctx, legal, highest(winners)) : lowest(winners);
    }
    return following ? lowest(legal) : lowestValue(ctx, legal);
  }

  if (!winners.length) return following ? lowest(legal) : lowestValue(ctx, legal);
  if (!after.length) return lowest(winners);

  const sure = winners.filter(ctx.sure);
  if (sure.length) return lowest(sure);

  const partnerStillToPlay = after.includes(partner);
  if (following) {
    if (partnerStillToPlay) return lowest(legal); // second hand low
    return lowestEquivalent(ctx, legal, highest(winners)); // third hand high, lowest of equals
  }
  // Out of the led suit. In second seat, leave a low lead to partner rather than trumping.
  if (partnerStillToPlay && !k.voids[partner].has(ctx.led) && ctx.higherUnknown(win.card) >= 3) {
    const discards = legal.filter((c) => suitOf(c) !== 'S');
    if (discards.length) return lowestValue(ctx, discards);
  }
  // Trump high enough to hold if an opponent behind me may overtrump.
  const overtrumpRisk = after.some((s) => opps.includes(s) && ctx.canBeat(s, lowest(winners)));
  return overtrumpRisk ? lowestEquivalent(ctx, legal, highest(winners)) : lowest(winners);
}

function leadToWin(ctx, legal) {
  const { k, opps, partner, suits, state } = ctx;
  const nonSpade = legal.filter((c) => suitOf(c) !== 'S');
  const oppVoid = (s) => opps.some((o) => k.voids[o].has(s) && !k.voids[o].has('S'));

  // 1. Cash boss cards in side suits the opponents can't trump yet.
  const cashable = nonSpade.filter((c) => ctx.higherUnknown(c) === 0 && !oppVoid(suitOf(c))
    && ctx.unknownIn(suitOf(c)) >= 3);
  if (cashable.length) {
    // Prefer the suit with the most cards still out, so everyone is likely to follow.
    return cashable.reduce((a, b) => (ctx.unknownIn(suitOf(b)) > ctx.unknownIn(suitOf(a)) ? b : a));
  }

  const spades = legal.filter((c) => suitOf(c) === 'S');
  // 2a. When the team needs every trick left, any trick the opponents ruff sets us, so draw their
  // trumps before leading side cards that aren't sure winners.
  if (ctx.params.drawWhenAllNeeded && ctx.need > 0 && ctx.need >= ctx.tricksLeft && spades.length
    && state.spadesBroken && ctx.unknownIn('S') > 0) {
    return highest(spades);
  }

  // 2. Draw trumps with top spades when long in spades.
  if (spades.length && (state.spadesBroken || !nonSpade.length)) {
    const bossSpade = spades.find((c) => ctx.higherUnknown(c) === 0);
    if (bossSpade && (spades.length >= 3 || !nonSpade.length)) return bossSpade;
    if (spades.length >= 5 || !nonSpade.length) return lowest(spades);
  }
  if (!nonSpade.length) return lowest(legal);

  // 3. Lead a suit partner can trump while the opponents follow.
  const partnerRuff = nonSpade.filter((c) => k.voids[partner].has(suitOf(c)) && !k.voids[partner].has('S')
    && !oppVoid(suitOf(c)));
  if (partnerRuff.length) return lowest(partnerRuff);

  // 4. Score each side suit for a low lead.
  const score = (s) => {
    const cards = suits[s];
    let v = 0;
    if (oppVoid(s)) v -= 20;
    const top = cards[cards.length - 1];
    const hasK = cards.some((c) => rankOf(c) === 13), hasA = cards.some((c) => rankOf(c) === 14);
    if (hasK && !hasA && ctx.higherUnknown(s + 13) > 0) v -= 8; // don't lead away from a bare king
    if (cards.length <= 2 && suits.S.length) v += 6; // shorten a suit to trump later
    if (rankOf(top) === 12 && cards.length >= 3) v += 2;
    if (k.voids[partner].has(s)) v += 3;
    return v;
  };
  const choices = ['H', 'C', 'D'].filter((s) => nonSpade.some((c) => suitOf(c) === s));
  const best = choices.reduce((a, b) => (score(b) > score(a) ? b : a));
  const cards = suits[best];
  // Top of a sequence headed by a near-boss card, else low.
  const top = cards[cards.length - 1];
  if (cards.length >= 2 && ctx.higherUnknown(top) === 1 && lowestEquivalent(ctx, cards, top) !== top) {
    return top;
  }
  return lowest(cards);
}

function playToDuck(ctx, legal) {
  const { pos, win, after, partner } = ctx;
  if (pos === 0) {
    // Lead the card least likely to win.
    const score = (c) => ctx.higherUnknown(c) * 10 - rankOf(c) - (suitOf(c) === 'S' ? 25 : 0);
    return legal.reduce((a, b) => (score(b) > score(a) ? b : a));
  }
  const losers = legal.filter((c) => !beats(c, win.card));
  if (losers.length) {
    const offSuit = losers.filter((c) => suitOf(c) !== ctx.led);
    if (offSuit.length) {
      const nonSpade = offSuit.filter((c) => suitOf(c) !== 'S');
      return highest(nonSpade.length ? nonSpade : offSuit);
    }
    return highest(losers);
  }
  // Every card wins for now. If partner already has it, or I'm last, shed the highest.
  if (win.seat === partner || !after.length) return highest(legal);
  return lowest(legal);
}

// ---------------------------------------------------------------------------
// Look-ahead play
// ---------------------------------------------------------------------------
//
// choosePlay() above is a fast rule-based player. choosePlaySearch() uses it as a starting
// point and then checks it: it deals the unseen cards at random to the other three players
// (respecting hand sizes and the suits each has shown out of, and favoring deals that fit
// the bids and the convention for touching cards), plays every candidate card to
// the end of the hand with all four seats following the rules above, and compares each card's
// result with the rule-based card's on the same deals. A card replaces the rule-based choice
// only if it is clearly better: one deal can swing the result by 100 points or more, so a lead
// of a few points over a couple of dozen deals is often just luck. It still never looks at the
// real hidden hands.
//
// Near the end of a hand the rule-based follow-up is the weak link: a card is only worth what
// the rules make of the position after it, and the rules don't plan several tricks ahead
// (e.g. drawing the last trumps before cashing a side card). So once few tricks are left, each
// sampled deal is instead solved exactly: every seat plays perfectly with all cards in view
// (minimax with alpha-beta pruning), and the candidate gets that deal's best achievable result.

export const SEARCH_DEFAULTS = {
  samples: 24, // random deals tried per decision, and per extra batch when the result is unclear
  maxSamples: 96, // most deals tried while a card leads the rule-based choice but not clearly yet
  margin: 2, // points a card must beat the rule-based choice by, on average, to replace it
  z: 2, // ...and by this many standard errors of that average gain (0 turns the check off)
  bagCost: 6, // future cost of each bag, on top of the point it scores now
  gameBonus: 250, // value of ending the game as the winner
  bidSpread: 1, // how far (in tricks) a bid is taken to stray from the bidder's hand; 0 ignores bids
  stray: 0.1, // how likely a play is to break the convention for touching cards; 1 ignores it
  exactTricks: 5, // solve each sampled deal exactly once this many tricks or fewer are left (0: never)
};

// Deals the unseen cards to the other seats. Returns null if no consistent deal was found.
function sampleDeal(state, seat, k, rng) {
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  for (let attempt = 0; attempt < 30; attempt++) {
    const room = [0, 0, 0, 0];
    const hands = [[], [], [], []];
    for (const s of others) room[s] = state.hands[s].length;
    // Place the most constrained cards first.
    const cards = k.unknown
      .map((c) => ({ c, key: others.filter((s) => !k.voids[s].has(suitOf(c))).length + rng() }))
      .sort((a, b) => a.key - b.key);
    let ok = true;
    for (const { c } of cards) {
      const fits = others.filter((s) => room[s] > 0 && !k.voids[s].has(suitOf(c)));
      if (!fits.length) { ok = false; break; }
      // Weight by remaining room so the deal is close to uniform.
      let pick = rng() * fits.reduce((n, s) => n + room[s], 0);
      let chosen = fits[fits.length - 1];
      for (const s of fits) { pick -= room[s]; if (pick < 0) { chosen = s; break; } }
      hands[chosen].push(c);
      room[chosen]--;
    }
    if (ok) return hands;
  }
  return null;
}

// How well a sampled deal fits the bids, from 0 to 1. Each other player's bid is treated as
// their hand's trick estimate plus normally distributed noise of `spread` tricks, so a deal
// that gives a 4 bidder nothing or a 1 bidder three aces is unlikely. Blind nils say nothing.
function bidFit(state, seat, hands, spread, params) {
  if (!spread) return 1;
  let logW = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat || state.bids[s] === null || state.blind[s]) continue;
    const dealt = hands[s].concat(state.played.filter((p) => p.seat === s).map((p) => p.card));
    // floor(estimate + bidRound) is the estimate minus (0.5 - bidRound) on average.
    const d = state.bids[s] - (estimateTricks(dealt) + params.bidRound - 0.5);
    logW -= (d * d) / (2 * spread * spread);
  }
  return Math.exp(logW);
}

// How well a sampled deal fits the cards played so far: `stray` for each play that breaks the
// convention for touching cards (choosePlaySearch), 1 if none does. The top of a sequence is led and
// the lowest of equals is followed with, so a lead denies the card just above it and a follow the
// card just below.
function playFit(state, seat, hands, stray) {
  if (stray >= 1) return 1;
  const when = new Map(state.played.map((p, i) => [p.card, i]));
  let fit = 1;
  state.played.forEach((p, i) => {
    if (p.seat === seat) return;
    const suit = suitOf(p.card), step = p.pos === 0 ? 1 : -1;
    for (let r = rankOf(p.card) + step; r >= 2 && r <= 14; r += step) {
      const card = suit + r;
      const at = when.get(card);
      // Cards gone in earlier tricks don't separate touching cards; those on the table do.
      if (at !== undefined && at < i - p.pos) continue;
      const held = at === undefined ? hands[p.seat].includes(card) : at > i && state.played[at].seat === p.seat;
      if (held) fit *= stray;
      break;
    }
  });
  return fit;
}

// Draws a deal that fits the bids and the play: deals that respect the known voids are kept with
// probability bidFit() * playFit(), so the deals tried follow how likely each is given both.
// After `tries` rejections the best-fitting deal seen is used.
function sampleFittingDeal(state, seat, k, rng, opts, params, tries = 200) {
  let best = null, bestFit = -1;
  for (let i = 0; i < tries; i++) {
    const hands = sampleDeal(state, seat, k, rng);
    if (!hands) return best;
    const fit = bidFit(state, seat, hands, opts.bidSpread, params) * playFit(state, seat, hands, opts.stray);
    if (rng() < fit) return hands;
    if (fit > bestFit) { best = hands; bestFit = fit; }
  }
  return best;
}

// Plays `card` and then the rest of the hand by the rules; returns the result for `team`.
function rollout(state, seat, hands, card, params, opts) {
  const sim = {
    options: state.options,
    scores: state.scores.slice(),
    bags: state.bags.slice(),
    dealer: state.dealer,
    handNo: state.handNo,
    history: [],
    winner: null,
    hands: hands.map((h, s) => (s === seat ? state.hands[seat].slice() : h.slice())),
    bids: state.bids,
    blind: state.blind,
    tricks: state.tricks.slice(),
    turn: state.turn,
    leader: state.leader,
    trick: state.trick.slice(),
    trickWinner: null,
    spadesBroken: state.spadesBroken,
    played: state.played.slice(),
    completedTricks: state.completedTricks.slice(),
    lastResult: null,
    phase: 'playing',
  };
  applyPlay(sim, seat, card);
  return playOut(sim, teamOf(seat), params, opts);
}

// Finishes the hand in `sim` with the rule-based player in every seat; returns the result for
// `team`: its points minus the other team's, with a cost for bags and a bonus for winning the game,
// or with opts.winChance, the value of the chance of winning the game it leaves.
function playOut(sim, team, params, opts) {
  while (sim.phase === 'playing' || sim.phase === 'trickEnd') {
    if (sim.phase === 'trickEnd') collectTrick(sim);
    else applyPlay(sim, sim.turn, choosePlay(sim, sim.turn, params));
  }
  // The engine has already scored the hand into sim.scores and sim.bags, so value its result
  // as scored rather than scoring the tricks again on top of it.
  return opts.winChance
    ? gameValue(sim.scores, sim.bags, sim.winner, sim.options.target, team, opts)
    : resultValue(sim.lastResult.teams, sim.winner, team, opts);
}

// Result of the hand for `team` if it ends with these trick counts: its score minus the
// opponents', counting future bag costs and the game bonus. `state` holds the scores and
// bags from before the hand.
function handValue(state, tricks, team, opts) {
  const nilValue = nilValueOf(state.options);
  const teams = [0, 1].map((t) => scoreTeam(t, state.bids, state.blind, tricks, state.bags[t], nilValue));
  const winner = gameWinner({ scores: state.scores.map((s, t) => s + teams[t].points), options: state.options });
  return resultValue(teams, winner, team, opts);
}

// Value for `team` of a scored hand (scoreTeam results for both teams) and the game's winner
// after it, if any.
function resultValue(teams, winner, team, opts) {
  const value = (t) => teams[t].points - (teams[t].bagPenalty ? 0 : teams[t].bagsAdded * opts.bagCost);
  let v = value(team) - value(1 - team);
  if (winner === team) v += opts.gameBonus;
  else if (winner === 1 - team) v -= opts.gameBonus;
  return v;
}

// Chance that `team` wins the game from these scores and bags, with the next hand still to be dealt.
// A lead counts for more the closer the leader is to the target, since fewer hands are left to
// overturn it. The three constants are fitted to 60,000 positions from simulated games to 200, 300
// and 500; predicted and actual wins agree within about 5 points in every tenth of the range.
const WIN_LEAD = 0.2, WIN_SPREAD = 7, WIN_BAG = 6.5; // WIN_BAG: points each bag held costs

export function winChance(scores, bags, target, team) {
  const [ours, theirs] = [team, 1 - team].map((t) => scores[t] - WIN_BAG * bags[t]);
  const toGo = Math.max(0, target - Math.max(ours, theirs));
  return 1 / (1 + Math.exp((-WIN_LEAD * (ours - theirs)) / Math.sqrt(toGo + WIN_SPREAD)));
}

// Value for `team` of the position after a hand: its chance of winning the game, scaled so that a
// won game is worth `gameBonus` and a lost one the opposite. At the start of a game to 500 this
// makes a point worth about 1, the same scale as resultValue().
function gameValue(scores, bags, winner, target, team, opts) {
  const chance = winner === null ? winChance(scores, bags, target, team) : winner === team ? 1 : 0;
  return opts.gameBonus * (2 * chance - 1);
}

// Plays `card` and then solves the rest of the hand with every hand in view: each seat picks
// the card that is best for its team. Returns the result for the team of `seat`, as rollout().
function solveExact(state, seat, hands, card, opts) {
  const team = teamOf(seat);
  const h = hands.map((x, s) => (s === seat ? state.hands[seat].slice() : x.slice()));
  const tricks = state.tricks.slice();
  const trick = state.trick.slice();
  let broken = state.spadesBroken;
  const cache = new Map(); // leaf values by trick counts

  const leaf = () => {
    const key = tricks.join();
    if (!cache.has(key)) cache.set(key, handValue(state, tricks, team, opts));
    return cache.get(key);
  };
  // Legal cards for `s`, keeping one card of each run of touching cards in the same suit
  // (cards that no other unplayed card separates win and lose the same tricks).
  const moves = (s) => {
    const hand = h[s];
    let legal;
    if (!trick.length) {
      const nonSpades = hand.filter((c) => suitOf(c) !== 'S');
      legal = broken || !nonSpades.length ? hand : nonSpades;
    } else {
      const led = suitOf(trick[0].card);
      const follow = hand.filter((c) => suitOf(c) === led);
      legal = follow.length ? follow : hand;
    }
    const out = [];
    for (const c of legal) {
      const suit = suitOf(c), r = rankOf(c);
      // Skip c if the next higher unplayed card of its suit is also mine and legal. Cards on
      // the table in this trick count: one may sit between c and my next card.
      let next = null;
      for (const x of [...h.flat(), ...trick.map((t) => t.card)]) {
        if (suitOf(x) === suit && rankOf(x) > r && (next === null || rankOf(x) < rankOf(next))) next = x;
      }
      if (!(next && legal.includes(next))) out.push(c);
    }
    return out;
  };
  // Positions at the start of a trick, with the bound each result is known to be: the same
  // position is often reached by playing the same cards in a different order.
  const table = new Map();
  const search = (turn, alpha, beta) => {
    if (!h[turn].length && !trick.length) return leaf();
    let key = null;
    if (!trick.length) {
      key = `${turn}${broken ? '!' : ''}|${tricks.join()}|${h.map((x) => x.join()).join('|')}`;
      const hit = table.get(key);
      if (hit) {
        if (hit.kind === 0) return hit.v;
        if (hit.kind > 0 && hit.v >= beta) return hit.v; // at least v
        if (hit.kind < 0 && hit.v <= alpha) return hit.v; // at most v
      }
    }
    const alpha0 = alpha, beta0 = beta;
    const max = teamOf(turn) === team;
    let best = max ? -Infinity : Infinity;
    for (const c of moves(turn)) {
      const hand = h[turn];
      const i = hand.indexOf(c);
      hand.splice(i, 1);
      trick.push({ seat: turn, card: c });
      const wasBroken = broken;
      if (suitOf(c) === 'S') broken = true;
      let v;
      if (trick.length === 4) {
        const done = trick.splice(0, 4);
        const w = currentWinner(done).seat;
        tricks[w]++;
        v = search(w, alpha, beta);
        tricks[w]--;
        trick.push(...done);
      } else {
        v = search(nextSeat(turn), alpha, beta);
      }
      trick.pop();
      broken = wasBroken;
      hand.splice(i, 0, c);
      if (max) { if (v > best) best = v; if (best > alpha) alpha = best; }
      else { if (v < best) best = v; if (best < beta) beta = best; }
      if (alpha >= beta) break;
    }
    if (key) table.set(key, { v: best, kind: best <= alpha0 ? -1 : best >= beta0 ? 1 : 0 });
    return best;
  };

  // Play the candidate card, then solve.
  h[seat].splice(h[seat].indexOf(card), 1);
  trick.push({ seat, card });
  if (suitOf(card) === 'S') broken = true;
  if (trick.length === 4) {
    const done = trick.splice(0, 4);
    const w = currentWinner(done).seat;
    tricks[w]++;
    return search(w, -Infinity, Infinity);
  }
  return search(nextSeat(seat), -Infinity, Infinity);
}

// Pass `explain: {}` in options to receive the rule-based choice and each candidate's
// average search result (used for deal records).
export function choosePlaySearch(state, seat, options = {}, params = DEFAULT_PARAMS) {
  const info = options.explain || null;
  const legal = legalPlays(state, seat);
  if (legal.length === 1) { if (info) info.mode = 'only legal card'; return legal[0]; }
  const opts = { ...SEARCH_DEFAULTS, ...options };
  const ruleCard = choosePlay(state, seat, params, info);
  if (info) info.ruleCard = ruleCard;
  const k = knowledge(state, seat);
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  // Positions that aren't a real mid-hand state (e.g. hand-built tests) fall back to the rules.
  if (k.unknown.length !== others.reduce((n, s) => n + state.hands[s].length, 0)) return ruleCard;

  // Touching cards (no unseen card between them) take the same tricks, so only one card from
  // each group is tried. Which one is played still tells the others something, so pick it by
  // convention: the top of a sequence when leading (partner can then place the cards below it),
  // the lowest of equals when following.
  const ctx = { k, state };
  const groups = new Map();
  for (const c of legal) {
    const key = lowestEquivalent(ctx, legal, c);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const conventional = (cards) => (state.trick.length ? lowest(cards) : highest(cards));
  const candidates = [...groups.values()].map(conventional);
  const base = conventional(groups.get(lowestEquivalent(ctx, legal, ruleCard)));
  if (candidates.length === 1) return base;

  const rng = opts.rng || seededRng(seat + state.played.map((p) => p.card).join('') + state.hands[seat].join(''));
  const b = candidates.indexOf(base);
  const totals = candidates.map(() => 0);
  const squares = candidates.map(() => 0); // sum over deals of (card's result - base's result)^2
  let done = 0;
  // Average gain of candidate j over the base card on the same deals, and its standard error.
  const gain = (j) => {
    const mean = (totals[j] - totals[b]) / done;
    const variance = done > 1 ? Math.max(0, (squares[j] - done * mean * mean) / (done - 1)) : Infinity;
    return { mean, se: Math.sqrt(variance / done) };
  };
  const proven = (j) => {
    const { mean, se } = gain(j);
    return j !== b && mean > opts.margin && (opts.z <= 0 || mean > opts.z * se);
  };
  // Could more deals change the decision? Only if a card leads the base and every proven card
  // by more than the margin without having proved itself.
  const unsettled = () => {
    const bar = Math.max(opts.margin, ...candidates.map((c, j) => (proven(j) ? gain(j).mean : -Infinity)));
    return candidates.some((c, j) => j !== b && !proven(j) && gain(j).mean > bar);
  };
  const exact = 13 - state.completedTricks.length <= opts.exactTricks;
  let target = opts.samples;
  while (done < target) {
    const hands = sampleFittingDeal(state, seat, k, rng, opts, params);
    if (!hands) break;
    const results = candidates.map((c) => (exact
      ? solveExact(state, seat, hands, c, opts)
      : rollout(state, seat, hands, c, params, opts)));
    results.forEach((v, j) => { totals[j] += v; squares[j] += (v - results[b]) ** 2; });
    done++;
    if (done === target && target < opts.maxSamples && unsettled()) {
      target = Math.min(opts.maxSamples, target + opts.samples);
    }
  }
  if (!done) return base;
  let best = base, bestGain = -Infinity;
  candidates.forEach((c, j) => {
    if (proven(j) && gain(j).mean > bestGain) { best = c; bestGain = gain(j).mean; }
  });
  if (info) {
    info.search = {
      samples: done,
      ...(exact ? { exact: true } : {}),
      margin: opts.margin,
      z: opts.z,
      // avg: average result; se: standard error of its gain over the base card (rule-based choice).
      candidates: candidates.map((c, j) => {
        const { se } = gain(j);
        return j === b || !Number.isFinite(se)
          ? { card: c, avg: round2(totals[j] / done) }
          : { card: c, avg: round2(totals[j] / done), se: round2(se) };
      }).sort((x, y) => y.avg - x.avg),
      base, // the rule-based choice, or the card the search tried in its place
      chosen: best,
      overrodeRule: best !== base,
    };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Bidding by simulation
// ---------------------------------------------------------------------------

export const BID_SEARCH_DEFAULTS = {
  samples: 48, // random deals tried per bid, and per extra batch when the result is unclear
  maxSamples: 192, // most deals tried while a bid leads the rule-based bid but not clearly yet
  spread: 2, // bids tried on each side of the rule-based bid
  margin: 3, // points a bid must beat the rule-based bid by, on average, to replace it
  z: 2, // ...and by this many standard errors of that average gain
  fit: 0.8, // how closely a dealt hand must match the bid its owner already made (smaller is stricter)
  winChance: true, // judge a hand by the chance of winning the game it leaves, not by its points
  bagCost: 6, // used only without winChance
  gameBonus: 250, // value of winning the game
};

// The order seats bid in this hand, starting left of the dealer.
const biddingOrder = (state) => [1, 2, 3, 4].map((i) => (state.dealer + i) % 4);

// Deals the other three hands at random, keeping deals in proportion to how likely each seat that
// has already bid would have made its bid with the hand it got (judged by the rule-based bidder).
function sampleBiddingDeal(state, seat, rng, params, fit) {
  const mine = new Set(state.hands[seat]);
  const unknown = makeDeck().filter((c) => !mine.has(c));
  const order = biddingOrder(state);
  const bidders = order.filter((s) => s !== seat && state.bids[s] !== null);
  let best = null, bestLike = -1;
  for (let attempt = 0; attempt < 400; attempt++) {
    for (let i = unknown.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [unknown[i], unknown[j]] = [unknown[j], unknown[i]];
    }
    const hands = [[], [], [], []];
    let n = 0;
    for (const s of [0, 1, 2, 3]) {
      if (s === seat) hands[s] = state.hands[seat].slice();
      else { hands[s] = unknown.slice(n, n + 13); n += 13; }
    }
    let like = 1;
    for (const s of bidders) {
      if (state.blind[s]) continue; // a blind nil says nothing about the cards
      const before = { ...state, hands, bids: state.bids.map((b, t) => (order.indexOf(t) < order.indexOf(s) ? b : null)) };
      const guess = chooseBid(before, s, params);
      const actual = state.bids[s];
      like *= actual === 0 || guess === 0
        ? (actual === guess ? 1 : 0.05)
        : Math.exp(-((guess - actual) ** 2) / (2 * fit * fit));
    }
    if (rng() < like) return hands;
    if (like > bestLike) { best = hands; bestLike = like; }
  }
  return best;
}

// Bids `bid` for `seat`, lets the seats after it bid by the rules, and plays the hand out.
function bidRollout(state, seat, hands, bid, params, opts) {
  const sim = {
    options: state.options,
    scores: state.scores.slice(),
    bags: state.bags.slice(),
    dealer: state.dealer,
    handNo: state.handNo,
    history: [],
    winner: null,
    hands: hands.map((h) => h.slice()),
    bids: state.bids.slice(),
    blind: state.blind.slice(),
    tricks: [0, 0, 0, 0],
    turn: state.turn,
    leader: state.leader,
    trick: [],
    trickWinner: null,
    spadesBroken: false,
    played: [],
    completedTricks: [],
    lastResult: null,
    phase: 'bidding',
  };
  applyBid(sim, seat, bid);
  while (sim.phase === 'bidding') applyBid(sim, sim.turn, chooseBid(sim, sim.turn, params));
  return playOut(sim, teamOf(seat), params, opts);
}

// Picks a bid by playing out random deals for the rule-based bid and the bids around it (and nil),
// and keeping the rule-based bid unless another one scores clearly better on the same deals.
// Pass an object as `info` to receive the reasoning, including each bid's average result.
export function chooseBidSearch(state, seat, options = {}, params = DEFAULT_PARAMS, info = null) {
  const opts = { ...BID_SEARCH_DEFAULTS, ...options };
  const base = chooseBid(state, seat, params, info);
  const est = estimateTricks(state.hands[seat]);
  const top = Math.max(base, Math.round(est));
  const bids = new Set([base]);
  for (let b = Math.max(1, Math.min(base, top) - opts.spread); b <= Math.min(13, top + opts.spread); b++) bids.add(b);
  if (state.bids[partnerOf(seat)] !== 0 && est <= params.nilMaxEstimate + 1 && nilDanger(state.hands[seat]) < Infinity) bids.add(0);
  const candidates = [...bids].sort((a, b) => a - b);
  if (candidates.length === 1) return base;

  const rng = opts.rng || seededRng(`bid/${seat}/${state.handNo}/${state.hands[seat].join('')}/${state.bids.join(',')}`);
  const b = candidates.indexOf(base);
  const totals = candidates.map(() => 0);
  const rows = []; // each deal's results for every bid, so any two bids can be compared on the same deals
  // Average gain of bid j over bid k (the rule-based bid by default) on the same deals, and its standard error.
  const gain = (j, k = b) => {
    const n = rows.length;
    const mean = (totals[j] - totals[k]) / n;
    if (n < 2) return { mean, se: Infinity };
    let ss = 0;
    for (const r of rows) ss += (r[j] - r[k] - mean) ** 2;
    return { mean, se: Math.sqrt(ss / (n - 1) / n) };
  };
  const clearlyAbove = (j, k, margin) => {
    const { mean, se } = gain(j, k);
    return mean > margin && (opts.z <= 0 || mean > opts.z * se);
  };
  const proven = (j) => j !== b && clearlyAbove(j, b, opts.margin);
  // The bid to make on the deals so far: of the bids proven better than the rule-based bid, the one
  // whose gain is surest (highest average gain less z standard errors), else the rule-based bid.
  // Once the deals separate two proven bids this is also the one with the better average; until
  // then it favors the steadier bid over one whose lead may be a few lucky deals.
  const sure = (j) => { const { mean, se } = gain(j); return mean - Math.max(0, opts.z) * se; };
  const pick = () => {
    let p = b;
    candidates.forEach((c, j) => { if (proven(j) && (p === b || sure(j) > sure(p))) p = j; });
    return p;
  };
  // Could more deals change the decision? Yes if a bid leads the rule-based bid and every proven bid
  // by more than the margin without having proved itself, or if two bids both beat the rule-based
  // bid but the one picked isn't clearly ahead of the other yet. Without that second check, a lucky
  // run on the first few dozen deals can choose between a safe bid below the rule-based one and a
  // risky bid above it.
  const unsettled = () => {
    const p = pick();
    const bar = Math.max(opts.margin, p === b ? -Infinity : gain(p).mean);
    if (candidates.some((c, j) => j !== b && !proven(j) && gain(j).mean > bar)) return true;
    return p !== b && candidates.some((c, j) => j !== p && proven(j) && !clearlyAbove(p, j, 0));
  };
  let target = opts.samples;
  while (rows.length < target) {
    const hands = sampleBiddingDeal(state, seat, rng, params, opts.fit);
    const results = candidates.map((c) => bidRollout(state, seat, hands, c, params, opts));
    results.forEach((v, j) => { totals[j] += v; });
    rows.push(results);
    if (rows.length === target && target < opts.maxSamples && unsettled()) {
      target = Math.min(opts.maxSamples, target + opts.samples);
    }
  }
  const done = rows.length;
  const chosen = pick();
  const best = candidates[chosen];
  const bestGain = gain(chosen).mean;
  if (info) {
    const label = (x) => (x === 0 ? 'nil' : String(x));
    info.bidSearch = {
      samples: done,
      ruleBid: base,
      // avg: average result over the same deals: with winChance, from +gameBonus (the game is surely
      // won) to -gameBonus (surely lost); otherwise points for us minus them, with bag cost and game bonus
      candidates: candidates.map((c, j) => ({ bid: c, avg: round2(totals[j] / done) })),
      chosen: best,
    };
    if (best !== base) info.reason = `${info.reason}; simulation over ${done} deals: ${label(best)} beats ${label(base)} by ${round2(bestGain)}`;
  }
  return best;
}
