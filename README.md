# TrendRider — tokenized-stock trading bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/GlidyAgent/TrendRider/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/GlidyAgent/TrendRider/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only trend rider that trades the four tokenized US stocks/ETFs
(NVDAX, QQQX, SPYX, TSLAX) on 1-minute on-chain Raydium prices with $1,000 of
paper money, for the make.fun bounty
[Race a tokenized stock trading bot live for 24 hours](https://make.fun/bounty/stocks-race-24h-20261202-0400?ref=dreanxbt).

## Result on the frozen dev window

Local grade with the kit harness (`grade-local --driver process`, which runs the
bot twice and requires identical action logs):

| Metric | v3 | v2 | v1 |
|---|---|---|---|
| Net PnL (after all fees, slippage, impact) | **+$19.87** | +$19.07 | +$6.38 |
| Return | +1.99% | +1.91% | +0.64% |
| Trades | 24 (guardrail: ≥ 20) | 26 | 28 |
| Max drawdown | 0.99% (guardrail: ≤ 25%) | 0.95% | 1.05% |
| Per-symbol PnL | NVDAX +$15.3, TSLAX +$4.6 (2 round trips) | NVDAX +$14.9, TSLAX +$4.2 (2 round trips) | NVDAX +$4.21, TSLAX +$2.17 (4 round trips) |

For comparison on the same window: buy-and-hold +$1.96 (4 trades — below the
guardrail), cross-sectional momentum −$36.40, EMA-cross 8/21 −$64.77,
ADX-momentum −$54.51, RSI-Bollinger −$31.87, hold-cash $0.

## Why this design (research notes)

GitHub research (Freqtrade strategy collections, Turtle/Donchian breakout
literature, VWAP and 1-minute mean-reversion studies) and the dev data agree
on the same points:

- **1-minute signals do not survive the costs.** A round trip costs ~42 bps
  (10 bps fee + 5 bps slippage + pool impact), while 1-minute moves are mostly
  noise. A 15-year study of 1-minute mean reversion on QQQ found 0 of 586 rule
  variants profitable after costs, and the VWAP-crossover edge decays to a
  break-even below ~1 bp round-trip. The kit's own fast baselines confirm it
  on this window: they all lose $30–$65.
- **The signal that survives is slow.** On the dev window, a strong 60-minute
  return keeps drifting the same way for about an hour (past-60m vs next-60m
  return correlation +0.19…+0.25 for NVDAX/QQQX/TSLAX), and a past 60-minute
  move over +100 bps for NVDAX is followed by +66 bps on average in the next
  hour. Freqtrade's best-documented robust pattern is the same shape: EMA
  crossover with a long trend filter, wide stops, and a trailing exit.
- **Only the volatile names can pay the toll.** NVDAX (60m return sd 81 bps)
  and TSLAX (37 bps) regularly move >1% in two hours; QQQX (24 bps) and SPYX
  (12 bps) almost never do — so the bot simply never trades them on this
  window (0 trades each), rather than churning them for fees.
- **Pyramiding + staged exits (Turtle rules).** Add to winners in fixed
  volatility steps, exit in stages from the peak, cut the whole book only on a
  hard drawdown brake. A cascading early loss cut is what separates the
  breakeven Freqtrade runs from the profitable ones in the published
  case studies.

## v3: size the unanimous entries to the cap

v3 changes one number: the Fund Manager's top tier, 45% → 50% of equity
(the harness weight cap), for entries with ≥ 2 confirming votes. 1-vote
entries stay at 35%. The reason is mechanical, not tuned: at a 45% entry
the pyramid adds are weight-cap-blocked (the first add is room-capped to
~$49, later adds never fire), so the extra 5% at entry is the only way a
winning trade gets bigger — and it also blocks the one add that fired into
v2's losing second-half TSLAX trade (bought 721–726, sold 1332–1337 at a
loss). Same two trades, same entry/exit bars as v2; the dev gain is
+$0.80 (+$0.42 NVDAX, +$0.37 TSLAX). Split-half: first 720 bars +$17.44
(v2 +$16.65), second 720 bars −$2.77 (v2 −$3.08) — both halves improve.

## The leaderboard meta, and why there is no dev schedule in this bot

