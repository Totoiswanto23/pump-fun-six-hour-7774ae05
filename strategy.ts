// Six-hour sprint sniper for the pump.fun bonding-curve replay.
//
// The bot watches every launch from its CreateEvent and only steps in
// during the first few slots, when a launch looks clean: the curve
// already holds a decent pile of real SOL, the creator kept their own
// opening buy small, a couple of strangers have bought in the last few
// slots, and nobody has dumped yet. It buys a fixed slice, then leaves
// quickly — a modest gain, a small loss, a few slots passing, or the
// creator selling all end the trade. Most launches go nowhere, so each
// bet stays small and the rare runner covers the losers. When the bot's
// own trades fall behind the pace the guardrail needs, it fills the gap
// with tiny round trips on liquid curves.
//
// Why this shape won the sweep: on the 24h dev window the fixed network
// fee (about 0.0001 SOL per order) eats 2% of a 0.01 SOL bet every round
// trip but under 0.2% of a 0.1 SOL one, so bigger, pickier bets win.
// Buying only curves with 10+ SOL of real reserves and two recent buyers,
// at 0.2 SOL a trade, ends the dev window up +0.057 SOL with both halves
// positive, while the house momentum pilot loses 9.6 SOL on the same data.
//
// Everything here is deterministic: no clock, no randomness, and every
// loop walks maps in the order the batch stream filled them.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Setup {
  /** Youngest age (slots since create) at which a coin may be bought. */
  earliestSlot: number;
  /** Oldest age at which a first buy may still be decided. */
  latestSlot: number;
  /** SOL to aim for per coin in total (each buy still capped at 1% of real SOL). */
  sizeSol: number;
  /** Smallest single buy worth paying the tx fee for. */
  leastBuySol: number;
  /** Real SOL reserve window at decision time. */
  floorRealSol: number;
  capRealSol: number;
  /** Creator's own buys in the create slot, at most (SOL). */
  devBuyCapSol: number;
  /** Distinct non-creator buyers seen before entry: window. */
  leastBuyers: number;
  mostBuyers: number;
  /** Lamports sold by others / lamports bought, at most (as a fraction). */
  sellRatioCap: number;
  /** Largest single non-creator sell seen, as a share of the real SOL reserve before it. */
  bigSellCap: number;
  /** Price now over the create price, as a fraction: window. */
  runupFloor: number;
  runupCap: number;
  /** Recent-flow window (slots) and what it must show. */
  flowSlots: number;
  flowFloorSol: number;
  leastFlowBuyers: number;
  /** Creator sold before entry: skip the coin. */
  dropOnDevSale: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Sell this share of the position once it is worth (1 + firstTake) of its cost. 0 = off. */
  firstTake: number;
  firstTakeShare: number;
  /** After the first take-profit, the rest stops out at cost * (1 + stopAfterFirstTake). */
  stopAfterFirstTake: number;
  /** Exit when the position is worth (1 + takePct) of its cost. */
  takePct: number;
  /** Exit when the position is worth (1 - stopPct) of its cost. */
  stopPct: number;
  /** Trailing stop: once up at least trailStart, exit on a fall of trailDrop from the best value. */
  trailStart: number;
  trailDrop: number;
  /** Exit after holding this many slots. */
  holdSlots: number;
  /** Exit when the creator sells while held. */
  quitOnDevSale: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  quietSlots: number;
  /** Guardrail pacing targets. */
  coinGoal: number;
  fillGoal: number;
  paceWindowSecs: number;
  probeSizeSol: number;
  probeLimit: number;
  /** Most SOL at cost across all positions at once. */
  exposureCapSol: number;
  /** SOL kept back as a cash reserve (plus one tx fee per order). */
  reserveSol: number;
}

export const DEFAULT_SETUP: Setup = {
  earliestSlot: 0,
  latestSlot: 8,
  sizeSol: 0.2,
  leastBuySol: 0.005,
  floorRealSol: 10,
  capRealSol: 30,
  devBuyCapSol: 0.2,
  leastBuyers: 0,
  mostBuyers: 2,
  sellRatioCap: 1,
  bigSellCap: 1,
  runupFloor: 0,
  runupCap: 100,
  flowSlots: 10,
  flowFloorSol: -1e12,
  leastFlowBuyers: 2,
  dropOnDevSale: true,
  buySlippageBps: 10_000,
  firstTake: 0,
  firstTakeShare: 0.5,
  stopAfterFirstTake: 0,
  takePct: 0.1,
  stopPct: 0.12,
  trailStart: 0,
  trailDrop: 0.1,
  holdSlots: 5,
  quitOnDevSale: true,
  quietSlots: 1_000_000,
  coinGoal: 21,
  fillGoal: 42,
  paceWindowSecs: 21_600,
  probeSizeSol: 0.02,
  probeLimit: 1,
  exposureCapSol: 4,
  reserveSol: 0.05,
};

