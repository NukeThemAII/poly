import { OrderBook, OrderBookLevel, PriceSize } from "./types";

export function getBestAsk(levels: OrderBookLevel[]): OrderBookLevel | undefined {
  return levels.length > 0 ? levels[0] : undefined;
}

export function getBestBid(levels: OrderBookLevel[]): OrderBookLevel | undefined {
  return levels.length > 0 ? levels[0] : undefined;
}

export function getMidprice(book: OrderBook): number | undefined {
  const ask = getBestAsk(book.asks);
  const bid = getBestBid(book.bids);
  if (!ask || !bid) {
    return undefined;
  }
  return (ask.price + bid.price) / 2;
}

export function normalizeLevels(levels: PriceSize[]): OrderBookLevel[] {
  return levels
    .map((level) => ({
      price: Number(level.price),
      size: Number(level.size),
    }))
    .filter((level) => Number.isFinite(level.price) && Number.isFinite(level.size));
}
