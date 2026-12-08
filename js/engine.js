// Spades rules engine: dealing, bidding, trick play and scoring.
// Pure game logic with no DOM access, so it runs in the browser and in Node tests.
//
// Seats go clockwise: 0 = South (the human), 1 = West, 2 = North (partner), 3 = East.
// Seats 0 and 2 are team 0; seats 1 and 3 are team 1.
// A card is a string: suit letter followed by rank, e.g. "S14" = ace of spades, "H10" = ten of hearts.

export const SUITS = ['S', 'H', 'C', 'D'];
export const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };
export const SUIT_NAME = { S: 'Spades', H: 'Hearts', C: 'Clubs', D: 'Diamonds' };
export const SEAT_NAMES = ['You', 'West', 'North', 'East'];
export const TEAM_NAMES = ['You & North', 'West & East'];
export const BAG_LIMIT = 10;
export const BAG_PENALTY = 100;

export const DEFAULT_OPTIONS = {
  target: 500, // points needed to win the game
  blindNil: false, // allow blind nil for a team trailing by 100 or more
  nilValue: 50, // points won for making a nil bid, or lost for failing it (blind nil: double)
};

// Games saved before the nil value option existed were played with nil worth 100.
export const nilValueOf = (options) => options.nilValue ?? 100;

export const suitOf = (card) => card[0];
export const rankOf = (card) => Number(card.slice(1));
export const teamOf = (seat) => seat % 2;
export const partnerOf = (seat) => (seat + 2) % 4;
export const nextSeat = (seat) => (seat + 1) % 4;

const RANK_LABELS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const RANK_NAMES = { 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };
export const rankLabel = (card) => RANK_LABELS[rankOf(card)] || String(rankOf(card));
export const cardName = (card) =>
  `${RANK_NAMES[rankOf(card)] || rankOf(card)} of ${SUIT_NAME[suitOf(card)]}`;
export const cardText = (card) => rankLabel(card) + SUIT_SYMBOL[suitOf(card)];

export function makeDeck() {
  const deck = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push(s + r);
  return deck;
}

export function shuffle(items, rng = Math.random) {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Groups a hand by suit, low to high within a suit. The default suit order (♠ ♥ ♣ ♦)
// alternates colors; pass a different order from handSuitOrder() to display a hand.
export function sortHand(hand, order = SUITS) {
  return hand.slice().sort((a, b) =>
    order.indexOf(suitOf(a)) - order.indexOf(suitOf(b)) || rankOf(a) - rankOf(b));
}

// Suit order for displaying a hand, chosen from the 13 cards dealt so it never changes
// during the hand. Spades always come first. The default order ♠ ♥ ♣ ♦ is kept unless the
// hand is void in a suit and another order alternates colors better: void in hearts gives ♠ ♦ ♣.
export function handSuitOrder(dealt) {
  const present = SUITS.filter((s) => dealt.some((c) => suitOf(c) === s));
  const isRed = (s) => s === 'H' || s === 'D';
  const clashes = (order) => order.slice(1).filter((s, i) => isRed(s) === isRed(order[i])).length;
  const orders = (suits) => suits.length <= 1 ? [suits]
    : suits.flatMap((s) => orders(suits.filter((t) => t !== s)).map((rest) => [s, ...rest]));
  let best = present;
  for (const order of orders(present)) {
    if (present.includes('S') && order[0] !== 'S') continue;
    if (clashes(order) < clashes(best)) best = order;
  }
  return best;
}

// The cards `seat` was dealt this hand: those still held plus those already played.
export function dealtHand(state, seat) {
  return [...state.hands[seat], ...state.played.filter((p) => p.seat === seat).map((p) => p.card)];
}

// ---------------------------------------------------------------------------
// Seeds and deal IDs
// ---------------------------------------------------------------------------
//
// Every game has a seed, a short string. Hand n of the game is dealt from seededRng(`${seed}/${n}`),
// so the seed alone fixes every deal of the game, and the first dealer comes from seededRng(seed).
//
// Each deal also gets a deal ID that spells out the deal without any random number generator:
// the dealer's initial (S, W, N or E), a dash, then 26 hex digits. Read as base-4 digits, two
// per hex digit (high bits first), they give the seat (0 = South, 1 = West, 2 = North, 3 = East)
// holding each card in deck order: ♠2..♠A, ♥2..♥A, ♣2..♣A, ♦2..♦A.
// Example: "N-0000001555555aaaaaabffffff" is North dealing, with all the spades to South,
// hearts to West, clubs to North and diamonds to East.

const SEAT_INITIALS = ['S', 'W', 'N', 'E'];
const SEED_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no l, o, 0, 1

// A small, fast PRNG (FNV-1a hash of the text feeding mulberry32). Returns numbers in [0, 1).
export function seededRng(text) {
  let seed = 2166136261;
  text = String(text);
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A fresh random seed of 8 characters, using crypto randomness where it exists.
export function randomSeed(length = 8) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => SEED_ALPHABET[b % SEED_ALPHABET.length]).join('');
}

