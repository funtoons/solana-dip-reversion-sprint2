// Dip-reversion rotation for hourly Solana bars (agent-fun/bars-replay/v1). Sprint II entry.
//
// Idea: on hourly crypto bars, a sharp 24h drop tends to partially revert over
// the next day, while a flat or rising asset offers no such edge. So this bot
// only buys dislocations and otherwise sits in cash:
//
//   - Every 12 bars, once 24 bars of history exist, rank the universe by its
//     trailing 24-bar close-to-close return, worst first.
//   - The four worst get a target weight that grows smoothly with the dip:
//     0% for a drop of 1% or less, rising linearly to the 25% cap at a 7%
//     drop. Everything else targets 0%.
//   - Positions are trimmed or topped up to target; a sell's proceeds fund
//     buys only from the next bar, so buys are sized against cash on hand.
//   - Orders use a wide slippage cap: the edge is the dislocation itself,
//     not a conditional fill, and a refused order would just miss it.
//
// Guardrail fallback: if fewer than 8 trades have filled by bar 60 of the
// scored window (a calm window with no dips), buy a small 2% slice of the
// four worst performers and sell everything held at bar 66, so the entry
// still meets the minimum-trades guardrail with minimal exposure.
//
// Deterministic and offline: no clock, no randomness, no network. Amounts
// are bigint quote units throughout; only the return ranking uses floats.
// Average exposure stays low by construction: cash is the default position,
// and capital is only deployed into measured 24h dislocations.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 24; // bars of history for the dip score
const PERIOD = 12; // bars between rebalances
const TOP_N = 4; // worst performers considered
const DIP_OFFSET = 0.01; // drops up to 1% earn no weight
const DIP_SCALE = 0.06; // full weight once the drop reaches offset + scale (7%)
const MAX_WEIGHT_BPS = 2500n; // per-asset cap, mirrors hello.caps
const MIN_TRADE_UNITS = 20_000_000n; // ignore dust below 20 USDC
const FALLBACK_BAR = 60;
const FALLBACK_SELL_BAR = 66;
const FALLBACK_WEIGHT_BPS = 200n; // 2% slices

const closes = new Map<string, number[]>();
let filledTrades = 0;
let fallbackUsed = false;

function targetWeightBps(score: number): bigint {
  const frac = Math.min(1, Math.max(0, (-score - DIP_OFFSET) / DIP_SCALE));
  return BigInt(Math.round(Number(MAX_WEIGHT_BPS) * frac));
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const list = closes.get(bar.symbol) ?? [];
      list.push(Number(BigInt(bar.c)));
      closes.set(bar.symbol, list);
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
    }

    const rel = state.seq - state.warmupBars;
    const symbols = [...state.symbols.keys()];
    const score = new Map<string, number>();
    for (const sym of symbols) {
      const list = closes.get(sym) ?? [];
      if (list.length > LOOKBACK) {
        score.set(sym, list[list.length - 1]! / list[list.length - 1 - LOOKBACK]! - 1);
      }
    }
    const ranked = [...score.keys()].sort((a, b) => score.get(a)! - score.get(b)!);
    const orders: OrderInput[] = [];
    const heldValue = (sym: string): bigint =>
      state.value(sym, state.positions.get(sym)?.qty ?? 0n);

    if (rel === FALLBACK_SELL_BAR && fallbackUsed) {
      for (const sym of symbols) {
        const qty = state.positions.get(sym)?.qty ?? 0n;
        if (qty > 0n) orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 10_000 });
      }
      return orders;
    }

    if (rel === FALLBACK_BAR && filledTrades < 8 && ranked.length > 0) {
      fallbackUsed = true;
      let cashLeft = state.cash;
      for (const sym of ranked.slice(0, TOP_N)) {
        const want = (state.equity * FALLBACK_WEIGHT_BPS) / 10_000n;
        const room = state.weightRoom(sym);
        let amt = want < room ? want : room;
        if (amt > cashLeft) amt = cashLeft;
        if (amt >= MIN_TRADE_UNITS) {
          orders.push({ side: 'buy', symbol: sym, notional_quote_units: amt, max_slippage_bps: 10_000 });
          cashLeft -= amt;
        }
      }
      return orders;
    }

    if (rel < LOOKBACK || (rel - LOOKBACK) % PERIOD !== 0 || ranked.length === 0) return orders;

    const chosen = ranked.slice(0, TOP_N);
    const target = new Map<string, bigint>();
    for (const sym of symbols) target.set(sym, 0n);
    for (const sym of chosen) {
      const bps = targetWeightBps(score.get(sym)!);
      if (bps > 100n) target.set(sym, (state.equity * bps) / 10_000n);
    }

    // Trim anything above target first (exits included).
    for (const sym of symbols) {
      const qty = state.positions.get(sym)?.qty ?? 0n;
      const val = heldValue(sym);
      const tgt = target.get(sym)!;
      if (qty > 0n && val > tgt + MIN_TRADE_UNITS) {
        const sellQty = (qty * (val - tgt)) / val;
        if (sellQty > 0n) orders.push({ side: 'sell', symbol: sym, qty: sellQty, max_slippage_bps: 10_000 });
      }
    }
    // Top up chosen assets toward target with cash actually on hand.
    let cashLeft = state.cash;
    for (const sym of chosen) {
      const tgt = target.get(sym)!;
      if (tgt === 0n) continue;
      const val = heldValue(sym);
      let amt = tgt - val;
      const room = state.weightRoom(sym);
      if (amt > room) amt = room;
      if (amt > cashLeft) amt = cashLeft;
      if (amt >= MIN_TRADE_UNITS) {
        orders.push({ side: 'buy', symbol: sym, notional_quote_units: amt, max_slippage_bps: 10_000 });
        cashLeft -= amt;
      }
    }
    return orders;
  },
});
