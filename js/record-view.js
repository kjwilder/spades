// HTML views of a hand's result and of a deal record, for the game's dialogs.
// Plain string builders with no DOM access, so they can be tested in Node.

import { SUIT_SYMBOL, SUITS, SEAT_NAMES, TEAM_NAMES, suitOf, rankLabel, BAG_LIMIT, BAG_PENALTY } from './engine.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const pts = (n) => `<span class="pts${n < 0 ? ' neg' : ''}">${signed(n)}</span>`;
const TEAM_CLASS = ['us', 'them'];
// Suit symbols drawn from the page's SVG sprites: as text, some systems draw ♥ and ♦ as emoji.
const sym = (suit) => `<svg class="sym-svg" viewBox="0 0 100 100" role="img" aria-label="${SUIT_SYMBOL[suit]}"><use href="#suit-${suit}"/></svg>`;
const SEAT_ORDER = [0, 1, 2, 3]; // play order clockwise: You, West, North, East
const possessive = (seat) => (seat === 0 ? 'Your' : `${SEAT_NAMES[seat]}'s`);

// A card as text, coloured by suit: 10♥.
export function cardHtml(card, extra = '') {
  const s = suitOf(card);
  return `<span class="c suit-${s}${extra ? ` ${extra}` : ''}">${rankLabel(card)}${sym(s)}</span>`;
}

const bidLabel = (bid, blind) => (bid === 0 ? (blind ? 'Blind nil' : 'Nil') : String(bid));

// ---------------------------------------------------------------------------
// Hand result: one card per team, reading top to bottom like a receipt.
// ---------------------------------------------------------------------------

export function resultHtml(result) {
  return `<div class="team-results">${[0, 1].map((t) => teamResult(result, t)).join('')}</div>`;
}

function teamResult(result, t) {
  const team = result.teams[t];
  const seats = [t, t + 2];
  const nilSeats = new Set(team.nils.map((n) => n.seat));
  const players = seats.map((s) => {
    const bid = result.bids[s];
    const won = result.tricks[s];
    let mark = '';
    if (nilSeats.has(s)) mark = won ? '<span class="bad">✗</span>' : '<span class="good">✓</span>';
    return `<tr><th scope="row">${SEAT_NAMES[s]}</th><td>${bidLabel(bid, result.blind[s])}</td><td>${won} ${mark}</td></tr>`;
  }).join('');

  const lines = [];
  if (team.contract) {
    const label = team.made
      ? `Made contract of ${team.contract} <small>(took ${team.taken})</small>`
      : `Set: bid ${team.contract}, took ${team.taken}`;
    lines.push([label, team.contractPoints]);
  }
  for (const n of team.nils) {
    lines.push([`${possessive(n.seat)} ${n.blind ? 'blind nil' : 'nil'} ${n.made ? 'made' : 'failed'}`, n.points]);
  }
  if (team.bagsAdded) lines.push([`${team.bagsAdded} bag${team.bagsAdded > 1 ? 's' : ''}`, team.bagsAdded]);
  if (team.bagPenalty) lines.push([`Bag penalty <small>(${BAG_LIMIT} bags)</small>`, -team.bagPenalty]);
  if (!lines.length) lines.push(['No score', 0]);

  const before = result.scores[t] - team.points;
  return `<section class="team-result team-${TEAM_CLASS[t]}">
    <header><h3>${TEAM_NAMES[t]}</h3>${pts(team.points)}</header>
    <table class="tr-players">
      <thead><tr><th></th><th>Bid</th><th>Won</th></tr></thead>
      <tbody>${players}</tbody>
    </table>
    <ul class="tr-lines">${lines.map(([label, n]) => `<li><span>${label}</span>${pts(n)}</li>`).join('')}</ul>
    <footer>
      <div class="tr-total"><span>Score</span><span><small>${before} →</small> <b>${result.scores[t]}</b></span></div>
      <div class="tr-bags"><span>Bags</span>${bagMeter(team.totalBags)}</div>
    </footer>
  </section>`;
}

function bagMeter(bags) {
  const n = Math.max(0, Math.min(BAG_LIMIT, bags));
  const dots = Array.from({ length: BAG_LIMIT }, (_, i) => `<i${i < n ? ' class="on"' : ''}></i>`).join('');
  return `<span class="bag-meter" title="${bags} of ${BAG_LIMIT} bags: every ${BAG_LIMIT} bags cost ${BAG_PENALTY} points">${dots}<b>${bags}</b></span>`;
}

// ---------------------------------------------------------------------------
// Deal record
// ---------------------------------------------------------------------------

const num = (n) => (typeof n === 'number' ? String(Math.round(n * 10) / 10) : n === 'Infinity' || n === null ? '∞' : esc(n));
const avg = (n) => { const r = Math.round(n * 10) / 10; return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '0'; };