// Seeds are what a person might type into a URL: letters, digits, '-' and '_', up to 64.
export function normalizeSeed(text) {
  const seed = String(text ?? '').trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(seed) ? seed : null;
}

export function encodeDeal(hands, dealer) {
  const owner = new Map();
  hands.forEach((hand, seat) => { for (const c of hand) owner.set(c, seat); });
  const deck = makeDeck();
  if (owner.size !== 52 || hands.some((h) => h.length !== 13) || deck.some((c) => !owner.has(c))) {
    throw new Error('A deal needs four 13-card hands holding the whole deck');
  }
  let hex = '';
  for (let i = 0; i < 52; i += 2) hex += (owner.get(deck[i]) * 4 + owner.get(deck[i + 1])).toString(16);
  return `${SEAT_INITIALS[dealer]}-${hex}`;
}

// Returns { dealer, hands } (hands sorted), or null if `id` is not a valid deal ID.
export function decodeDeal(id) {
  const m = /^([SWNE])-?([0-9a-f]{26})$/i.exec(String(id ?? '').trim());
  if (!m) return null;
  const dealer = SEAT_INITIALS.indexOf(m[1].toUpperCase());
  const hands = [[], [], [], []];
  const deck = makeDeck();
  const hex = m[2].toLowerCase();
  for (let i = 0; i < 26; i++) {
    const v = parseInt(hex[i], 16);
    hands[v >> 2].push(deck[2 * i]);
    hands[v & 3].push(deck[2 * i + 1]);
  }
  if (hands.some((h) => h.length !== 13)) return null;
  return { dealer, hands: hands.map((h) => sortHand(h)) };
}

// The first dealer of a game played from `seed`.
export function firstDealer(seed) {
  return Math.floor(seededRng(seed)() * 4);
}

// The deal ID of hand `handNo` (1, 2, ...) of a game played from `seed`, before any ?deal= override.
export function dealIdFor(seed, handNo) {
  const dealer = (firstDealer(seed) + handNo - 1) % 4;
  return encodeDeal(dealHands(seededRng(`${seed}/${handNo}`)), dealer);
}

function dealHands(rng) {
  const deck = shuffle(makeDeck(), rng);
  return [0, 1, 2, 3].map((i) => sortHand(deck.slice(i * 13, i * 13 + 13)));
}

// Starts a game. The second argument picks the deals:
//  - a seed string (or nothing, for a random seed): every deal comes from the seed;
//  - a function returning numbers in [0, 1): deals are drawn from it (used by tests and the simulator).
// Pass { deal: dealId } as the third argument to play that exact deal as the first hand;
// later hands then come from the seed as usual.
export function newGame(options = {}, seedOrRng, { deal = null } = {}) {
  const rng = typeof seedOrRng === 'function' ? seedOrRng : null;
  const seed = rng ? null : (normalizeSeed(seedOrRng) ?? randomSeed());
  const fixed = deal ? decodeDeal(deal) : null;
  if (deal && !fixed) throw new Error(`Invalid deal ID ${deal}`);
  const state = {
    version: 1,
    options: { ...DEFAULT_OPTIONS, ...options },
    seed,
    startDeal: fixed ? encodeDeal(fixed.hands, fixed.dealer) : null,
    scores: [0, 0],
    bags: [0, 0],
    dealer: fixed ? fixed.dealer : rng ? Math.floor(rng() * 4) : firstDealer(seed),
    handNo: 0,
    history: [],
    winner: null,
  };
  startHand(state, rng || undefined, fixed ? fixed.hands : undefined);
  return state;
}

