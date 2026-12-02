// Scalp Peak — cbBTC/USDC bar-replay bot for the 4-hour scalp race.
//
// Two legs, one position, both long only:
//
// - Core: a slow trend leg. When the close is up >= +0.30% over the last
//   20 bars it buys 80% of cash in 5 slices. It exits on a trailing stop
//   3% under the peak close since entry, a +4.5% take-profit, or after
//   450 bars, selling the whole position in 5 slices. The wide trail lets
//   it ride the trend instead of being shaken out by 1-minute noise.
// - Scalp: up to 3 small legs of exactly $100 (the minimum notional).
//   A leg opens when the last bar closed up >= +0.12%, and exits on a
//   0.20% trailing stop, a +1.0% take-profit, or after 40 bars, selling
//   $110 worth so the fill always clears the $100 minimum even if the
//   next open gaps down a little. Legs may open while the core leg is
//   open (a top-up, while cash and weight room allow), so the bot keeps
//   trading through the 4-hour race window instead of sitting in one
//   core position: the race ranks entries that make at least 20 trades.
//
// An offline study of the dev window's bars showed the fast 1-minute
// momentum that pays is the rare kind: entries need a move several times
// the ~15 bps a $100 round trip costs, so the scalp takes only the
// 1-bar jumps and lets them run to +1%, while the core waits for a real
// 20-bar trend. Everything is a pure function of the bars seen — no
// clock, no environment, no unseeded randomness — so the two graded
// executions agree byte for byte.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYM = 'CBBTC';
const MIN_NOTIONAL = 100_000_000n; // 100 USDC, in micro-USDC
const SLICE_FLOOR = 110_000_000n; // slices are sized at least this much
const SLIP_BPS = 150;

// Core leg: 20-bar momentum, 80% of cash, 5 slices, wide trailing exit.
const CORE_LB = 20;
const CORE_TRIG = 0.003;
const CORE_TRAIL = 0.03;
const CORE_TP = 0.045;
const CORE_MAX_HOLD = 450;
const CORE_SHARE = 80n; // percent of cash
const CORE_SLICES = 5;

// Scalp legs: 1-bar momentum, $100 each, up to 3 open at once.
const SCALP_TRIG = 0.0012;
const SCALP_TRAIL = 0.002;
const SCALP_TP = 0.01;
const SCALP_MAX_HOLD = 40;
const SCALP_SIZE = 100_000_000n; // $100, the minimum notional
const SCALP_EXIT_VALUE = 110_000_000n; // $110 worth, buffer over the minimum
const MAX_LEGS = 3;

interface Leg {
  entry: number | null;
  peak: number;
  held: number;
}

const closes: number[] = []; // latest close per batch, indexed by seq
let core: Leg | null = null;
let legs: Leg[] = [];

function qtyForValue(state: BarsState, value: bigint, price: bigint): bigint {
  const sym = state.symbols.get(SYM)!;
  const qty =
    (value * 10n ** BigInt(sym.qty_scale + sym.price_scale)) /
    (price * 10n ** BigInt(state.hello.capital.quote_scale));
  return qty > 0n ? qty : 0n;
}

function positionQty(state: BarsState): bigint {
  return state.positions.get(SYM)?.qty ?? 0n;
}

/** Split a buy of `spend` into slices of at least SLICE_FLOOR, at most n. */
function buySlices(state: BarsState, spend: bigint, n: number, tag: string): OrderInput[] {
  const room = state.weightRoom(SYM);
  if (room < spend) spend = room;
  if (spend < MIN_NOTIONAL) return [];
  let count = Math.min(n, Number(spend / SLICE_FLOOR));
  if (count < 1) count = 1;
  const each = spend / BigInt(count);
  if (each < MIN_NOTIONAL) return [];
  const orders: OrderInput[] = [];
  for (let k = 0; k < count; k++) {
    orders.push({ side: 'buy', symbol: SYM, notional_quote_units: each, max_slippage_bps: SLIP_BPS, client_id: `${tag}-${state.seq}-${k}` });
  }
  return orders;
}

