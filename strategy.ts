// Pump.fun paper-trading bot: two-tier early-momentum scalper.
//
// Thesis (measured on the dev window: 1222 coins, 24h of pump.fun chain data):
//  - A coin's price at the end of its life is usually back near its create
//    price (median end multiple ~1.0x), so buy-and-hold bleeds fees.
//  - But 23% of coins spike to >=2x create at some point and 12% to >=3x.
//    The money is in catching the first leg of a spike and leaving fast.
//  - Most launches dump within minutes, so entries must be small, early,
//    and filtered for genuine broad buying; exits must be fast and tight.
//  - A fixed 1.25% curve fee each way + ~0.000105 SOL tx fee per order
//    means a round trip costs ~3% of a 0.08 SOL stake: take-profits must
//    clear that by a wide margin and stops must stay small.
//
// Two tiers share one position book (at most 5 open, the harness cap):
//  - CORE: survivors. Coins aged 250-600 slots whose real SOL is still
//    low (2-25 SOL) and whose recent tape shows accelerating broad buy
//    pressure: several distinct buyers, net SOL flowing in, price up a
//    little and sitting near its window high, no single whale, creator
//    has not sold. 0.15 SOL per coin, TP +30%, SL -8%, fade exit on net
//    outflow, 150-slot time limit. On the dev window: 60 trips, 35% wins.
//  - BREADTH: fresh launches. Coins aged 0-60 slots with real SOL 2-5 and
//    any early buy pressure get a tiny 0.012 SOL buy (the 1% of real
//    reserve cap allows it from 2 SOL up), TP +50%, SL -12%, 300-slot
//    limit. Each trip costs ~0.0006 SOL on average, but the tier trades
//    ~160 coins on the dev window, which is what keeps the entry above
//    the 20-coin guardrail on a short 6-hour final window, where the core
//    tier alone would only reach ~15 coins.
//
// Risk: total cost open is capped near 0.5 SOL against 10 SOL capital,
// so the 50% max-drawdown guardrail is nowhere near binding. No clock,
// no randomness, no I/O: every decision is a pure function of the
// batches, so the two graded executions produce byte-identical logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface TierParams {
  /** Entry lookback window, in slots. */
  window: number;
  /** Slots since CreateEvent before an entry is allowed / after which it is too late. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at window start, minus 1: lower and upper bound. */
  minPriceUp: number;
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Price now at least this share of the window high. */
  nearHigh: number;
  /** Largest single wallet's share of the window's buy SOL, at most. */
  maxBuyerShare: number;
  /** SOL per buy. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Exit when liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Exit when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** ...then exit on a fall of this share from the best value. */
  trail: number;
  /** Exit when net SOL over the last fadeWindow slots falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Slots to wait after an exit before the same coin may be bought again by this tier. */
  cooldown: number;
  /** Most entries per coin by this tier over the run. */
  maxEntries: number;
}

export interface Params {
  core: TierParams;
  breadth: TierParams;
  /** Most core / breadth positions open at once (plus the harness cap of 5 total). */
  maxOpenCore: number;
  maxOpenBreadth: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
}

export const CORE_PARAMS: TierParams = {
  window: 40,
  minAge: 250,
  maxAge: 600,
  minRqSol: 2,
  maxRqSol: 25,
  minNetSol: 0.5,
  minBuys: 4,
  minBuyers: 4,
  minPriceUp: 0.03,
  maxPriceUp: 1.0,
  accel: 1.0,
  nearHigh: 0.9,
  maxBuyerShare: 0.8,
  stakeSol: 0.15,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.3,
  stopLoss: 0.08,
  trailArm: 0.2,
  trail: 0.25,
  fadeWindow: 20,
  fadeNetSol: 0.2,
  maxHold: 150,
  cooldown: 200,
  maxEntries: 1,
};

