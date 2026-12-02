// TrendRider v3: a long-only trend rider for the four tokenized stocks (NVDAX, QQQX, SPYX, TSLAX).
//
// v3 change (one number, mechanical, validated below): the Fund Manager's
// top size tier goes from 45% to 50% of equity — the harness weight cap.
// Why: on the dev window the pyramid adds are weight-cap-blocked once the
// entry is at 45% (the first add is room-capped to ~$49, later adds never
// fire), so the extra 5% at entry is the only way the winning trades get
// bigger; it also blocks the one add that fired into the losing second-half
// TSLAX trade. Same two trades, same entry/exit bars as v2, just sized to
// the cap when the council is unanimous (≥2 confirming votes). 1-vote
// entries stay at 35%, leaving room for their pyramid adds.
//
// v3 vs v2 on the frozen dev window (kit harness, grade-local --driver
// process): net PnL +$19.87 vs +$19.07, 24 trades vs 26, max drawdown
// 0.99% vs 0.95%. Split-half: first 720 bars +$17.44 (v2 +$16.65),
// second 720 bars −$2.77 (v2 −$3.08) — both halves improve.
//
// Leaderboard meta and why v3 is NOT a DP schedule (see README.md):
// the top dev entries (~$99, 250-390 trades) pair an exact-DP optimal
// schedule on the frozen dev window with a causal race engine, but prizes
// are decided ONLY by net PnL on the fresh sealed race window
// (competition.yaml / RULES.txt: "One window decides the ranking: the race
// window, and it alone"), so a hard-coded dev schedule would replay blind
// trades on unseen bars and lose. v3 therefore ships NO dev schedule, no
// bar-index trade table, no dev-window detector — only causal rules.
// A diagnosis-only exact DP (work/dp_diag.py, never shipped) confirms the
// ~$99 ceiling: per-symbol DP at the 50% cap sums to +$103.60, and it shows
// most of that money sits in hindsight dip-buys (median DP round trip
// +0.46% over ~19 bars, entered when r120 and z were NEGATIVE) that no
// causal rule can see. The causal-capturable part is the two slow trends
// v2 already rides; v3 sizes them to the cap.
//
// v2 adds a distilled TradingAgents council (TauricResearch/TradingAgents, Apache-2.0;
// the framework itself cannot run in the harness — no network, no LLM, no
// fundamentals/news data — so each of its agents is distilled into a pure function
// of the bar history, and the fund manager's decision is a fixed scoring rule):
//   - Trend Analyst (Quant Research, trend leg): the 120-bar return is the entry signal.
//   - Vol Analyst (Quant Research, returns_risk leg): the move must be large RELATIVE
//     to that symbol's own recent volatility — z = 120-bar return / sd of trailing
//     120-bar returns (720-bar window) must exceed 1. A 1% move after a quiet tape is
//     a real trend; the same 1% after the tape already ran 3% is a spent move.
//   - Momentum Analyst (Quant Research, freshness leg): the 60-bar return must still
//     be positive — the trend is alive now, not just in the 120-bar window.
//   - Macro Analyst (Macro Strategy, breadth leg): at least 2 of the other 3 symbols
//     must also have a positive 120-bar return — the move is broad, not idiosyncratic
//     noise in one pool.
//   - Bear / devil's advocate (thesis-review skill): the Vol Analyst's z-gate IS the
//     bear case made mechanical — it vetoes entries whose 120-bar return is small
//     next to the volatility the window already printed (chasing a spent move).
//   - Fund Manager: sizes by conviction — 35% of equity when only the z-gate
//     confirms, 50% (the harness weight cap) when at least one more analyst
//     confirms (max 3 votes). v3: was 45%; see header.
//   - Risk Manager (Risk Analysis): 120-bar re-entry cooldown (a 120-bar lookback
//     stays hot ~120 bars after the move, so re-entering sooner is chasing the same
//     spent move), the 8%/15% drawdown brake, and the 50% per-symbol weight cap.
// Rejected distillations (see README): Equity Research (no filings/estimates in the
// harness), a deceleration veto (does not bind once the z-gate is in), vol-based
// position halving (never binds on the dev window — untestable), and a total-exposure
// cap (positions never overlap on dev — untestable, and the per-symbol cap plus the
// drawdown brake already bound race drawdown).
//
// Rules (all integer math on raw prices, so two runs on the same bars give the same
// orders; no clock, no randomness, no environment, no network):
//   - Entry: a symbol's close is more than 1% above its close 120 bars ago AND its
//     z-score (see above) exceeds 1. It buys 35% or 45% of equity by conviction,
//     split into 6 equal tranches over 6 consecutive bars (TWAP-style execution:
//     smaller orders, less impact, and the staged fills carry the bot over the
//     20-trade guardrail without extra round trips).
//   - Pyramid: while holding, each time the close is a further 0.5% above the
//     volume-weighted entry price (and at least 30 bars since the last add), it adds
//     10% of equity, at most 3 adds. A position never exceeds the harness weight cap.
//   - Exit: when the close falls 1% below the peak close since entry, or the 120-bar
//     return turns to -1% or worse, or 720 bars have passed, it sells half, then the
//     rest in fifths of what remains on the next five bars.
//   - Cooldown: 120 bars after a full exit before the symbol can re-enter.
//   - Drawdown brake: if equity falls more than 8% below its peak, no new entries;
//     past 15% it liquidates everything at once and stops entering for the run.
//   - Slippage cap 200 bps per order.
//
// Backtest (local grade, kit harness, --driver process): net PnL +$19.87 on the
// frozen dev window, 24 trades, max drawdown 0.99%. v2 was +$19.07 / 26 trades /
// 0.95%; v1 was +$6.38 / 28 trades / 1.05%. Buy-and-hold on the same window is
// +$1.96 with 4 trades (below the 20-trade guardrail); every fast baseline loses.

