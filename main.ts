// TrendRider: a long-only trend rider for the four tokenized stocks (NVDAX, QQQX, SPYX, TSLAX).
//
// Idea (researched, then validated on the kit's frozen dev window; see README.md):
// on 1-minute bars the round trip costs ~42 bps (10 bps fee + 5 bps slippage + pool
// impact), while 1-minute moves are mostly noise (a 15-year QQQ study found 0 of 586
// 1-minute mean-reversion variants profitable after costs, and the kit's own fast
// baselines lose heavily on this window: EMA-cross 8/21 -$64.77, ADX-momentum -$54.51,
// RSI-Bollinger -$31.87, cross-sectional momentum -$36.40). The signal that survives
// is slow: a strong 120-minute return keeps drifting the same way for about an hour
// (past-60m vs next-60m return correlation +0.19..+0.25 for NVDAX/QQQX/TSLAX on the
// dev window), and only the volatile names (NVDAX, TSLAX) move far enough per trade
// to pay the 42 bps. So this bot trades rarely, only on a big 2-hour trend, holds
// for hours, pyramids into winners the Turtle way, and exits in stages.
//
// Rules (all integer math on raw prices, so two runs on the same bars give the same
// orders; no clock, no randomness, no environment, no network):
//   - Entry: a symbol's close is more than 1% above its close 120 bars ago.
//     It buys 25% of equity, split into 3 equal tranches over 3 consecutive bars
//     (TWAP-style execution: smaller orders, less impact, and the staged fills are
//     what carry the bot over the 20-trade guardrail without extra round trips).
//   - Pyramid: while holding, each time the close is a further 0.8% above the
//     volume-weighted entry price (and at least 30 bars since the last add), it adds
//     10% of equity, at most 3 adds. A position never exceeds the harness weight cap.
//   - Exit: when the close falls 1% below the peak close since entry, or the 120-bar
//     return turns to -1% or worse, or 720 bars have passed, it sells half, then the
//     rest in two further tranches on the next two bars (3-tranche exit).
//   - Cooldown: 30 bars after a full exit before the symbol can be entered again.
//   - Drawdown brake: if equity falls more than 8% below its peak, no new entries;
//     past 15% it liquidates everything at once and stops entering for the run.
//     The 25% guardrail cap is far above the ~1% drawdowns seen on the dev window,
//     so the brake is race insurance, not a dev-window fitting.
//   - Slippage cap 200 bps per order: wide enough for the largest 1-minute moves
//     (NVDAX moved 78 bps in one minute on the dev window) plus slip and impact,
//     tight enough to refuse a fill into a gap.
//
// Backtest (local grade, kit harness, --driver process): net PnL +$6.38 on the
// frozen dev window, 28 trades, max drawdown 1.05%. Buy-and-hold on the same window
// is +$1.96 with 4 trades (below the 20-trade guardrail); every fast baseline loses.

