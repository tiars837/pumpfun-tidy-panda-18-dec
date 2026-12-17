// Pump.fun 6H paper sprint bot.
//
// The hello message fixes the rules of the run: 10 SOL of paper capital, at
// most 5 open positions, every buy capped at 1% of the coin's real SOL
// reserve, and orders decided on a batch fill two slots later. Each batch
// carries that slot's events plus the fills of orders sent earlier, so the
// bot decides purely from hello/batch/orders/slot state and stays
// deterministic across the two verification runs.
//
// Strategy: snipe fresh creations only while the crowd is arriving but the
// price has barely moved, cut losers fast, trail winners, and loosen the
// entry rules just enough to keep the round-trip pace the guardrail needs
// (20 coins with a buy of at least 0.01 SOL inside the 6-hour window).
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const MIN_BUY = 10_500_000n; // just above the 0.01 SOL round-trip floor
const MAX_BUY = LAMPORTS_PER_SOL / 50n; // 0.02 SOL ceiling per coin
const FILLER_BUY = 10_600_000n; // minimum size for pace-keeping entries
const MAX_POSITIONS = 5;
const PACE_SLOTS = 4200; // one round trip per this many slots keeps pace

interface Coin {
  createdSlot: number;
  createPrice: number; // virtual quote per virtual token at creation
  creator: string;
  buyers: Set<string>;
  creatorSold: boolean;
  lastWasBuy: boolean;
  bought: boolean;
}

interface Held {
  entrySlot: number;
  peakRatio: number;
  armed: boolean;
  selling: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
let firstSlot = -1;
let roundTrips = 0;
const countedTrips = new Set<string>();

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

// Estimated SOL back from selling `tokens` into the curve, before the
// harness's own fee deduction; good enough for ratio-based exits.
function sellEstimate(tokens: bigint, virtualQuote: bigint, virtualToken: bigint): number {
  const t = Number(tokens);
  const vq = Number(virtualQuote);
  const vt = Number(virtualToken);
  if (t <= 0 || vt <= 0) return 0;
  return (t * vq) / (vt + t);
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders = [];

    // Learn from this batch's events before deciding anything.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          createdSlot: e.slot,
          createPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          creator: e.creator,
          buyers: new Set(),
          creatorSold: false,
          lastWasBuy: false,
          bought: false,
        });
      } else if (e.event === 'TradeEvent') {
        let coin = coins.get(e.mint);
        if (!coin) {
          coin = {
            createdSlot: e.slot,
            createPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            creator: e.creator,
            buyers: new Set(),
            creatorSold: false,
            lastWasBuy: false,
            bought: false,
          };
          coins.set(e.mint, coin);
        }
        if (e.is_buy) coin.buyers.add(e.user);
        if (!e.is_buy && e.user === coin.creator) coin.creatorSold = true;
        coin.lastWasBuy = e.is_buy;
      }
    }

    // Count finished round trips from fills so the pace guard knows where
    // it stands; a filled sell of a coin we bought completes one trip.
    for (const f of batch.fills) {
      if (f.side === 'sell' && f.status === 'filled' && !f.client_id.startsWith('_')) {
        if (!countedTrips.has(f.mint)) {
          countedTrips.add(f.mint);
          roundTrips++;
        }
        held.delete(f.mint);
      }
      if (f.side === 'buy' && f.status === 'rejected') {
        const coin = coins.get(f.mint);
        if (coin) coin.bought = false;
      }
    }

    // Exits first: free the slots before looking for new entries.
    for (const [mint, pos] of state.positions) {
      let h = held.get(mint);
      if (!h) {
        h = { entrySlot: slot, peakRatio: 1, armed: false, selling: false };
        held.set(mint, h);
      }
      if (h.selling) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const cost = Number(pos.cost_lamports);
      if (cost <= 0) continue;
      const ratio = sellEstimate(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) / cost;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      if (ratio >= 1.15) h.armed = true;
      const age = slot - h.entrySlot;
      const stopLoss = ratio <= 0.95;
      const trailExit = h.armed && ratio <= h.peakRatio * 0.9;
      const staleExit = !h.armed && age >= 2400;
      const hardExit = age >= 9000;
      if (stopLoss || trailExit || staleExit || hardExit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 5000 });
        h.selling = true;
      }
    }

    // Pace: the final window is about 101k slots and needs 20 round trips.
    // When finished trips plus open positions fall behind one per
    // PACE_SLOTS, entry rules loosen until the pace recovers.
    const elapsed = slot - firstSlot;
    const behindPace = roundTrips + state.committedPositionCount() < elapsed / PACE_SLOTS;

    if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < MAX_POSITIONS) {
      const maxAge = behindPace ? 150 : 60;
      const maxRise = behindPace ? 1.1 : 1.05;
      const minBuyers = behindPace ? 4 : 8;
      for (const [mint, coin] of coins) {
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= MAX_POSITIONS) break;
        if (coin.bought || coin.creatorSold || !coin.lastWasBuy) continue;
        if (slot - coin.createdSlot > maxAge) continue;
        if (coin.buyers.size < minBuyers) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const now = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (coin.createPrice <= 0 || now > coin.createPrice * maxRise) continue;
        const cap = state.maxBuyLamports(mint);
        const wanted = behindPace ? FILLER_BUY : MAX_BUY;
        const size = cap < wanted ? cap : wanted;
        if (size < MIN_BUY) continue;
        if (size > state.freeCashLamports()) continue;
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: 1000 });
        coin.bought = true;
      }
    }

    // Forget stale coins so the map stays small over a long window.
    if (coins.size > 4000) {
      for (const [mint, coin] of coins) {
        if (slot - coin.createdSlot > 2000 && !state.positions.has(mint)) coins.delete(mint);
      }
    }

    return orders.slice(0, 16);
  },
});