export function recordHtml(r) {
  const parts = [];
  parts.push(recordMeta(r));
  if (r.result) parts.push(section('Result', resultHtml(r.result)));
  parts.push(section('Hands as dealt', handsDiagram(r)));
  parts.push(section('Bidding', biddingHtml(r)));
  if (r.plays.length) parts.push(section('Play', playHtml(r), '<button type="button" class="link rv-expand">Show all reasoning</button>'));
  if (r.dealId || r.seed) {
    const ids = [];
    if (r.dealId) ids.push(`Deal <code>${esc(r.dealId)}</code>`);
    if (r.seed) ids.push(`Game seed <code>${esc(r.seed)}</code>`);
    parts.push(`<p class="note game-id">${ids.join(' · ')}</p>`);
  }
  return `<div class="rv">${parts.join('')}</div>`;
}

const section = (title, body, extra = '') =>
  `<section class="rv-section"><div class="rv-head"><h3>${title}</h3>${extra}</div>${body}</section>`;

function recordMeta(r) {
  const o = r.options;
  const bags = r.bagsBefore;
  const score = [0, 1].map((t) =>
    `<span class="${TEAM_CLASS[t]}">${TEAM_NAMES[t]} <b>${r.scoresBefore[t]}</b>${bags ? ` <small>(${bags[t]} bag${bags[t] === 1 ? '' : 's'})</small>` : ''}</span>`).join(' · ');
  const chips = [
    `Hand ${r.handNo}${r.complete ? '' : ' <em>in progress</em>'}`,
    `Dealer ${SEAT_NAMES[r.dealer]}`,
    `Game to ${o.target}`,
    `Nil ${o.nilValue}`,
    `Blind nil ${o.blindNil ? 'on' : 'off'}`,
  ];
  return `<div class="rv-meta">
    <div class="rv-chips">${chips.map((c) => `<span>${c}</span>`).join('')}</div>
    <div class="rv-before"><span class="lbl">Score before</span> ${score}</div>
  </div>`;
}

function handsDiagram(r) {
  const hand = (s) => {
    const rows = SUITS.map((suit) => {
      const cards = r.hands[s].filter((c) => suitOf(c) === suit).reverse().map(rankLabel);
      return `<div class="rv-suit suit-${suit}">${sym(suit)}${cards.length ? cards.join(' ') : '<span class="void">—</span>'}</div>`;
    }).join('');
    const tag = s === r.dealer ? ' <small class="dealer-chip">D</small>' : '';
    return `<div class="rv-hand rv-hand-${s} ${TEAM_CLASS[s % 2]}"><div class="rv-seat">${SEAT_NAMES[s]}${tag}</div>${rows}</div>`;
  };
  return `<div class="rv-hands">${[2, 1, 3, 0].map(hand).join('')}<div class="rv-compass" aria-hidden="true">N<br>W&nbsp;&nbsp;&nbsp;E<br>S</div></div>`;
}

// Candidate chips: each option with its average score, the chosen one highlighted.
function chips(list, chosen, label) {
  return `<div class="rv-cands">${list.map((c) => {
    const on = c.key === chosen;
    return `<span class="cand${on ? ' chosen' : ''}"${c.title ? ` title="${esc(c.title)}"` : ''}>${label(c)} <b>${avg(c.avg)}</b>${typeof c.se === 'number' ? `<small>±${num(c.se)}</small>` : ''}</span>`;
  }).join('')}</div>`;
}

function biddingHtml(r) {
  if (!r.bids.length) return '<p class="note">No bids yet.</p>';
  const rows = r.bids.map((b) => {
    const ai = b.ai || {};
    const human = b.by === 'human';
    const badges = [];
    if (human) badges.push('<span class="badge human">You</span>');
    if (human && ai.suggested !== undefined && ai.suggested !== b.bid) {
      badges.push(`<span class="badge diff">computer: ${bidLabel(ai.suggested, false)}</span>`);
    }
    const facts = [];
    if (ai.estimate !== undefined) facts.push(`estimate <b>${num(ai.estimate)}</b> tricks`);
    if (ai.adjusted !== undefined && ai.adjusted !== ai.estimate) facts.push(`adjusted <b>${num(ai.adjusted)}</b>`);
    if (ai.nilDanger !== undefined) facts.push(`nil danger <b>${num(ai.nilDanger)}</b>${ai.nilLimit !== undefined ? ` <small>(limit ${num(ai.nilLimit)})</small>` : ''}`);
    // The reason string repeats the simulation summary that the chips show.
    const notes = (ai.reason || '').split('; ').filter((p) => p && !(ai.bidSearch && p.startsWith('simulation over')));
    let sim = '';
    if (ai.bidSearch) {
      const bs = ai.bidSearch;
      const chosen = bs.chosen ?? (human ? ai.suggested : b.bid);
      sim = `<div class="rv-sim"><span class="lbl">Simulated ${bs.samples} deals${bs.ruleBid !== undefined ? `, rules said ${bidLabel(bs.ruleBid, false)}` : ''}:</span>${
        chips(bs.candidates.map((c) => ({ ...c, key: c.bid })), chosen, (c) => bidLabel(c.bid, false))}</div>`;
    }
    return `<div class="rv-bid">
      <div class="rv-who ${TEAM_CLASS[b.seat % 2]}">${SEAT_NAMES[b.seat]}</div>
      <div class="rv-bidval">${bidLabel(b.bid, b.blind)}</div>
      <div class="rv-why">
        ${badges.length ? `<div class="rv-badges">${badges.join('')}</div>` : ''}
        ${facts.length ? `<div>${facts.join(' · ')}</div>` : ''}
        ${notes.length ? `<div class="rv-notes">${notes.map(esc).join(' · ')}</div>` : ''}
        ${sim}
      </div>
    </div>`;
  });
  return `<div class="rv-bids">${rows.join('')}</div>`;
}