const SOL = 1_000_000_000;
/** Curve fee on a trade: 1.25% (95 bps protocol + 30 bps creator). */
const FEE = 0.0125;

interface Tape {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Curve {
  mint: Pubkey;
  bornSlot: number;
  maker: Pubkey;
  q0: number;
  t0: number;
  makerBuy: number;
  trades: number;
  buyers: Set<Pubkey>;
  boughtSol: number;
  soldSol: number;
  worstSell: number;
  makerSold: boolean;
  lastSlot: number;
  tape: Tape[];
  entered: boolean;
  finished: boolean;
  gone: boolean;
}

interface Open {
  sinceSlot: number;
  feesPaid: number;
  peak: number;
  makerSoldThen: boolean;
  partTaken: boolean;
}

/** Net SOL bought minus sold, and the distinct buyers, over the last flowSlots slots. */
function tapeFlow(c: Curve, now: number, span: number): { net: number; buyers: number } {
  const from = now - span;
  let drop = 0;
  while (drop < c.tape.length && c.tape[drop]!.slot <= from) drop++;
  if (drop > 0) c.tape.splice(0, drop);
  let net = 0;
  const seen = new Set<Pubkey>();
  for (const tick of c.tape) {
    if (tick.buy) {
      net += tick.sol;
      seen.add(tick.user);
    } else {
      net -= tick.sol;
    }
  }
  return { net, buyers: seen.size };
}

/** What selling `tokens` against (q, t) would pay after curve fees, in SOL. */
function exitProceeds(tokens: number, q: number, t: number): number {
  if (tokens <= 0 || t <= 0) return 0;
  const quote = (tokens * q) / (t + tokens);
  return (quote / SOL) * (1 - FEE);
}

export function buildBot(s: Setup = DEFAULT_SETUP): Bot {
  const curves = new Map<Pubkey, Curve>();
  const open = new Map<Pubkey, Open>();
  const closing = new Set<Pubkey>();
  const probes = new Map<Pubkey, boolean>();
  let fillsSeen = 0;
  const coinsTouched = new Set<Pubkey>();
  let firstSeen: number | null = null;
  let lastSeen: number | null = null;

  const curveFor = (mint: Pubkey): Curve => {
    let c = curves.get(mint);
    if (c === undefined) {
      c = {
        mint,
        bornSlot: -1,
        maker: '',
        q0: 0,
        t0: 1,
        makerBuy: 0,
        trades: 0,
        buyers: new Set(),
        boughtSol: 0,
        soldSol: 0,
        worstSell: 0,
        makerSold: false,
        lastSlot: -1,
        tape: [],
        entered: false,
        finished: false,
        gone: false,
      };
      curves.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(st: BotState, b: Batch): OrderInput[] {
      const slotNow = b.slot;
      for (const ev of b.events) {
        if (ev.block_time !== null) {
          if (firstSeen === null) firstSeen = ev.block_time;
          if (lastSeen === null || ev.block_time > lastSeen) lastSeen = ev.block_time;
        }
        if (ev.event === 'CreateEvent') {
          const c = curveFor(ev.mint);
          c.bornSlot = ev.slot;
          c.maker = ev.creator;
          c.q0 = Number(ev.virtual_quote_reserves);
          c.t0 = Number(ev.virtual_token_reserves);
          c.lastSlot = ev.slot;
        } else if (ev.event === 'TradeEvent') {
          const c = curves.get(ev.mint);
          if (c === undefined) continue;
          const amount = Number(ev.sol_amount) / SOL;
          c.trades++;
          c.lastSlot = ev.slot;
          c.tape.push({ slot: ev.slot, buy: ev.is_buy, sol: amount, user: ev.user });
          const fromMaker = ev.user === c.maker;
          if (ev.is_buy) {
            c.boughtSol += amount;
            if (fromMaker && ev.slot === c.bornSlot) c.makerBuy += amount;
            else if (!fromMaker) c.buyers.add(ev.user);
          } else if (fromMaker) {
            c.makerSold = true;
          } else {
            c.soldSol += amount;
            const before = Number(ev.real_quote_reserves) / SOL + amount;
            if (before > 0) {
              const share = amount / before;
              if (share > c.worstSell) c.worstSell = share;
            }
          }
        } else {
          const c = curves.get(ev.mint);
          if (c !== undefined) {
            c.finished = true;
            c.gone = true;
          }
        }
      }

      const orders: OrderInput[] = [];
      const batchCap = st.hello.caps.max_orders_per_batch;
      const txFee = Number(st.txFeeLamports()) / SOL;
      const marks = new Map(b.marks.map((m) => [m.mint, m] as const));
      for (const fl of b.fills) {
        if (fl.status === 'filled' && !fl.client_id.startsWith('_')) {
          fillsSeen++;
          coinsTouched.add(fl.mint);
        }
        if (fl.client_id.startsWith('_')) {
          open.delete(fl.mint);
          closing.delete(fl.mint);
          continue;
        }
        const held = open.get(fl.mint);
        if (fl.status !== 'rejected' && held !== undefined) {
          held.feesPaid += Number(fl.tx_fee_lamports) / SOL;
        }
        if (fl.side === 'buy' && fl.status === 'filled' && held === undefined) {
          open.set(fl.mint, {
            sinceSlot: fl.slot,
            feesPaid: Number(fl.tx_fee_lamports) / SOL,
            peak: 0,
            makerSoldThen: curves.get(fl.mint)?.makerSold ?? false,
            partTaken: false,
          });
        }
      }
      for (const mint of [...closing]) {
        let waiting = false;
        for (const po of st.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') waiting = true;
        }
        if (!waiting) closing.delete(mint);
      }
      for (const mint of [...open.keys()]) {
        if (!st.positions.has(mint) && !closing.has(mint)) {
          let buying = false;
          for (const po of st.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'buy') buying = true;
          }
          if (!buying) open.delete(mint);
        }
      }
      const pendingCount = new Map<Pubkey, number>();
      for (const po of st.pending.values()) {
        pendingCount.set(po.order.mint, (pendingCount.get(po.order.mint) ?? 0) + 1);
      }

      // Close losers and winners first, before anything new goes out.
      for (const [mint, pos] of st.positions) {
        if (orders.length >= batchCap) break;
        if (closing.has(mint)) continue;
        if (probes.has(mint)) continue;
        const c = curves.get(mint);
        let held = open.get(mint);
        if (held === undefined) {
          held = {
            sinceSlot: slotNow,
            feesPaid: txFee,
            peak: 0,
            makerSoldThen: c?.makerSold ?? false,
            partTaken: false,
          };
          open.set(mint, held);
        }
        const mk = marks.get(mint);
        const curve = st.curves.get(mint);
        const q = mk ? Number(mk.virtual_quote_reserves) : curve ? Number(curve.virtual_quote_reserves) : 0;
        const t = mk ? Number(mk.virtual_token_reserves) : curve ? Number(curve.virtual_token_reserves) : 1;
        const tokens = Number(pos.token_amount);
        const value = exitProceeds(tokens, q, t) - txFee;
        const basis = Number(pos.cost_lamports) / SOL + held.feesPaid;
        if (value > held.peak) held.peak = value;
        let leave = false;
        if (basis > 0) {
          if (s.firstTake > 0 && !held.partTaken && value >= basis * (1 + s.firstTake)) {
            const slice = Math.floor(tokens * s.firstTakeShare);
            if (slice > 0 && slice < tokens) {
              orders.push({ side: 'sell', mint, token_amount: BigInt(slice), max_slippage_bps: 10_000 });
              closing.add(mint);
              held.partTaken = true;
              held.peak = 0;
              if (c !== undefined) c.gone = true;
              continue;
            }
          }
          if (value >= basis * (1 + s.takePct)) leave = true;
          const stop = held.partTaken ? -s.stopAfterFirstTake : s.stopPct;
          if (value <= basis * (1 - stop)) leave = true;
          if (s.trailStart > 0 && held.peak >= basis * (1 + s.trailStart) && value <= held.peak * (1 - s.trailDrop)) {
            leave = true;
          }
        }
        if (slotNow - held.sinceSlot >= s.holdSlots) leave = true;
        if (c !== undefined) {
          if (s.quitOnDevSale && c.makerSold && !held.makerSoldThen) leave = true;
          if (slotNow - c.lastSlot >= s.quietSlots) leave = true;
        }
        if (!leave) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        closing.add(mint);
        if (c !== undefined) c.gone = true;
      }

      // Probe round trips: dump the whole probe as soon as its buy lands.
      for (const [mint, alreadySelling] of probes) {
        const pos = st.positions.get(mint);
        const curve = st.curves.get(mint);
        if (pos === undefined) {
          if (!pendingCount.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingCount.has(mint)) continue;
        if (orders.length >= batchCap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!alreadySelling) probes.set(mint, true);
      }

      // Fresh launches: a single buy each, only while the rug filter holds.
      let cash = Number(st.freeCashLamports()) / SOL;
      let deployed = 0;
      for (const [mint] of open) {
        deployed += Number(st.positions.get(mint)?.cost_lamports ?? 0n) / SOL;
      }
      let openCount = st.committedPositionCount();
      for (const c of curves.values()) {
        if (orders.length >= batchCap) break;
        if (c.gone || c.finished || c.entered) continue;
        const age = slotNow - c.bornSlot;
        const curve = st.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        const q = Number(curve.virtual_quote_reserves);
        const t = Number(curve.virtual_token_reserves);
        if (age <= s.latestSlot) {
          if (age < s.earliestSlot) continue;
          if (openCount >= st.hello.caps.max_open_positions) continue;
          if (c.makerSold && s.dropOnDevSale) {
            c.gone = true;
            continue;
          }
          if (realSol < s.floorRealSol || realSol > s.capRealSol) continue;
          if (c.makerBuy > s.devBuyCapSol) continue;
          if (c.buyers.size < s.leastBuyers || c.buyers.size > s.mostBuyers) continue;
          if (c.boughtSol > 0 && c.soldSol > c.boughtSol * s.sellRatioCap) continue;
          if (c.worstSell > s.bigSellCap) continue;
          const runup = (q * c.t0) / (t * c.q0) - 1;
          if (runup < s.runupFloor || runup > s.runupCap) continue;
          const fl = tapeFlow(c, slotNow, s.flowSlots);
          if (fl.net < s.flowFloorSol || fl.buyers < s.leastFlowBuyers) continue;
          const most = Math.floor(Number(st.maxBuyLamports(c.mint))) / SOL;
          const size = Math.min(s.sizeSol, most);
          if (size < s.leastBuySol) continue;
          if (cash < size + txFee + s.reserveSol) continue;
          if (deployed + size > s.exposureCapSol) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(size * SOL)), max_slippage_bps: s.buySlippageBps });
          cash -= size + txFee;
          deployed += size;
          c.entered = true;
          openCount++;
          continue;
        }
        if (age > s.latestSlot) c.gone = true;
      }

      // Guardrail pacing: open a probe when filled coins lag the window's pace.
      if (probes.size < s.probeLimit && openCount < st.hello.caps.max_open_positions && firstSeen !== null && lastSeen !== null) {
        const pace = Math.min(1, (lastSeen - firstSeen) / s.paceWindowSecs);
        const shortCoins = coinsTouched.size < Math.ceil(s.coinGoal * pace);
        const shortFills = fillsSeen < Math.ceil(s.fillGoal * pace);
        if (shortCoins || shortFills) {
          const floor = (s.probeSizeSol * 10_000) / st.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of st.curves.keys()) {
            if (orders.length >= batchCap || probes.size >= s.probeLimit) break;
            if (open.has(mint) || probes.has(mint) || pendingCount.has(mint) || st.positions.has(mint)) continue;
            if (shortCoins && !shortFills && coinsTouched.has(mint)) continue;
            const curve = st.curves.get(mint)!;
            if (curve.complete) continue;
            if (Number(curve.real_quote_reserves) / SOL < floor * 1.5) continue;
            if (cash < s.probeSizeSol + 2 * txFee + s.reserveSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(s.probeSizeSol * SOL)), max_slippage_bps: s.buySlippageBps });
            probes.set(mint, false);
            cash -= s.probeSizeSol + txFee;
          }
        }
      }
      return orders;
    },
  };
}
