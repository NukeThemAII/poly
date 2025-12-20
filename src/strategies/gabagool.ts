import { FeeModel, DEFAULT_FEES, estimateTakerFee } from "../domain/fees";
import {
  bpsToDecimal,
  calcAvgPairCost,
  calcLockedProfit,
  calcPairedQty,
  calcSkewRatio,
} from "../domain/math";
import { evaluateRisk, RiskLimits } from "../domain/risk";
import { MarketSnapshot, PositionState, Side } from "../domain/types";

export type GabagoolAction = "buy_yes" | "buy_no" | "hold";

export interface GabagoolParams extends RiskLimits {
  lotSizeShares: number;
  edgeBps: number;
  profitBufferUsdc: number;
}

export interface GabagoolInput {
  snapshot: MarketSnapshot;
  state: PositionState;
  params: GabagoolParams;
  fees?: FeeModel;
}

export interface CandidateEvaluation {
  action: GabagoolAction;
  side: Side;
  size: number;
  price: number;
  notional: number;
  fee: number;
  totalCost: number;
  pairedQty: number;
  avgPairCost: number;
  lockedProfit: number;
  deltaLockedProfit: number;
  skewRatio: number;
  projectedPairCost?: number;
  ok: boolean;
  reasons: string[];
}

export interface GabagoolDecision {
  action: GabagoolAction;
  reason: string;
  candidates: CandidateEvaluation[];
  selected?: CandidateEvaluation;
}

export function evaluateGabagoolDecision(input: GabagoolInput): GabagoolDecision {
  const fees = input.fees ?? DEFAULT_FEES;
  const current = computeMetrics(input.state);

  const candidates = [
    buildCandidate("YES", input, current),
    buildCandidate("NO", input, current),
  ];

  const valid = candidates.filter((candidate) => candidate.ok);
  if (valid.length === 0) {
    const reason = buildHoldReason(candidates);
    return { action: "hold", reason, candidates };
  }

  const best = chooseBestCandidate(valid, current);
  if (best.deltaLockedProfit <= 0 && current.lockedProfit >= input.params.profitBufferUsdc) {
    return {
      action: "hold",
      reason: "profit_locked",
      candidates,
    };
  }

  return {
    action: best.action,
    reason: "edge_ok",
    candidates,
    selected: best,
  };
}

function buildCandidate(
  side: Side,
  input: GabagoolInput,
  current: MetricsSnapshot,
): CandidateEvaluation {
  const { params, state, snapshot } = input;
  const lotSize = params.lotSizeShares;
  const reasons: string[] = [];

  const bestAsk = side === "YES" ? snapshot.bestAskYes : snapshot.bestAskNo;
  if (!bestAsk || !Number.isFinite(bestAsk.price)) {
    return buildInvalidCandidate(side, "no_liquidity", current, params);
  }

  if (bestAsk.size !== undefined && bestAsk.size < lotSize) {
    return buildInvalidCandidate(side, "insufficient_depth", current, params, bestAsk.price);
  }

  if (lotSize <= 0) {
    return buildInvalidCandidate(side, "lot_size_invalid", current, params, bestAsk.price);
  }

  const price = bestAsk.price;
  const notional = price * lotSize;
  const fee = estimateTakerFee(notional, input.fees);
  const totalCost = notional + fee;

  const nextState = {
    qYes: side === "YES" ? state.qYes + lotSize : state.qYes,
    qNo: side === "NO" ? state.qNo + lotSize : state.qNo,
    costTotal: state.costTotal + totalCost,
  };

  const pairedQty = calcPairedQty(nextState.qYes, nextState.qNo);
  const avgPairCost = calcAvgPairCost(nextState.costTotal, pairedQty);
  const lockedProfit = calcLockedProfit(nextState.qYes, nextState.qNo, nextState.costTotal);
  const deltaLockedProfit = lockedProfit - current.lockedProfit;
  const skewRatio = calcSkewRatio(nextState.qYes, nextState.qNo);

  const projectedPairCost = computeProjectedPairCost(
    side,
    lotSize,
    state.costTotal,
    totalCost,
    snapshot,
    input.fees,
    pairedQty,
    avgPairCost,
  );

  const risk = evaluateRisk({
    side,
    price,
    size: lotSize,
    bestAsk: bestAsk.price,
    limits: params,
    state,
  });

  if (!risk.ok) {
    reasons.push(...risk.reasons);
  }

  const edgeThreshold = 1 - bpsToDecimal(params.edgeBps);
  if (projectedPairCost === undefined || projectedPairCost > edgeThreshold) {
    reasons.push("edge_not_met");
  }

  const ok = reasons.length === 0;

  return {
    action: side === "YES" ? "buy_yes" : "buy_no",
    side,
    size: lotSize,
    price,
    notional,
    fee,
    totalCost,
    pairedQty,
    avgPairCost,
    lockedProfit,
    deltaLockedProfit,
    skewRatio,
    projectedPairCost,
    ok,
    reasons,
  };
}

