export type Side = "YES" | "NO";

export interface PriceSize {
  price: number;
  size: number;
}

export interface OrderBookLevel {
  price: number;
  size: number;
}

export interface OrderBook {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface MarketSnapshot {
  marketId?: string;
  tokenIdYes?: string;
  tokenIdNo?: string;
  bestAskYes?: PriceSize;
  bestAskNo?: PriceSize;
  bestBidYes?: PriceSize;
  bestBidNo?: PriceSize;
  midpriceYes?: number;
  midpriceNo?: number;
  ts?: string;
}

export interface PositionState {
  qYes: number;
  qNo: number;
  costTotal: number;
}