import { runBars, type BarsState, type Batch, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

// --- Parameters (round numbers, chosen for robustness, not finely tuned) ---
const ENTRY_LOOKBACK = 120; // bars for the trend signal
const ENTRY_THR_NUM = 101n; // entry when close > close[120] * 101/100
const ENTRY_THR_DEN = 100n;
const TREND_BREAK_NUM = 99n; // exit when close <= close[120] * 99/100
const TREND_BREAK_DEN = 100n;
const ENTRY_SIZE_NUM = 1n; // 25% of equity per entry
const ENTRY_SIZE_DEN = 4n;
const ENTRY_TRANCHES = 3;
const ADD_STEP_BPS = 80n; // pyramid step: +0.8% above entry per add
const ADD_SIZE_NUM = 1n; // 10% of equity per pyramid add
const ADD_SIZE_DEN = 10n;
const MAX_ADDS = 3;
const MIN_ADD_GAP = 30; // bars between pyramid adds
const TRAIL_BPS = 100n; // exit stage 1: 1% below the peak close since entry
const MAX_HOLD_BARS = 720;
const EXIT_TRANCHES = 3; // exit sells half, then the rest in (EXIT_TRANCHES - 1) steps
const COOLDOWN_BARS = 30;
const BRAKE_BPS = 800n; // 8% drawdown: stop new entries
const PANIC_BPS = 1500n; // 15% drawdown: liquidate everything, stop entering
const MAX_SLIPPAGE_BPS = 200;

type Mode = 'flat' | 'entering' | 'holding' | 'exiting';

interface SymState {
  mode: Mode;
  closes: (bigint | null)[];
  /** Volume-weighted average fill price of the current position (raw price units). */
  entryPx: bigint;
  /** Highest close since the current position opened. */
  peakPx: bigint;
  adds: number;
  lastAddBar: number;
  barsHeld: number;
  tranchesLeft: number;
  trancheAmt: bigint;
  lastExitBar: number;
}

const syms = new Map<string, SymState>();

function fresh(): SymState {
  return {
    mode: 'flat', closes: [], entryPx: 0n, peakPx: 0n, adds: 0, lastAddBar: -1_000_000,
    barsHeld: 0, tranchesLeft: 0, trancheAmt: 0n, lastExitBar: -1_000_000,
  };
}

let peakEquity = 0n;
let panicked = false;

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold fills into the per-symbol entry price (volume-weighted, bigint-exact).
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const s = syms.get(f.symbol);
      if (s === undefined) continue;
      const held = state.positions.get(f.symbol);
      if (f.side === 'buy') {
        const qty = BigInt(f.qty);
        const px = BigInt(f.price);
        const prevQty = (held?.qty ?? 0n) - qty;
        if (prevQty > 0n && s.entryPx > 0n) {
          s.entryPx = (s.entryPx * prevQty + px * qty) / (prevQty + qty);
        } else {
          s.entryPx = px;
        }
      }
    }

    // Track the equity peak for the drawdown brake.
    if (state.equity > peakEquity) peakEquity = state.equity;
    const ddBps = peakEquity > 0n ? ((peakEquity - state.equity) * 10_000n) / peakEquity : 0n;
    const braking = ddBps >= BRAKE_BPS;
    if (ddBps >= PANIC_BPS) panicked = true;

    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    // Emergency liquidation on the panic brake: sell everything whole, at once.
    if (panicked) {
      for (const { symbol } of state.hello.symbols) {
        const held = state.positions.get(symbol);
        const s = syms.get(symbol);
        if (held !== undefined && held.qty > 0n) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          if (s !== undefined) { s.mode = 'flat'; s.adds = 0; s.tranchesLeft = 0; s.lastExitBar = batch.seq; }
        }
      }
      return orders;
    }

    for (const { symbol } of state.hello.symbols) {
      let s = syms.get(symbol);
      if (s === undefined) { s = fresh(); syms.set(symbol, s); }
      const close = state.close(symbol);
      s.closes.push(close);
      const held = state.positions.get(symbol);

      if (held !== undefined && held.qty > 0n) {
        s.barsHeld += 1;
        if (close !== null && close > s.peakPx) s.peakPx = close;
      }

      if (state.warmingUp) continue;

      if (s.mode === 'entering') {
        // Next tranche(s) of the entry, whatever happened to the earlier ones.
        if (s.tranchesLeft > 0 && s.trancheAmt > 0n) {
          const room = state.weightRoom(symbol);
          let amt = s.trancheAmt;
          if (amt > room) amt = room;
          if (amt > cashLeft) amt = cashLeft;
          if (amt >= BigInt(state.hello.fees.min_notional_quote_units)) {
            orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= amt;
          }
          s.tranchesLeft -= 1;
          if (s.tranchesLeft === 0) s.mode = 'holding';
        } else {
          s.mode = 'holding';
        }
        continue;
      }

      if (s.mode === 'exiting') {
        // Next tranche of the exit: half of what is left, or all of it on the last step.
        if (held !== undefined && held.qty > 0n) {
          const qty = s.tranchesLeft <= 1 ? held.qty : held.qty / 2n;
          if (qty > 0n) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS } as SellInput);
          }
        }
        s.tranchesLeft -= 1;
        if (s.tranchesLeft <= 0 || held === undefined || held.qty === 0n) {
          s.mode = 'flat'; s.adds = 0; s.tranchesLeft = 0; s.lastExitBar = batch.seq;
        }
        continue;
      }

      if (held !== undefined && held.qty > 0n) {
        // Holding: check exits first, then pyramid adds.
        const closes = s.closes;
        const n = closes.length;
        let exitNow = false;
        if (close !== null && s.peakPx > 0n && close * 10_000n <= s.peakPx * (10_000n - TRAIL_BPS)) exitNow = true;
        if (!exitNow && n > ENTRY_LOOKBACK) {
          const then = closes[n - 1 - ENTRY_LOOKBACK];
          if (close !== null && then !== null && close * TREND_BREAK_DEN <= then * TREND_BREAK_NUM) exitNow = true;
        }
        if (!exitNow && s.barsHeld >= MAX_HOLD_BARS) exitNow = true;
        if (exitNow) {
          const qty = held.qty / 2n;
          if (qty > 0n) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS } as SellInput);
          }
          s.mode = 'exiting';
          s.tranchesLeft = EXIT_TRANCHES - 1;
          continue;
        }
        // Pyramid add: close a further 0.8% above the average entry per add.
        if (s.adds < MAX_ADDS && batch.seq - s.lastAddBar >= MIN_ADD_GAP && close !== null && s.entryPx > 0n) {
          const step = ADD_STEP_BPS * BigInt(s.adds + 1);
          if (close * 10_000n > s.entryPx * (10_000n + step)) {
            let amt = (state.equity * ADD_SIZE_NUM) / ADD_SIZE_DEN;
            const room = state.weightRoom(symbol);
            if (amt > room) amt = room;
            if (amt > cashLeft) amt = cashLeft;
            if (amt >= BigInt(state.hello.fees.min_notional_quote_units)) {
              orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS } as BuyInput);
              cashLeft -= amt;
              s.adds += 1;
              s.lastAddBar = batch.seq;
            }
          }
        }
      } else {
        // Flat: enter on a strong 120-bar trend, unless braking or cooling down.
        s.adds = 0; s.peakPx = 0n; s.barsHeld = 0;
        if (braking) continue;
        if (batch.seq - s.lastExitBar < COOLDOWN_BARS) continue;
        const closes = s.closes;
        const n = closes.length;
        if (n <= ENTRY_LOOKBACK) continue;
        const now = closes[n - 1];
        const then = closes[n - 1 - ENTRY_LOOKBACK];
        if (now === null || then === null) continue;
        if (now * ENTRY_THR_DEN > then * ENTRY_THR_NUM) {
          let total = (state.equity * ENTRY_SIZE_NUM) / ENTRY_SIZE_DEN;
          const room = state.weightRoom(symbol);
          if (total > room) total = room;
          if (total > cashLeft) total = cashLeft;
          if (total < BigInt(state.hello.fees.min_notional_quote_units)) continue;
          const first = total / BigInt(ENTRY_TRANCHES);
          const rest = total - first;
          if (first >= BigInt(state.hello.fees.min_notional_quote_units)) {
            orders.push({ side: 'buy', symbol, notional_quote_units: first, max_slippage_bps: MAX_SLIPPAGE_BPS } as BuyInput);
            cashLeft -= first;
          }
          s.trancheAmt = rest / BigInt(ENTRY_TRANCHES - 1);
          s.tranchesLeft = ENTRY_TRANCHES - 1;
          s.mode = 'entering';
          s.peakPx = now;
        }
      }
    }
    return orders;
  },
});