// Deals the next hand: from `hands` if given, else from `rng` if given, else from the game's seed.
export function startHand(state, rng, hands) {
  state.handNo += 1;
  if (!hands) {
    if (!rng && state.seed) rng = seededRng(`${state.seed}/${state.handNo}`);
    hands = dealHands(rng || Math.random);
  }
  state.hands = hands.map((h) => sortHand(h));
  state.dealId = encodeDeal(state.hands, state.dealer);
  state.bids = [null, null, null, null];
  state.blind = [false, false, false, false];
  state.tricks = [0, 0, 0, 0];
  state.turn = nextSeat(state.dealer);
  state.leader = state.turn;
  state.trick = [];
  state.trickWinner = null;
  state.spadesBroken = false;
  state.played = []; // every card played this hand, in order, for card counting
  state.completedTricks = [];
  state.lastResult = null;
  state.phase = 'bidding';
  return state;
}

export function nextHand(state, rng) {
  if (state.phase !== 'handEnd') throw new Error('Hand is not finished');
  state.dealer = nextSeat(state.dealer);
  return startHand(state, rng);
}

// Blind nil is allowed when the option is on, the bidder's team trails by at least 100,
// and the partner has not already bid blind nil.
export function canBlindNil(state, seat) {
  if (!state.options.blindNil) return false;
  const t = teamOf(seat);
  if (state.scores[1 - t] - state.scores[t] < 100) return false;
  return !state.blind[partnerOf(seat)];
}

// A bid of 0 is nil. Pass blind = true for blind nil.
export function applyBid(state, seat, bid, blind = false) {
  if (state.phase !== 'bidding') throw new Error('Not in bidding phase');
  if (seat !== state.turn) throw new Error(`Not seat ${seat}'s turn to bid`);
  if (!Number.isInteger(bid) || bid < 0 || bid > 13) throw new Error(`Invalid bid ${bid}`);
  if (blind && (bid !== 0 || !canBlindNil(state, seat))) throw new Error('Blind nil not allowed');
  state.bids[seat] = bid;
  state.blind[seat] = blind;
  state.turn = nextSeat(seat);
  if (state.bids.every((b) => b !== null)) {
    state.phase = 'playing';
    state.turn = state.leader;
  }
  return state;
}

// Spades cannot be led until broken, unless the leader holds nothing but spades.
// Followers must follow the led suit if they can; otherwise any card may be played.
export function legalPlays(state, seat) {
  const hand = state.hands[seat];
  if (state.trick.length === 0) {
    if (state.spadesBroken) return hand.slice();
    const nonSpades = hand.filter((c) => suitOf(c) !== 'S');
    return nonSpades.length ? nonSpades : hand.slice();
  }
  const led = suitOf(state.trick[0].card);
  const follow = hand.filter((c) => suitOf(c) === led);
  return follow.length ? follow : hand.slice();
}

// True if `card` beats `best`, the card currently winning the trick.
// An off-suit card wins only if it is a spade and `best` is not.
export function beats(card, best) {
  const s = suitOf(card), bs = suitOf(best);
  if (s === bs) return rankOf(card) > rankOf(best);
  return s === 'S';
}

// Returns the entry ({seat, card}) currently winning a (possibly partial) trick.
export function currentWinner(trick) {
  if (!trick.length) return null;
  let best = trick[0];
  for (const t of trick.slice(1)) if (beats(t.card, best.card)) best = t;
  return best;
}

export function applyPlay(state, seat, card) {
  if (state.phase !== 'playing') throw new Error('Not in playing phase');
  if (seat !== state.turn) throw new Error(`Not seat ${seat}'s turn to play`);
  if (!legalPlays(state, seat).includes(card)) throw new Error(`Illegal play ${card} by seat ${seat}`);
  const hand = state.hands[seat];
  hand.splice(hand.indexOf(card), 1);
  const pos = state.trick.length;
  state.played.push({
    seat,
    card,
    trickNo: state.completedTricks.length,
    pos,
    led: pos === 0 ? suitOf(card) : suitOf(state.trick[0].card),
    brokenBefore: state.spadesBroken,
  });
  state.trick.push({ seat, card });
  if (suitOf(card) === 'S') state.spadesBroken = true;
  if (state.trick.length === 4) {
    state.trickWinner = currentWinner(state.trick).seat;
    state.turn = null;
    state.phase = 'trickEnd';
  } else {
    state.turn = nextSeat(seat);
  }
  return state;
}

