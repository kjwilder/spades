# Spades

Play Spades in your browser: you and a computer partner (North) against two computer opponents (West and East).

**Play at <https://kjwilder.github.io/spades/>**

## Features

- Standard partnership Spades: bidding, nil (worth 50 or 100), blind nil (optional, off by default), breaking spades, bags and the 10-bag penalty
- Computer players that bid from hand strength and table position (bidding lower behind a partner's big bid, since the partners' tricks come out of the same 13, and near the end bidding only the contract that wins the game), count cards, cover a partner's nil, attack an opponent's nil, try to set the other team, and avoid bags once their contract is safe. Before each play they deal the unseen cards at random a few dozen times (favoring deals that fit everyone's bids and the usual choice between touching cards: lead the highest, follow with the lowest) and play the hand out to check which card does best, solving the last five tricks exactly; they never look at the real hands. Bids work the same way: the computer deals the other hands to fit the bids already made, plays each one out with its usual bid, the bids around it and nil, and changes its bid only when another one clearly scores better
- Hints for bids and plays, last-trick review, and a per-hand score sheet
- Deal records: every bid and card of each hand, with the computer players' reasoning (bid estimates, which rule chose each card, and the look-ahead search's score for every candidate), plus what the computer would have bid or played in your place. Open **Record** to read a hand laid out by section (result, hands, bids, and a trick grid whose rows open to show each card's reasoning), copy it as text, or download one hand or the whole game as JSON
- Game to 200, 300 or 500 points; computer speed adjustable from normal up to fast in 10% steps
- Your hand keeps the same suit order all hand, with spades on the left
- The game is saved in the browser, so a reload picks up where you left off
- Every game has a seed that fixes all of its deals, and every hand has a deal ID that spells out the deal; both are on the score sheet
- A **deal review** page (`review.html`, the **Review** button) that steps forward and back through a hand's bids and tricks with all four hands face up, shows the computer's recorded reasoning, recomputes what the AI would choose at each step, and can let the AI play on from any point
- Works on phones and desktops; no build step or dependencies

## Seeds and deal IDs

Add `?seed=<seed>` to the address to play a game whose deals all come from that seed (letters, digits, `-` and `_`); without one, each new game gets a random seed.
Add `?deal=<deal ID>` to play one exact deal as the first hand (add `&seed=` too to fix the later hands).
Reloading the same address resumes the game; **New game** drops the parameters and picks a new random seed.

A deal ID such as `N-0000001555555aaaaaabffffff` is the dealer's initial (S, W, N or E), a dash, and 26 hex digits.
Each hex digit is two base-4 digits, high bits first, giving the seat (0 = South, 1 = West, 2 = North, 3 = East) that holds each card in the order ♠2…♠A, ♥2…♥A, ♣2…♣A, ♦2…♦A.
That example has North dealing, with all the spades to South, hearts to West, clubs to North and diamonds to East.

## Rules summary

Each player is dealt 13 cards and bids how many tricks they expect to win; partners' bids add up to the team contract.
Players must follow the suit led if they can; spades are trumps and can't be led until they have been broken.
A made contract scores 10 per trick bid plus 1 per extra trick (bag); a failed contract loses 10 per trick bid.
Nil scores ±50 by default, or ±100 if chosen in Settings; blind nil scores double. Every 10 bags costs 100 points. The full rules are in the game's **Rules** dialog.

## Development

The site is plain HTML, CSS and ES modules:

| File | Purpose |
| --- | --- |
| `index.html`, `css/style.css` | Page and layout |
| `js/engine.js` | Rules: dealing, legal plays, trick winners, scoring (no DOM) |
| `js/ai.js` | Computer bidding and card play |
| `js/record.js` | Deal records and their JSON and text export |
| `js/record-view.js` | HTML views of a hand's result and a deal record (no DOM) |
| `js/ui.js` | Rendering and the game loop |
| `js/theme.js` | Applies the saved light or dark theme before the page paints (both pages) |
| `js/replay.js` | Replays a recorded deal step by step and recomputes the AI's choices (no DOM) |
| `review.html`, `js/review.js`, `css/review.css` | The deal review page |

ES modules don't load from `file://`, so serve the folder locally:

```sh
npm start            # python3 -m http.server 8000, then open http://localhost:8000
npm test             # rules, scoring and AI unit tests (Node 18+)
npm run sim -- 500   # play 500 computer-only games and print bidding/nil statistics
node tests/sim.js 300 random   # AI team vs a team playing random legal cards
node tests/sim.js 50 search --swap   # look-ahead player (used in the game) vs the rule-based player alone; slow
node tests/sim.js 20 search-both     # all four seats use the look-ahead player, as in the game
node tests/sim.js 300 bid --swap     # simulated bidding (used in the game) vs rule-based bidding, both playing by the rules
node tests/sim.js 40 bid-search --swap   # the same, with every seat playing by look-ahead search; slow
```

The search modes also report how the look-ahead player decides: how many of its plays it actually searched, how many deals it tried each time, how often (and by how many estimated points) it overrode the rule-based card, and how long each play took.
`--swap` plays every seed twice with the teams' players swapped, so both get the same deals and the margin between them is much less noisy; results are then totaled by player (`search`, `rules`) instead of by team.
`--seed=N` changes the first seed (default 1000), `--jobs=N` sets how many games run at once in worker threads (the search modes use every core by default), and `--json` prints the totals as JSON.

## Reviewing a deal

Open **Review** from the game (or `review.html`). It lists the deals saved in this browser, including the hand in progress. **Load deal…** takes a pasted or saved deal record (JSON, format `spades-deal`, or an exported game with several deals) or a bare deal ID; `review.html?deal=<deal ID>` does the same from a link. A deal ID alone is played out by the computer at all four seats.

- ◀ ▶ (or the arrow keys) step one bid or card; ⏪ ⏩ (Shift+arrows, Page Up/Down) jump a trick; click any bid or card in the logs to jump to it.
- Each step says whether the current AI makes the same choice there, including the rule-based pick when the look-ahead search overrode it.
- **Check every decision against the AI** recomputes the whole hand and marks every step where the record and the AI differ. For a computer seat that means the AI code has changed since the deal was played.
- **Let the AI play on from here** branches the deal: the computer plays all four seats from the current step to the end.

## Deploying

GitHub Pages serves the repository root of the `main` branch (Settings → Pages → Deploy from a branch → `main` / `/ (root)`).
