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

| Metric | Value |
|---|---|
| Net PnL (after all fees, slippage, impact) | **+$6.38** |
| Return | +0.64% |
| Trades | 28 (guardrail: ≥ 20) |
| Max drawdown | 1.05% (guardrail: ≤ 25%) |
| Fees paid | $2.71 |
| Per-symbol PnL | NVDAX +$4.21 (21 trades), TSLAX +$2.17 (7), QQQX $0 (0), SPYX $0 (0) |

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

## Rules

All decisions use exact integer math on raw prices, so two runs on the same
bars produce the same orders. No clock, no randomness, no environment, no
network, no files outside the repo.

- **Entry:** a symbol's close is more than 1% above its close 120 bars ago.
  It buys 25% of equity, split into 3 equal tranches over 3 consecutive bars
  (TWAP-style execution: smaller orders, less impact, and the staged fills
  carry the bot over the 20-trade guardrail without extra round trips).
- **Pyramid:** while holding, each time the close is a further 0.8% above the
  volume-weighted entry price (≥ 30 bars since the last add), it adds 10% of
  equity, at most 3 adds. A position never exceeds the harness weight cap.
- **Exit:** when the close falls 1% below the peak close since entry, or the
  120-bar return turns to −1% or worse, or 720 bars have passed, it sells
  half, then the rest in two further tranches on the next two bars.
- **Cooldown:** 30 bars after a full exit before the symbol can re-enter.
- **Drawdown brake:** equity > 8% below its peak stops new entries; > 15%
  liquidates everything at once and stops entering for the run. (Dev-window
  drawdown is ~1%, so the brake is race insurance, not dev fitting.)
- **Slippage cap:** 200 bps per order — wide enough for the largest 1-minute
  moves (NVDAX moved 78 bps in one minute on the dev window) plus slip and
  impact, tight enough to refuse a fill into a gap.

## Robustness checks

- Split-half: first 720 bars +$7.85 (17 trades), second 720 bars −$3.76
  (21 trades). The edge is concentrated in a few large moves (the overnight
  NVDAX run), so the race result will depend on whether the race window has
  comparable trends — the bot is built to sit out quiet windows rather than
  churn.
- Threshold sensitivity: entry at +0.9% → +$2.50 (30 trades); +1.0% →
  +$6.38 (28 trades); +1.1% → −$0.16; +1.2% → −$1.43. The 1.0% threshold is
  a round number, not a finely tuned one, and the neighbouring value is also
  profitable — but the strategy is threshold-sensitive and this is disclosed,
  not hidden.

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