// Called after a completed trick has been shown; hands the lead to the winner
// and scores the hand after the thirteenth trick.
export function collectTrick(state) {
  if (state.phase !== 'trickEnd') throw new Error('No completed trick to collect');
  const winner = state.trickWinner;
  state.tricks[winner] += 1;
  state.completedTricks.push({ leader: state.trick[0].seat, cards: state.trick, winner });
  state.trick = [];
  state.trickWinner = null;
  state.leader = winner;
  state.turn = winner;
  if (state.completedTricks.length === 13) finishHand(state);
  else state.phase = 'playing';
  return state;
}

// Scores one team for one hand.
//  - Nil: +nilValue if the nil bidder takes no tricks, -nilValue otherwise (blind nil: double).
//    Tricks taken by a nil bidder do not count toward the partner's bid, but count as bags.
//  - Contract (sum of the non-nil bids): made = +10 per trick bid, +1 per overtrick (bag);
//    set = -10 per trick bid.
//  - Every 10 accumulated bags costs 100 points.
export function scoreTeam(team, bids, blind, tricks, bagsBefore, nilValue = DEFAULT_OPTIONS.nilValue) {
  const seats = [team, team + 2];
  let points = 0, bags = 0, contract = 0, taken = 0;
  const nils = [];
  for (const seat of seats) {
    if (bids[seat] === 0) {
      const value = blind[seat] ? 2 * nilValue : nilValue;
      const made = tricks[seat] === 0;
      nils.push({ seat, blind: blind[seat], made, points: made ? value : -value });
      points += made ? value : -value;
      bags += tricks[seat];
    } else {
      contract += bids[seat];
      taken += tricks[seat];
    }
  }
  let contractPoints = 0;
  let made = null;
  if (contract > 0) {
    made = taken >= contract;
    contractPoints = made ? 10 * contract : -10 * contract;
    if (made) bags += taken - contract;
  }
  points += contractPoints + bags;
  let totalBags = bagsBefore + bags;
  let bagPenalty = 0;
  while (totalBags >= BAG_LIMIT) {
    totalBags -= BAG_LIMIT;
    bagPenalty += BAG_PENALTY;
  }
  points -= bagPenalty;
  return { team, contract, taken, made, contractPoints, nils, bagsAdded: bags, bagPenalty, totalBags, points };
}

export function finishHand(state) {
  const result = {
    handNo: state.handNo,
    dealer: state.dealer,
    dealId: state.dealId,
    bids: state.bids.slice(),
    blind: state.blind.slice(),
    tricks: state.tricks.slice(),
    teams: [0, 1].map((t) =>
      scoreTeam(t, state.bids, state.blind, state.tricks, state.bags[t], nilValueOf(state.options))),
  };
  for (const t of [0, 1]) {
    state.scores[t] += result.teams[t].points;
    state.bags[t] = result.teams[t].totalBags;
  }
  result.scores = state.scores.slice();
  state.history.push(result);
  state.lastResult = result;
  state.winner = gameWinner(state);
  state.phase = state.winner === null ? 'handEnd' : 'gameOver';
  return result;
}

// The game ends when a team reaches the target score; if both do, the higher score wins.
// A tie at or above the target plays another hand.
export function gameWinner(state) {
  const [a, b] = state.scores;
  const target = state.options.target;
  if (a < target && b < target) return null;
  if (a === b) return null;
  return a > b ? 0 : 1;
}

// Team contract and trick count, excluding nil bidders (whose tricks don't count toward the bid).
export function teamProgress(state, team) {
  let contract = 0, taken = 0;
  for (const seat of [team, team + 2]) {
    if (state.bids[seat] === null || state.bids[seat] === 0) continue;
    contract += state.bids[seat];
    taken += state.tricks[seat];
  }
  return { contract, taken };
}