function playHtml(r) {
  const lastTrick = r.plays[r.plays.length - 1].trick;
  const taken = [0, 0];
  const out = [];
  out.push(`<div class="rv-trick-head" aria-hidden="true"><span>#</span>${SEAT_ORDER.map((s) => `<span class="${TEAM_CLASS[s % 2]}">${SEAT_NAMES[s]}</span>`).join('')}<span>Won by</span><span>Tricks</span></div>`);
  for (let t = 0; t <= lastTrick; t++) {
    const cards = r.plays.filter((p) => p.trick === t);
    const done = r.tricks[t];
    if (done) taken[done.winner % 2]++;
    const bySeat = Object.fromEntries(cards.map((p) => [p.seat, p]));
    const cells = SEAT_ORDER.map((s) => {
      const p = bySeat[s];
      if (!p) return '<span class="cell empty">·</span>';
      const cls = ['cell'];
      if (p === cards[0]) cls.push('led');
      if (done && done.winner === s) cls.push('won');
      const diff = p.by === 'human' && p.ai?.suggested && p.ai.suggested !== p.card;
      const flag = diff ? `<sup class="diff" title="The computer would have played ${rankLabel(p.ai.suggested)}${SUIT_SYMBOL[suitOf(p.ai.suggested)]}">≠</sup>` : '';
      return `<span class="${cls.join(' ')}">${cardHtml(p.card)}${flag}</span>`;
    }).join('');
    const winner = done ? `<span class="${TEAM_CLASS[done.winner % 2]}">${SEAT_NAMES[done.winner]}</span>` : '<span class="muted">…</span>';
    const tally = `<span class="tally"><span class="us">${taken[0]}</span>–<span class="them">${taken[1]}</span></span>`;
    out.push(`<details class="rv-trick">
      <summary><span class="tno">${t + 1}</span>${cells}${winner}${tally}</summary>
      <div class="rv-reasons">${cards.map(playReason).join('')}</div>
    </details>`);
  }
  return `<div class="rv-tricks">${out.join('')}</div>
    <p class="note">Underlined: led the trick. Highlighted: won it. <sup class="diff">≠</sup> the computer would have played another card. Click a trick for the reasoning behind each card.</p>`;
}

function playReason(p) {
  const ai = p.ai || {};
  const badges = [];
  if (p.by === 'human') badges.push('<span class="badge human">You</span>');
  if (ai.mode) badges.push(`<span class="badge">${ai.mode === 'attack nil' && ai.nilSeat !== undefined ? `attack ${possessive(ai.nilSeat).toLowerCase()} nil` : esc(ai.mode)}</span>`);
  if (ai.search?.overrodeRule) badges.push('<span class="badge warn">overrode the rules</span>');
  if (ai.search?.exact) badges.push('<span class="badge">solved exactly</span>');
  const lines = [];
  if (p.by === 'human' && ai.suggested) {
    lines.push(ai.suggested === p.card ? 'Computer agrees.' : `Computer would play ${cardHtml(ai.suggested)}.`);
  }
  if (ai.want && ai.mode !== 'only legal card') {
    lines.push(`Team wants to <b>${esc(ai.want)}</b>: needs ${ai.need}, opponents need ${ai.oppNeed}.`);
  }
  if (ai.ruleCard && ai.ruleCard !== (ai.suggested || p.card)) lines.push(`Rules chose ${cardHtml(ai.ruleCard)}.`);
  let sim = '';
  if (ai.search) {
    const chosen = ai.search.chosen || ai.suggested || p.card;
    sim = `<div class="rv-sim"><span class="lbl">Search over ${ai.search.samples} deals:</span>${
      chips(ai.search.candidates.map((c) => ({ ...c, key: c.card })), chosen, (c) => cardHtml(c.card))}</div>`;
  }
  return `<div class="rv-reason">
    <div class="rv-who ${TEAM_CLASS[p.seat % 2]}">${SEAT_NAMES[p.seat]}</div>
    <div class="rv-card">${cardHtml(p.card)}</div>
    <div class="rv-why">
      ${badges.length ? `<div class="rv-badges">${badges.join('')}</div>` : ''}
      ${lines.length ? `<div>${lines.join(' ')}</div>` : ''}
      ${sim}
    </div>
  </div>`;
}