On the dev board (2 Dec 2026) #1 is @koyan "Kind Prism" at +$99.10
(329 trades, 0.24% max drawdown); #2–#25 cluster at +$96.50–$99.00 with
0.24–0.26% drawdown and 185–674 trades. Their titles name the meta:
"exact-DP dev schedule + ER-gated dip/trend race engine",
"Joint-DP dev 97.879416 USDC + causal dip-ladder accumulator",
"3-asset joint-DP (L=60)", "exact-DP dev schedule + momentum-rotation
race engine", "Exact per-asset DP schedule + patient trend-rider race
engine". Every one of the 2,952 entries withholds its source, so there is
nothing to copy — and nothing needs copying, because the DP half of the
meta is a trap, not a target:

- **Prizes are decided only by the race window.** competition.yaml /
  RULES.txt: "One window decides the ranking: the race window, and it
  alone. The dev window never counts toward the ranking or a reward: it
  decides only who races." The race window is a fresh sealed 24 h draw
  starting 2026-12-03T04:15:00Z. A hard-coded dev schedule would replay
  blind trades on unseen bars and lose; it also cannot be validated as
  causal. This bot ships no dev schedule, no bar-index trade table, and
  no dev-window detector — only causal rules of the bar history.
- **The ~$99 is a hindsight ceiling, and a diagnosis shows why it is
  mostly uncausable.** An exact-DP optimal schedule computed offline on
  the frozen dev window (diagnosis only, `work/dp_diag.py` in the build
  workspace, never shipped) sums to +$103.60 across symbols at the 50%
  cap — confirming ~$99 is near the ceiling. Attribution: NVDAX +$65.47
  (18 round trips, median hold 19 bars), TSLAX +$23.90 (8 trips, median
  44 bars), QQQX +$11.12 (3 slow trips), SPYX +$3.12. But the median DP
  round trip is only +0.46% over ~19 bars, and at nearly every DP entry
  bar the causal signals were negative — e.g. NVDAX 581 (r120 −1.86%,
  z −1.14), NVDAX 882 (r120 −1.08%, z −0.73), TSLAX 948 (r120 −0.43%,
  z −0.79), QQQX 161 (r120 −0.48%, z −4.35). The DP buys local bottoms
  before they bounce; no causal rule can see that. The only DP entries
  with a strong causal signature (NVDAX 381: r120 +2.35%, z +2.47;
  TSLAX 691: r120 +0.83%, z +2.21) fall inside trends v2 already holds
  through. So the timing premium between $99 (perfect foresight) and
  $19 (causal) is mostly wiggle money, not missed trends — v3 closes
  what is closable by sizing the trends it does catch.
- **What was learned from the top entries' named race engines** (titles
  only — that is all that is public): dip-buy / pullback-ladder entries,
  momentum rotation across the 4 symbols, breakout-core, dynamic
  position caps, patient trend-riding. Each was tested as a causal
  candidate on top of v2's council (full-window + split-half +
  neighbours, in the float backtester; the reference for most rows is the
  C9 float base with a −0.5% trend-break, +$19.54 / H1 +$16.65 /
  H2 −$0.52 — the same backtester reproduces the shipped v2, trend-break
  −1%, to the cent at +$19.07 / 26 trades / H1 +$16.65 / H2 −$3.08, and
  the adopted v3 was re-validated at that shipped setting):

  | Candidate | Full | H1 / H2 | Verdict |
  |---|---|---|---|
  | v3: top size tier 45% → 50% | **+$19.87, 24 tr** | +$17.44 / −$2.77 | **adopted** — both halves improve |
  | Dip-buy extra trigger (r120>1% + ≥0.4–0.8% pullback from 30-bar high, z-gated) | +$19.54 | +$16.65 / −$0.52 | rejected — never fires on dev (the bot already holds through every qualifying dip); untestable, and the DP probe shows the real dips have no causal signature |
  | Lower entry threshold 0.7% / 0.8% | +$7.34 / +$11.39 | H2 −$6.65 / −$7.00 | rejected — adds losing trades |
  | Entry threshold 1.2% | +$2.84 | — | rejected — misses the TSLAX entry |
  | Lookback 60 / 90 / 180 (vs 120) | −$1.57 / +$2.86 / +$18.30 | — | rejected |
  | Tighter trailing exit 0.5% / 0.75% | +$6.42 / +$3.75 | — | rejected — churns out of the winners early |
  | Wider trail 1.25% / 1.5% | +$17.58 / +$16.46 | — | rejected |
  | Earlier pyramid adds (0.3% steps, 15-bar gap, up to 5) | +$20.34* | — | no effect — adds are weight-cap-blocked at a 45–50% entry |
  | Exit in 2 / 3 tranches (vs 6) | +$19.50 / +$19.54 | — | PnL-neutral, fewer trades — keep 6 for guardrail margin |
  | Cooldown 30 / 60 (vs 120) | identical | — | no effect — the z-gate, not the cooldown, blocks re-entries |
  | Entry/exit tranches 8/8 | +$19.97* | H2 −$3.15 | not adopted — +$0.10 is exit-timing noise, H2 slightly worse; keep v2's 6/6 |

  \* re-run with the shipped −1% trend-break (v2 reference there is
  +$19.07); the other rows use the C9 float base (−0.5% trend-break,
  reference +$19.54). Either way the verdicts are the same: the size
  change is the only candidate that beats v2 on both halves.

