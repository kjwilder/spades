// Deal review page: loads a recorded deal and steps forward and back through the bids and
// tricks with all four hands showing. The computer's choices can be recomputed at any step
// because the AI is deterministic.

import {
  suitOf, rankLabel, cardName, SUIT_SYMBOL, TEAM_NAMES, handSuitOrder, sortHand, currentWinner,
  nilValueOf,
} from './engine.js';
import {
  buildTimeline, normalizeRecord, findRecords, recordFromState, completeWithAi, compareWithAi,
  aiChoice, decodeDealId,
} from './replay.js';

const SEATS = ['You', 'West', 'North', 'East'];
const GAME_KEY = 'spades.game.v1';
const $ = (id) => document.getElementById(id);

let deals = []; // [{label, record}]
let timeline = null;
let original = null; // the recorded timeline while viewing an AI branch
let idx = 0;
let diffs = null; // Map step index -> difference from the AI, after a check
const aiCache = new Map();

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function storedJson(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function recordLabel(r, suffix = '') {
  const parts = [`Hand ${r.handNo ?? '?'}`];
  if (!r.complete) parts.push('(unfinished)');
  return parts.join(' ') + suffix;
}

// Deals saved by the game in this browser: any recorded deals, plus the current hand.
function dealsFromStorage() {
  const found = [];
  const seen = new Set();
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
  } catch { /* storage unavailable */ }
  for (const key of keys.filter((k) => k && k.startsWith('spades.'))) {
    for (const r of findRecords(storedJson(key))) {
      const id = `${r.seed ?? ''}|${r.dealId ?? ''}|${r.handNo}|${JSON.stringify(r.hands)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      found.push({ label: recordLabel(r), record: r });
    }
  }
  const state = storedJson(GAME_KEY);
  if (state && Array.isArray(state.hands)) {
    try {
      const r = recordFromState(state);
      const dup = found.some((d) => d.record.handNo === r.handNo && d.record.complete === r.complete &&
        JSON.stringify(sortAll(d.record.hands)) === JSON.stringify(sortAll(r.hands)));
      if (!dup && (r.bids.length || r.plays.length)) {
        found.push({ label: `Current game: hand ${r.handNo}${r.complete ? '' : ' (in progress)'}`, record: r });
      }
    } catch { /* no reviewable hand */ }
  }
  return found;
}

const sortAll = (hands) => hands.map((h) => sortHand(h));

// Parses pasted text or a file: JSON (a record, an exported game, a saved state) or a deal ID.
function parseInput(text) {
  const t = text.trim();
  if (!t) throw new Error('Nothing to load');
  if (/^[SWNE]-[0-9a-f]{26}$/i.test(t)) {
    decodeDealId(t);
    return [{ label: `Deal ${t} (computer at all seats)`, record: completeWithAi({ dealId: t }) }];
  }
  let data;
  try {
    data = JSON.parse(t);
  } catch {
    throw new Error('That is neither JSON nor a deal ID');
  }
  let records = findRecords(data);
  if (!records.length && data && Array.isArray(data.hands) && Array.isArray(data.played)) {
    records = [recordFromState(data)];
  }
  if (!records.length && data && (data.hands || data.dealId)) records = [normalizeRecord(data)];
  if (!records.length) throw new Error('No deal found in that JSON');
  return records.map((r) => {
    const rec = r.plays?.length || r.bids?.length ? r : completeWithAi(r);
    return { label: recordLabel(rec), record: rec };
  });
}

function setDeals(list, select = list.length - 1) {
  deals = list;
  const sel = $('deal-select');
  sel.innerHTML = '';
  deals.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = d.label;
    sel.appendChild(o);
  });
  sel.disabled = deals.length < 2;
  if (deals.length) {
    sel.value = String(select);
    openDeal(deals[select].record);
  } else {
    timeline = null;
    render();
  }
}

function openDeal(record, startAt = null) {
  original = null;
  setTimeline(buildTimeline(record), startAt);
}

function setTimeline(tl, startAt = null) {
  timeline = tl;
  diffs = null;
  aiCache.clear();
  idx = startAt ?? (tl.steps.length - 1);
  $('scrub').max = String(tl.steps.length - 1);
  $('tools-note').textContent = tl.error ? `Replay stopped: ${tl.error}` : '';
  render();
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

function makeCard(card) {
  const el = document.createElement('div');
  const suit = suitOf(card);
  el.className = `card${suit === 'H' || suit === 'D' ? ' red' : ''}`;
  el.dataset.card = card;
  el.setAttribute('aria-label', cardName(card));
  const svg = `<svg class="suit" viewBox="0 0 100 100"><use href="#suit-${suit}"/></svg>`;
  el.innerHTML =
    `<span class="index" aria-hidden="true"><span class="r">${rankLabel(card)}</span>${svg}</span>` +
    `<span class="pip" aria-hidden="true">${svg}</span>`;
  return el;
}

// Card as inline text, e.g. K♠, colored by suit.
function ct(card) {
  if (!card) return '';
  const s = suitOf(card);
  return `<span class="ct${s === 'H' || s === 'D' ? ' red' : ''}">${rankLabel(card)}${SUIT_SYMBOL[s]}</span>`;
}

const bidLabel = (bid, blind) => (bid === 0 ? (blind ? 'Blind nil' : 'Nil') : String(bid));
const byLabel = (by) => ({ human: 'you', ai: 'computer', 'ai-replay': 'computer replay' }[by] || by || '');
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function cachedAi(i) {
  if (!aiCache.has(i)) aiCache.set(i, aiChoice(timeline.steps[i].before));
  return aiCache.get(i);
}

// The state to show for the current step: the hand's result at the very end.
function viewState() {
  const step = timeline.steps[idx];
  return step.after;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  const has = !!timeline;
  for (const id of ['btn-first', 'btn-prev', 'btn-next', 'btn-last', 'btn-prev-trick', 'btn-next-trick', 'scrub', 'btn-check', 'btn-branch', 'btn-copy']) {
    $(id).disabled = !has;
  }
  if (!has) {
    $('step-info').innerHTML = '<p>No deal loaded. Play a hand in the game, or use <b>Load deal…</b> to paste a recorded deal or a deal ID.</p>';
    $('bid-log').innerHTML = '';
    $('trick-log').innerHTML = '';
    $('deal-meta').textContent = '';
    for (const el of document.querySelectorAll('.rseat')) el.innerHTML = '';
    for (const slot of document.querySelectorAll('#trick .slot')) slot.innerHTML = '';
    $('center-note').textContent = '';
    $('step-count').textContent = '';
    return;
  }
  const last = timeline.steps.length - 1;
  $('btn-first').disabled = $('btn-prev').disabled = $('btn-prev-trick').disabled = idx === 0;
  $('btn-next').disabled = $('btn-last').disabled = $('btn-next-trick').disabled = idx === last;
  $('scrub').value = String(idx);
  $('step-count').textContent = `Step ${idx} of ${last}`;
  $('btn-original').hidden = !original;
  $('btn-branch').disabled = idx === last && timeline.complete;
  renderMeta();
  renderSeats();
  renderTrick();
  renderStepInfo();
  renderBidLog();
  renderTrickLog();
}

function renderMeta() {
  const r = timeline.record;
  const bits = [];
  if (r.dealId) bits.push(`Deal ${r.dealId}`);
  if (r.seed) bits.push(`seed ${r.seed}`);
  bits.push(`${SEATS[r.dealer]} dealt`);
  bits.push(`score ${r.scoresBefore[0]}–${r.scoresBefore[1]}, bags ${r.bagsBefore[0]}/${r.bagsBefore[1]}`);
  bits.push(`to ${r.options.target}, nil ${nilValueOf(r.options)}`);
  if (original) bits.unshift('AI branch');
  $('deal-meta').textContent = bits.join(' · ');
}

function renderSeats() {
  const view = viewState();
  const record = timeline.record;
  const step = timeline.steps[idx];
  const showPlayed = $('show-played').checked;
  const toAct = view.phase === 'bidding' || view.phase === 'playing' ? view.turn : null;
  for (const el of document.querySelectorAll('.rseat')) {
    const seat = Number(el.dataset.seat);
    const dealt = record.hands[seat];
    const order = handSuitOrder(dealt);
    el.innerHTML = '';
    el.classList.toggle('active', toAct === seat);
    el.classList.toggle('acted', step.kind !== 'deal' && step.seat === seat);

    const label = document.createElement('div');
    label.className = 'seat-label';
    const bid = view.bids[seat];
    let tally = '';
    if (bid !== null) {
      tally = view.phase === 'bidding'
        ? `Bid <b>${bidLabel(bid, view.blind[seat])}</b>`
        : bid === 0
          ? `<span class="nil${view.tricks[seat] ? ' failed' : ''}">${bidLabel(0, view.blind[seat])}</span> won <b>${view.tricks[seat]}</b>`
          : `Won <b>${view.tricks[seat]}</b> of <b>${bid}</b>`;
    }
    label.innerHTML = `<span class="seat-name">${SEATS[seat]}</span>` +
      (record.dealer === seat ? '<span class="dealer-chip">D</span>' : '') +
      `<span class="seat-info">${tally}</span>`;
    el.appendChild(label);

    const hand = document.createElement('div');
    hand.className = 'mini-hand';
    const held = new Set(view.hands[seat]);
    let prev = null;
    for (const card of sortHand(dealt, order)) {
      const gone = !held.has(card);
      if (gone && !showPlayed) continue;
      const c = makeCard(card);
      if (gone) c.classList.add('gone');
      if (prev && suitOf(card) !== prev) c.classList.add('new-suit');
      prev = suitOf(card);
      hand.appendChild(c);
    }
    el.appendChild(hand);
  }
}

function renderTrick() {
  const view = viewState();
  const step = timeline.steps[idx];
  const winner = view.phase === 'trickEnd' || view.phase === 'handEnd' || view.phase === 'gameOver'
    ? currentWinner(view.trick) : null;
  // After the hand is scored the last trick has been collected; show it from the record.
  const cards = view.trick.length ? view.trick : (view.completedTricks.at(-1)?.cards ?? []);
  for (let seat = 0; seat < 4; seat++) {
    const slot = document.querySelector(`#trick .slot-${seat}`);
    slot.innerHTML = '';
    const entry = step.kind === 'play' ? cards.find((t) => t.seat === seat) : null;
    if (!entry) continue;
    const el = makeCard(entry.card);
    if (winner && winner.seat === seat) el.classList.add('win');
    if (step.seat === seat) el.classList.add('just');
    slot.appendChild(el);
  }
  let note = '';
  if (step.kind === 'deal') note = `${SEATS[(timeline.record.dealer + 1) % 4]} bids first.`;
  else if (step.kind === 'bid') note = `${SEATS[step.seat]} bids ${bidLabel(step.bid, step.blind).toLowerCase()}.`;
  else if (view.phase === 'trickEnd') note = `${SEATS[view.trickWinner]} wins trick ${step.trickNo + 1}.`;
  $('center-note').textContent = note;
}

function aiBlock(ai) {
  if (!ai || typeof ai !== 'object') return '';
  const rows = [];
  for (const [k, v] of Object.entries(ai)) {
    if (k === 'search' && v && typeof v === 'object') {
      const cands = (v.candidates || []).map((c) =>
        `<li${c.card === v.chosen ? ' class="chosen"' : ''}>${ct(c.card)} <span class="num"${typeof c.se === 'number' ? ' title="± is the standard error of its gain over the rule pick"' : ''}>${typeof c.avg === 'number' ? signed(Math.round(c.avg * 10) / 10) : esc(c.avg)}${typeof c.se === 'number' ? ` ±${Math.round(c.se * 10) / 10}` : ''}</span></li>`).join('');
      const test = typeof v.z === 'number' && v.z > 0 ? ` and ${v.z} standard errors` : '';
      rows.push(`<dt>search</dt><dd>${v.samples ?? '?'} deals${v.exact ? ' (each solved exactly)' : ''}, margin ${v.margin ?? '?'}${test}${cands ? `<ul class="cands">${cands}</ul>` : ''}</dd>`);
    } else if (k === 'bidSearch' && v && typeof v === 'object') {
      const cands = (v.candidates || []).map((c) =>
        `<li${c.bid === v.chosen ? ' class="chosen"' : ''}>${c.bid === 0 ? 'nil' : esc(c.bid)} <span class="num">${typeof c.avg === 'number' ? signed(Math.round(c.avg * 10) / 10) : esc(c.avg)}</span></li>`).join('');
      rows.push(`<dt>simulation</dt><dd>${v.samples ?? '?'} deals${cands ? `<ul class="cands">${cands}</ul>` : ''}</dd>`);
    } else if (typeof v === 'string' && /^[SHCD]([2-9]|1[0-4])$/.test(v)) {
      rows.push(`<dt>${k === 'ruleCard' ? 'rule pick' : esc(k)}</dt><dd>${ct(v)}</dd>`);
    } else if (k === 'nilSeat' && SEATS[v]) {
      rows.push(`<dt>nil seat</dt><dd>${SEATS[v]}</dd>`);
    } else {
      const val = typeof v === 'number' ? Math.round(v * 100) / 100 : typeof v === 'object' ? JSON.stringify(v) : v;
      rows.push(`<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`);
    }
  }
  return `<details class="recorded-ai" open><summary>Recorded AI reasoning</summary><dl>${rows.join('')}</dl></details>`;
}

function renderStepInfo() {
  const step = timeline.steps[idx];
  const r = timeline.record;
  let html = '';
  if (step.kind === 'deal') {
    html = `<h2>The deal</h2><p>${SEATS[r.dealer]} dealt. All four hands are shown face up.` +
      ` Use ◀ ▶ or the arrow keys to step through.</p>`;
  } else {
    const who = SEATS[step.seat];
    const by = byLabel(step.by);
    const what = step.kind === 'bid'
      ? `${who} bid <b>${bidLabel(step.bid, step.blind)}</b>`
      : `${who} played ${ct(step.card)}`;
    const where = step.kind === 'bid' ? 'Bidding' : `Trick ${step.trickNo + 1}, card ${step.before.trick.length + 1}`;
    html = `<h2>${where}</h2><p>${what}${by ? ` <span class="by">${esc(by)}</span>` : ''}.</p>`;
    const ai = cachedAi(idx);
    if (ai) {
      const same = step.kind === 'bid' ? ai.bid === step.bid && ai.blind === step.blind : ai.card === step.card;
      const aiText = step.kind === 'bid' ? `<b>${bidLabel(ai.bid, ai.blind)}</b>` : ct(ai.card);
      const rule = step.kind === 'play' && ai.ruleCard !== ai.card ? ` (the rules alone pick ${ct(ai.ruleCard)}; the look-ahead changed it)` : '';
      const isComputer = step.by !== 'human' && step.seat !== 0;
      const cls = same ? 'agree' : isComputer ? 'warn' : 'differ';
      const verdict = same
        ? `The AI makes the same choice here${rule}.`
        : isComputer
          ? `The AI now chooses ${aiText}${rule}, not what was recorded. The AI code has changed since this deal was played.`
          : `The AI would choose ${aiText} here${rule}.`;
      html += `<p class="verdict ${cls}">${verdict}</p>`;
    }
    html += aiBlock(step.ai);
  }
  if (idx === timeline.steps.length - 1 && timeline.final) html += resultHtml(timeline.final.lastResult);
  else if (idx === timeline.steps.length - 1 && !timeline.complete && !timeline.error) {
    html += '<p class="note">The record ends here. <b>Let the AI play on from here</b> finishes the hand.</p>';
  }
  $('step-info').innerHTML = html;
}

function resultHtml(res) {
  const rows = [0, 1].map((t) => {
    const x = res.teams[t];
    const parts = [];
    if (x.contract) parts.push(x.made ? `made ${x.contract}` : `set (${x.taken} of ${x.contract})`);
    for (const n of x.nils) parts.push(`${SEATS[n.seat]} ${n.blind ? 'blind nil' : 'nil'} ${n.made ? 'made' : 'failed'}`);
    if (x.bagsAdded) parts.push(`${x.bagsAdded} bag${x.bagsAdded > 1 ? 's' : ''}`);
    if (x.bagPenalty) parts.push(`bag penalty −${x.bagPenalty}`);
    return `<tr><td class="${t ? 'them' : 'us'}">${TEAM_NAMES[t]}</td><td>${parts.join(', ') || '—'}</td><td>${signed(x.points)}</td><td>${res.scores ? res.scores[t] : ''}</td></tr>`;
  });
  return `<h3>Result</h3><table class="results"><thead><tr><th>Team</th><th></th><th>Hand</th><th>Total</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function renderBidLog() {
  const r = timeline.record;
  const first = (r.dealer + 1) % 4;
  const order = [0, 1, 2, 3].map((i) => (first + i) % 4);
  const cells = order.map((seat, i) => {
    const si = 1 + i;
    const step = timeline.steps[si];
    if (!step || step.kind !== 'bid') return `<td class="future">—</td>`;
    const cls = [si === idx ? 'current' : '', si > idx ? 'future' : '', diffs?.has(si) ? 'diff' : ''].join(' ');
    return `<td class="${cls}"><button type="button" class="jump" data-step="${si}">${bidLabel(step.bid, step.blind)}</button></td>`;
  });
  $('bid-log').innerHTML = `<table class="log"><thead><tr>${order.map((s) => `<th>${SEATS[s]}</th>`).join('')}</tr></thead><tbody><tr>${cells.join('')}</tr></tbody></table>`;
}

function renderTrickLog() {
  const byTrick = [];
  timeline.steps.forEach((s, i) => {
    if (s.kind !== 'play') return;
    (byTrick[s.trickNo] ||= []).push({ ...s, index: i });
  });
  const rows = byTrick.map((plays, t) => {
    const done = plays.length === 4 ? currentWinner(plays.map((p) => ({ seat: p.seat, card: p.card }))) : null;
    const cells = [0, 1, 2, 3].map((seat) => {
      const p = plays.find((x) => x.seat === seat);
      if (!p) return '<td></td>';
      const cls = [
        p.index === idx ? 'current' : '', p.index > idx ? 'future' : '',
        done && done.seat === seat ? 'won' : '', diffs?.has(p.index) ? 'diff' : '',
        plays[0].seat === seat ? 'led' : '',
      ].join(' ');
      return `<td class="${cls}"><button type="button" class="jump" data-step="${p.index}">${ct(p.card)}</button></td>`;
    });
    return `<tr><th>${t + 1}</th>${cells.join('')}</tr>`;
  });
  $('trick-log').innerHTML = rows.length
    ? `<table class="log"><thead><tr><th>#</th>${SEATS.map((s) => `<th>${s}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>
       <p class="note">▸ led · underlined won${diffs?.size ? ' · ⚠ differs from the AI' : ''}</p>`
    : '<p class="note">No cards played.</p>';
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

function go(i) {
  if (!timeline) return;
  idx = Math.max(0, Math.min(timeline.steps.length - 1, i));
  render();
}

const endsTrick = (i) => timeline.steps[i].kind === 'play' && timeline.steps[i].after.phase === 'trickEnd';
const lastBid = () => timeline.steps.findLastIndex((s) => s.kind !== 'play');

function nextTrick() {
  for (let i = idx + 1; i < timeline.steps.length; i++) if (endsTrick(i) || i === lastBid()) return go(i);
  go(timeline.steps.length - 1);
}

function prevTrick() {
  for (let i = idx - 1; i > 0; i--) if (endsTrick(i) || i === lastBid()) return go(i);
  go(0);
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

function checkAll() {
  const btn = $('btn-check');
  btn.disabled = true;
  $('tools-note').textContent = 'Recomputing every decision…';
  setTimeout(() => {
    const found = compareWithAi(timeline);
    diffs = new Map(found.map((d) => [d.index, d]));
    const comp = found.filter((d) => d.by !== 'human' && d.seat !== 0).length;
    const mine = found.length - comp;
    const parts = [];
    parts.push(comp ? `${comp} computer decision${comp > 1 ? 's' : ''} no longer match the AI (the code has changed since).` : 'Every computer decision matches the current AI.');
    if (mine) parts.push(`You differed from the AI ${mine} time${mine > 1 ? 's' : ''}.`);
    else if (timeline.steps.some((s) => s.seat === 0 && s.kind !== 'deal')) parts.push('You made the same choices as the AI.');
    $('tools-note').textContent = parts.join(' ') + (found.length ? ' Marked ⚠ in the logs.' : '');
    btn.disabled = false;
    render();
  }, 20);
}

function branch() {
  try {
    const rec = completeWithAi(timeline.record, idx);
    const from = idx;
    if (!original) original = { timeline, idx };
    setTimeline(buildTimeline(rec), from);
    $('tools-note').textContent = `From step ${from} on, the computer plays all four seats. Step forward to see how it goes.`;
  } catch (e) {
    $('tools-note').textContent = e.message;
  }
}

function backToOriginal() {
  if (!original) return;
  const { timeline: tl, idx: at } = original;
  original = null;
  setTimeline(tl, at);
}

async function copyDeal() {
  const text = JSON.stringify(timeline.record, null, 1);
  try {
    await navigator.clipboard.writeText(text);
    $('tools-note').textContent = 'Deal copied to the clipboard as JSON.';
  } catch {
    $('tools-note').textContent = 'Could not copy to the clipboard.';
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

$('btn-back').addEventListener('click', () => { location.href = './'; }); // a button: see the replay buttons in ui.js
$('btn-first').addEventListener('click', () => go(0));
$('btn-prev').addEventListener('click', () => go(idx - 1));
$('btn-next').addEventListener('click', () => go(idx + 1));
$('btn-last').addEventListener('click', () => go(Infinity));
$('btn-prev-trick').addEventListener('click', prevTrick);
$('btn-next-trick').addEventListener('click', nextTrick);
$('scrub').addEventListener('input', (e) => go(Number(e.target.value)));
$('show-played').addEventListener('change', render);
$('btn-check').addEventListener('click', checkAll);
$('btn-branch').addEventListener('click', branch);
$('btn-original').addEventListener('click', backToOriginal);
$('btn-copy').addEventListener('click', copyDeal);
$('deal-select').addEventListener('change', (e) => openDeal(deals[Number(e.target.value)].record));

document.addEventListener('click', (e) => {
  const b = e.target.closest('button.jump');
  if (b) go(Number(b.dataset.step));
});

document.addEventListener('keydown', (e) => {
  if (!timeline || e.target.closest('textarea, input:not([type=range]), select, dialog[open]')) return;
  const keys = {
    ArrowRight: () => (e.shiftKey ? nextTrick() : go(idx + 1)),
    ArrowLeft: () => (e.shiftKey ? prevTrick() : go(idx - 1)),
    PageDown: nextTrick,
    PageUp: prevTrick,
    Home: () => go(0),
    End: () => go(Infinity),
  };
  if (keys[e.key]) {
    e.preventDefault();
    keys[e.key]();
  }
});

$('btn-load').addEventListener('click', () => {
  $('load-error').textContent = '';
  $('dlg-load').showModal();
});
$('load-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) $('load-text').value = await f.text();
});
$('dlg-load').addEventListener('close', () => {
  if ($('dlg-load').returnValue !== 'load') return;
  try {
    setDeals(parseInput($('load-text').value), 0);
  } catch (err) {
    $('load-error').textContent = err.message;
    $('dlg-load').showModal();
  }
});

// Start: ?deal=<deal ID> plays that deal out with the computer at every seat; otherwise
// show the deals this browser has saved, newest last.
function start() {
  const params = new URLSearchParams(location.search);
  const id = params.get('deal');
  let problem = '';
  try {
    if (id) return setDeals(parseInput(id), 0);
  } catch (e) {
    problem = e.message;
  }
  setDeals(dealsFromStorage());
  if (problem) $('tools-note').textContent = problem;
}

start();