function buildInvalidCandidate(
  side: Side,
  reason: string,
  current: MetricsSnapshot,
  params: GabagoolParams,
  price = 0,
): CandidateEvaluation {
  return {
    action: side === "YES" ? "buy_yes" : "buy_no",
    side,
    size: params.lotSizeShares,
    price,
    notional: 0,
    fee: 0,
    totalCost: 0,
    pairedQty: current.pairedQty,
    avgPairCost: current.avgPairCost,
    lockedProfit: current.lockedProfit,
    deltaLockedProfit: 0,
    skewRatio: current.skewRatio,
    projectedPairCost: undefined,
    ok: false,
    reasons: [reason],
  };
}

interface MetricsSnapshot {
  pairedQty: number;
  avgPairCost: number;
  lockedProfit: number;
  skewRatio: number;
}

function computeMetrics(state: PositionState): MetricsSnapshot {
  const pairedQty = calcPairedQty(state.qYes, state.qNo);
  return {
    pairedQty,
    avgPairCost: calcAvgPairCost(state.costTotal, pairedQty),
    lockedProfit: calcLockedProfit(state.qYes, state.qNo, state.costTotal),
    skewRatio: calcSkewRatio(state.qYes, state.qNo),
  };
}

function computeProjectedPairCost(
  side: Side,
  lotSize: number,
  costTotal: number,
  totalCost: number,
  snapshot: MarketSnapshot,
  fees: FeeModel | undefined,
  pairedQty: number,
  avgPairCost: number,
): number | undefined {
  if (pairedQty > 0) {
    return avgPairCost;
  }
  const otherBestAsk = side === "YES" ? snapshot.bestAskNo : snapshot.bestAskYes;
  if (!otherBestAsk) {
    return undefined;
  }
  const otherNotional = otherBestAsk.price * lotSize;
  const otherFee = estimateTakerFee(otherNotional, fees);
  const projectedCost = costTotal + totalCost + otherNotional + otherFee;
  return projectedCost / lotSize;
}

function chooseBestCandidate(candidates: CandidateEvaluation[], current: MetricsSnapshot): CandidateEvaluation {
  return [...candidates]
    .sort((a, b) => {
      if (b.deltaLockedProfit !== a.deltaLockedProfit) {
        return b.deltaLockedProfit - a.deltaLockedProfit;
      }
      const skewDeltaA = Math.abs(current.skewRatio - 1) - Math.abs(a.skewRatio - 1);
      const skewDeltaB = Math.abs(current.skewRatio - 1) - Math.abs(b.skewRatio - 1);
      if (skewDeltaB !== skewDeltaA) {
        return skewDeltaB - skewDeltaA;
      }
      return a.side.localeCompare(b.side);
    })[0];
}

function buildHoldReason(candidates: CandidateEvaluation[]): string {
  const reasons = new Set<string>();
  for (const candidate of candidates) {
    for (const reason of candidate.reasons) {
      reasons.add(reason);
    }
  }
  if (reasons.size === 0) {
    return "no_candidates";
  }
  return Array.from(reasons).join("|");
}