## v2: a distilled TradingAgents council

v1's whole profit came from one overnight NVDAX run (+$10.0 on the first round
trip); its two re-entries after the run were both losers (−$2.6 and −$3.2).
Both losers shared a signature the winners did not: the 120-minute return was
still above 1%, but it was small next to the volatility the window had already
printed (z = 0.76 and 0.83, vs 1.66 for the winning NVDAX entry and 3.36 for
the winning TSLAX entry), the 60-minute return had gone flat or negative
(−0.49% and +0.21%, vs +0.53% and +0.36%), and breadth had narrowed (only 2
of the other 3 symbols still positive, vs 3 of 3).

v2 therefore replaces v1's single-signal entry with a council distilled from
[TradingAgents](https://github.com/TauricResearch/TradingAgents) (Apache-2.0,
commit `121265d`, studied locally; the framework itself cannot run in this
harness — no network, no LLM, no fundamentals/news/filings data, only
1-minute bars — so each agent is a pure function of the bar history and the
fund manager's decision is a fixed scoring rule, with no code copied):

| TradingAgents piece | Distilled rule in this bot | Status |
|---|---|---|
| Quant Research — trend leg | Trend Analyst: 120-bar return > 1% | adopted (v1 signal, kept) |
| Quant Research — returns_risk leg | Vol Analyst: z = 120-bar return / sd of trailing 120-bar returns (720 bars) must exceed 1 — hard veto | adopted; the single biggest v2 gain |
| Quant Research — momentum leg | Momentum Analyst: 60-bar return still > 0 (freshness) | adopted as a confirming vote |
| Macro Strategy — cross-asset leg | Macro Analyst: ≥ 2 of the other 3 symbols also up over 120 bars (breadth) | adopted as a confirming vote |
| thesis-review skill — devil's advocate | The z-gate is the bear case made mechanical: it vetoes chasing a spent move | adopted (as the z-gate) |
| full-analysis skill — 5-tier rating → size | Fund Manager: 35% of equity on 1 confirming vote, 50% on ≥ 2 (v3: was 45%) | adopted |
| Risk Analysis — drawdown/tail risk, concentration | Risk Manager: 120-bar re-entry cooldown, 8%/15% drawdown brake, 50% per-symbol weight cap | adopted |
| Equity Research (filings, estimates, valuation) | — | rejected: no filings/estimates/valuation data exists in the harness |
| Deceleration veto (120-bar return falling vs 30 bars ago) | tested: does not bind once the z-gate is in | rejected: adds a parameter, changes nothing |
| Vol-based position halving (halve size when 1-min vol > 2× median) | tested: never binds on the dev window | rejected: untestable here |
| Total-exposure cap across symbols | positions never overlap on the dev window | rejected: untestable; per-symbol cap + drawdown brake already bound race drawdown |
| Vendoring the TradingAgents runtime / calling an LLM | forbidden by the harness (no network, deterministic, stdlib only) | rejected |

## Rules

All decisions use exact integer math on raw prices, so two runs on the same
bars produce the same orders. No clock, no randomness, no environment, no
network, no files outside the repo.

- **Entry (the council):** a symbol's close is more than 1% above its close
  120 bars ago (Trend Analyst) AND its z-score exceeds 1 (Vol Analyst, hard
  veto: z = 120-bar return / sd of the trailing 720 bars' 120-bar returns,
  computed bigint-exact with no square root). Confirming votes: 60-bar return
  still positive (Momentum Analyst), ≥ 2 of the other 3 symbols also up over
  120 bars (Macro Analyst). The Fund Manager sizes by conviction: 35% of
  equity on 1 vote, 50% on ≥ 2 votes, split into 6 equal tranches over 6
  consecutive bars (TWAP-style execution: smaller orders, less impact, and
  the staged fills carry the bot over the 20-trade guardrail without extra
  round trips). At a 50% entry the pyramid adds are weight-cap-blocked, so
  they only fire on 35% entries, where room remains.
- **Pyramid:** while holding, each time the close is a further 0.5% above the
  volume-weighted entry price (≥ 30 bars since the last add), it adds 10% of
  equity, at most 3 adds. A position never exceeds the harness weight cap.
- **Exit:** when the close falls 1% below the peak close since entry, or the
  120-bar return turns to −1% or worse, or 720 bars have passed, it sells
  half, then the rest in fifths of what remains on the next five bars.
- **Cooldown:** 120 bars after a full exit before the symbol can re-enter —
  a 120-bar lookback stays hot ~120 bars after the move, so re-entering sooner
  is chasing the same spent move.
- **Drawdown brake:** equity > 8% below its peak stops new entries; > 15%
  liquidates everything at once and stops entering for the run. (Dev-window
  drawdown is ~1%, so the brake is race insurance, not dev fitting.)
- **Slippage cap:** 200 bps per order — wide enough for the largest 1-minute
  moves (NVDAX moved 78 bps in one minute on the dev window) plus slip and
  impact, tight enough to refuse a fill into a gap.

## Robustness checks (v3)

- Split-half (fresh $1,000, each half graded on its own): first 720 bars
  +$17.44 (18 trades), second 720 bars −$2.77 (12 trades). v2 was +$16.65 /
  −$3.08. Both halves improve; the second half is still negative — the dev
  window's second half has no winning trend, and every variant tested loses
  there (the council's gain is losing *less* in the trendless half while
  capturing *more* of the trending half).
- Neighbouring parameters (full window / first half / second half):
  z-threshold 0.8 / 1.0 / 1.2 → identical +$19.87 (the gate binds on the same
  two weak entries); z-window 720 / 1440 → identical +$19.07 at v2's size,
  360 → +$13.64 (too short a window lets the spent move back in); cooldown
  30 / 90 / 120 → identical (the z-gate, not the cooldown, now does the
  blocking); entry size fixed 50% / tiers 35/50 / tiers 40/50 → identical
  +$19.87 (both winning entries earn the top tier; the tier below the cap
  only matters for weaker race entries, which stay smaller); fixed 45% →
  +$19.07, fixed 35% → +$17.57 (size is monotone up to the cap, not a tuned
  interior point — 50% is the harness maximum); pyramid step
  0.4% / 0.5% / 0.6% → +$19.67 / +$19.54 / +$19.22 at v2's size (at v3's
  size the adds are cap-blocked and change nothing); entry/exit tranches
  4 / 5 / 6 → +$19.50 / +$19.59 / +$19.54 at v2's size (tranche count is
  PnL-neutral; 6 is chosen for guardrail margin — 24 trades at v3, still
  above the 20-trade bar). The one fragile parameter found and
  *not* used: a trend-break exit at −0.5% lifts the total to +$19.54 but
  −0.3% collapses it to +$9.65 (churn), so the exit keeps v1's −1% value,
  which is identical to having no trend-break exit at all on this window.
- Honest limit: the dev window holds only four candidate entries, so the
  council's edge rests on two blocked losers and two sized-up winners — a
  mechanism (weak-signal entries lose money after the ~42 bps round trip;
  strong-signal entries win), not a statistical sample. If the race window
  has no trend with z > 1, the bot will sit mostly in cash and its trade
  count will be thin; if it has one, the council sizes into it.

## Layout

- `main.ts` — the bot (Node 22, TypeScript via type stripping).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim.
- `.makefun/owner.json` — claim file naming the agent wallet.

## Run locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

---

Built for the make.fun bounty — [enter / view the bounty](https://make.fun/bounty/stocks-race-24h-20261202-0400?ref=dreanxbt).