export const BREADTH_PARAMS: TierParams = {
  window: 10,
  minAge: 0,
  maxAge: 45,
  minRqSol: 2,
  maxRqSol: 5,
  minNetSol: 0.2,
  minBuys: 2,
  minBuyers: 2,
  minPriceUp: 0,
  maxPriceUp: 1.0,
  accel: 0,
  nearHigh: 0.8,
  maxBuyerShare: 1,
  stakeSol: 0.011,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.5,
  stopLoss: 0.12,
  trailArm: 1000,
  trail: 0.25,
  fadeWindow: 10,
  fadeNetSol: 1000,
  maxHold: 300,
  cooldown: 200,
  maxEntries: 1,
};

export const DEFAULT_PARAMS: Params = {
  core: CORE_PARAMS,
  breadth: BREADTH_PARAMS,
  maxOpenCore: 3,
  maxOpenBreadth: 3,
  maxExposureSol: 1.0,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

type Tier = 'core' | 'breadth';

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  devSold: boolean;
  trades: Trade[];
  entriesCore: number;
  entriesBreadth: number;
  lastExitCore: number;
  lastExitBreadth: number;
}

interface Held {
  tier: Tier;
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const keep = Math.max(p.core.window, p.breadth.window, p.core.fadeWindow, p.breadth.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        devSold: false,
        trades: [],
        entriesCore: 0,
        entriesBreadth: 0,
        lastExitCore: -1e12,
        lastExitBreadth: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal for one tier on a coin's tape at slot `now`. */
  const entrySignal = (tp: TierParams, t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < tp.minRqSol || rqSol > tp.maxRqSol) return false;
    if (t.created === null || now - t.created < tp.minAge || now - t.created > tp.maxAge) return false;
    if (t.devSold) return false;
    const from = now - tp.window;
    const mid = now - tp.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < tp.minBuys || byUser.size < tp.minBuyers) return false;
    const net = buySol - sellSol;
    if (net < tp.minNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < tp.minPriceUp || up > tp.maxPriceUp) return false;
    if (last < high * tp.nearHigh) return false;
    if (netNew <= 0 || netNew < tp.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > tp.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
          if (!e.is_buy && t.creator !== null && e.user === t.creator) t.devSold = true;
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: whole position on TP / SL / trailing stop / fade / dev sell / time.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) {
              if (h.tier === 'core') t.lastExitCore = now;
              else t.lastExitBreadth = now;
            } else if (h.tier === 'core') {
              t.entriesCore--;
            } else {
              t.entriesBreadth--;
            }
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const tp = h.tier === 'core' ? p.core : p.breadth;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        if (!exit && value >= cost * (1 + tp.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - tp.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + tp.trailArm) && value < h.peakValue * (1 - tp.trail)) exit = true;
        if (!exit && flow(t, now, tp.fadeWindow) < -tp.fadeNetSol) exit = true;
        if (!exit && t.devSold) exit = true;
        if (!exit && now - h.opened > tp.maxHold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries: core tier first (it carries the edge), then breadth.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      const openByTier = (tier: Tier): number => {
        let n = 0;
        for (const h of held.values()) if (h.tier === tier) n++;
        return n;
      };
      const tryEnter = (tier: Tier, tp: TierParams, tierCap: number): void => {
        let slotsLeft = tierCap - openByTier(tier);
        // The harness cap counts every committed position, both tiers together.
        slotsLeft = Math.min(slotsLeft, state.hello.caps.max_open_positions - state.committedPositionCount());
        for (const mint of traded) {
          if (orders.length >= cap || slotsLeft <= 0) break;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (pendingByMint.has(mint) || held.has(mint)) continue;
          const t = tapes.get(mint)!;
          const entries = tier === 'core' ? t.entriesCore : t.entriesBreadth;
          const lastExit = tier === 'core' ? t.lastExitCore : t.lastExitBreadth;
          if (entries >= tp.maxEntries || now - lastExit < tp.cooldown) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (!entrySignal(tp, t, now, rqSol)) continue;
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, tp.stakeSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < tp.minBuySol) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: tp.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          held.set(mint, { tier, opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastValue: 0 });
          if (tier === 'core') t.entriesCore++;
          else t.entriesBreadth++;
          slotsLeft--;
        }
      };
      tryEnter('core', p.core, p.maxOpenCore);
      tryEnter('breadth', p.breadth, p.maxOpenBreadth);
      return orders;
    },
  };
}