/** Split a sell of the whole position into slices of at least SLICE_FLOOR of value. */
function sellAllSlices(state: BarsState, price: bigint, n: number): OrderInput[] {
  const qty = positionQty(state);
  if (qty <= 0n) return [];
  const value = state.value(SYM, qty, price);
  let count = Math.min(n, Number(value / SLICE_FLOOR));
  if (count < 1) count = 1;
  if (count === 1) return [{ side: 'sell', symbol: SYM, qty, max_slippage_bps: SLIP_BPS, client_id: `sellall-${state.seq}` }];
  const each = qty / BigInt(count);
  const orders: OrderInput[] = [];
  let sent = 0n;
  for (let k = 0; k < count; k++) {
    const q = k === count - 1 ? qty - sent : each;
    if (q <= 0n) continue;
    sent += q;
    orders.push({ side: 'sell', symbol: SYM, qty: q, max_slippage_bps: SLIP_BPS, client_id: `sellall-${state.seq}-${k}` });
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    // Fold the fills of the orders decided on the previous batch: a
    // filled buy opens its leg at the fill price.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYM) continue;
      if (fill.side === 'buy' && fill.client_id.startsWith('core-')) {
        if (core !== null && core.entry === null) {
          core.entry = Number(fill.price);
          core.peak = core.entry;
          core.held = 0;
        }
      } else if (fill.side === 'buy' && fill.client_id.startsWith('scalp-')) {
        legs.push({ entry: Number(fill.price), peak: Number(fill.price), held: 0 });
      }
    }

    const price = state.close(SYM);
    if (price === null) return [];
    // A minute the recorder missed has no CBBTC bar: do not record the
    // stale close as if it were this bar's, and do not trade on it.
    if (!batch.bars.some((b) => b.symbol === SYM)) return [];
    closes[state.seq] = Number(price);
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const heldQty = positionQty(state);
    const flat = heldQty <= 0n;
    if (flat) {
      core = null;
      legs = [];
    }

    // --- exits first: a core exit sells everything, a scalp exit trims $110.
    if (!flat && core !== null && core.entry !== null) {
      core.peak = Math.max(core.peak, Number(price));
      core.held += 1;
      if (
        Number(price) / core.peak - 1 <= -CORE_TRAIL ||
        Number(price) / core.entry - 1 >= CORE_TP ||
        core.held >= CORE_MAX_HOLD
      ) {
        const sells = sellAllSlices(state, price, CORE_SLICES);
        core = null;
        legs = [];
        return sells;
      }
    }
    if (!flat && legs.length > 0) {
      const keep: Leg[] = [];
      let remaining = heldQty;
      for (const leg of legs) {
        if (leg.entry === null) {
          keep.push(leg);
          continue;
        }
        leg.peak = Math.max(leg.peak, Number(price));
        leg.held += 1;
        if (
          Number(price) / leg.peak - 1 <= -SCALP_TRAIL ||
          Number(price) / leg.entry - 1 >= SCALP_TP ||
          leg.held >= SCALP_MAX_HOLD
        ) {
          // Sell $110 worth, but never more than the position still
          // holds after the other exits decided in this same reply.
          const q = qtyForValue(state, SCALP_EXIT_VALUE, price);
          const sellQty = q < remaining ? q : remaining;
          if (sellQty > 0n) {
            remaining -= sellQty;
            orders.push({ side: 'sell', symbol: SYM, qty: sellQty, max_slippage_bps: SLIP_BPS, client_id: `scalp-sell-${state.seq}-${orders.length}` });
          }
        } else {
          keep.push(leg);
        }
      }
      legs = keep;
      if (orders.length > 0) return orders;
    }

    // --- entries. Core first: a 20-bar trend.
    if (closes.length > CORE_LB && closes[state.seq - CORE_LB] !== undefined) {
      const now = closes[state.seq]!;
      const then = closes[state.seq - CORE_LB]!;
      if (core === null && now / then - 1 >= CORE_TRIG) {
        const spend = (state.cash * CORE_SHARE) / 100n;
        const buys = buySlices(state, spend, CORE_SLICES, 'core');
        if (buys.length > 0) {
          core = { entry: null, peak: 0, held: 0 };
          return buys;
        }
      }
    }

    // --- scalp: a 1-bar jump, $100, while a leg slot, cash and room allow.
    if (closes.length >= 2 && legs.length < MAX_LEGS && state.seq >= 1) {
      const now = closes[state.seq]!;
      const prev = closes[state.seq - 1]!;
      if (now / prev - 1 >= SCALP_TRIG) {
        if (state.cash >= SCALP_SIZE && state.weightRoom(SYM) >= SCALP_SIZE) {
          return [{ side: 'buy', symbol: SYM, notional_quote_units: SCALP_SIZE, max_slippage_bps: SLIP_BPS, client_id: `scalp-${state.seq}` }];
        }
      }
    }

    return [];
  },
});