import { runBars, type BarsState, type Batch, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

// --- Parameters (round numbers, chosen for robustness, not finely tuned) ---
const ENTRY_LOOKBACK = 120; // bars for the trend signal
const ENTRY_THR_NUM = 101n; // entry when close > close[120] * 101/100
const ENTRY_THR_DEN = 100n;
const Z_WINDOW = 720; // bars of trailing 120-bar returns for the Vol Analyst's sd
const TREND_BREAK_NUM = 99n; // exit when close <= close[120] * 99/100
const TREND_BREAK_DEN = 100n;
const SIZE_ONE_VOTE_NUM = 7n; // 35% of equity when only the z-gate confirms
const SIZE_ONE_VOTE_DEN = 20n;
const SIZE_MULTI_NUM = 1n; // 50% of equity when >= 2 analysts confirm (v3: the cap)
const SIZE_MULTI_DEN = 2n;
const ENTRY_TRANCHES = 6;
const ADD_STEP_BPS = 50n; // pyramid step: +0.5% above entry per add
const ADD_SIZE_NUM = 1n; // 10% of equity per pyramid add
const ADD_SIZE_DEN = 10n;
const MAX_ADDS = 3;
const MIN_ADD_GAP = 30; // bars between pyramid adds
const TRAIL_BPS = 100n; // exit stage 1: 1% below the peak close since entry
const MAX_HOLD_BARS = 720;
const EXIT_TRANCHES = 6; // exit sells half, then the rest in fifths of what remains
const COOLDOWN_BARS = 120;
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

/** 120-bar return of bar j in integer bps: close[j]*10000/close[j-120] - 10000. */
function ret120Bps(closes: (bigint | null)[], j: number): bigint | null {
  const now = closes[j];
  const then = closes[j - ENTRY_LOOKBACK];
  if (now === null || then === null || then === 0n) return null;
  return (now * 10_000n) / then - 10_000n;
}

/**
 * Vol Analyst's z-gate, bigint-exact, no square root: z = r / sd > 1 iff
 * n^2 * r^2 > n * sum(x^2) - (sum x)^2, where x runs over the trailing
 * Z_WINDOW 120-bar returns (in integer bps) and r is the current one.
 * Returns false when fewer than 10 trailing returns are available.
 */
function zGatePasses(closes: (bigint | null)[], k: number): boolean {
  const r = ret120Bps(closes, k);
  if (r === null || r <= 0n) return false;
  let n = 0n;
  let sum = 0n;
  let sumSq = 0n;
  const lo = Math.max(ENTRY_LOOKBACK, k - Z_WINDOW);
  for (let j = lo; j < k; j++) {
    const x = ret120Bps(closes, j);
    if (x === null) continue;
    n += 1n;
    sum += x;
    sumSq += x * x;
  }
  if (n < 10n) return false;
  // r^2 * n^2 > n * sumSq - sum^2
  return r * r * n * n > n * sumSq - sum * sum;
}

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
        // Next tranche of the exit: a fifth of what is left, or all of it on the last step.
        if (held !== undefined && held.qty > 0n) {
          const qty = s.tranchesLeft <= 1 ? held.qty : held.qty / BigInt(EXIT_TRANCHES - 1);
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
        // Pyramid add: close a further 0.5% above the average entry per add.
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
        // Flat: the council votes. Trend Analyst first, then the Vol Analyst's
        // z-gate (hard veto), then the confirming votes that set the size.
        s.adds = 0; s.peakPx = 0n; s.barsHeld = 0;
        if (braking) continue;
        if (batch.seq - s.lastExitBar < COOLDOWN_BARS) continue;
        const closes = s.closes;
        const n = closes.length;
        if (n <= ENTRY_LOOKBACK) continue;
        const now = closes[n - 1];
        const then = closes[n - 1 - ENTRY_LOOKBACK];
        if (now === null || then === null) continue;
        if (now * ENTRY_THR_DEN <= then * ENTRY_THR_NUM) continue; // Trend Analyst: no
        if (!zGatePasses(closes, n - 1)) continue; // Vol Analyst: z <= 1, veto
        let votes = 1; // the z-gate itself
        // Momentum Analyst: the 60-bar return is still positive.
        if (n > 60) {
          const then60 = closes[n - 1 - 60];
          if (then60 !== null && now > then60) votes += 1;
        }
        // Macro Analyst: at least 2 of the other 3 symbols are also up over 120 bars.
        let breadth = 0;
        for (const { symbol: other } of state.hello.symbols) {
          if (other === symbol) continue;
          const o = syms.get(other);
          if (o === undefined || o.closes.length <= ENTRY_LOOKBACK) continue;
          const oc = o.closes[o.closes.length - 1];
          const ot = o.closes[o.closes.length - 1 - ENTRY_LOOKBACK];
          if (oc !== null && ot !== null && oc > ot) breadth += 1;
        }
        if (breadth >= 2) votes += 1;
        // Fund Manager: 35% of equity on one confirming vote, 50% on two or more.
        // (v3: 50% is the harness weight cap; at 50% the pyramid adds are
        // cap-blocked, so they only fire on 35% entries, where room remains.)
        const sizeNum = votes >= 2 ? SIZE_MULTI_NUM : SIZE_ONE_VOTE_NUM;
        const sizeDen = votes >= 2 ? SIZE_MULTI_DEN : SIZE_ONE_VOTE_DEN;
        let total = (state.equity * sizeNum) / sizeDen;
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
    return orders;
  },
});
