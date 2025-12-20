import { calcSkewRatio } from "./math";

export interface RiskLimits {
  maxUsdcExposure: number;
  maxSharesPerOrder: number;
  maxSlippageBps: number;
  skewMin: number;
  skewMax: number;
}

export interface RiskContext {
  qYes: number;
  qNo: number;
  costTotal: number;
}

export interface RiskCheckInput {
  side: "YES" | "NO";
  price: number;
  size: number;
  bestAsk: number;
  limits: RiskLimits;
  state: RiskContext;
}

export interface RiskCheckResult {
  ok: boolean;
  reasons: string[];
}

export function evaluateRisk(input: RiskCheckInput): RiskCheckResult {
  const reasons: string[] = [];

  if (input.size > input.limits.maxSharesPerOrder) {
    reasons.push("size_exceeds_max_shares");
  }

  const notional = input.price * input.size;
  if (input.state.costTotal + notional > input.limits.maxUsdcExposure) {
    reasons.push("max_exposure_exceeded");
  }

  const maxPrice = input.bestAsk * (1 + input.limits.maxSlippageBps / 10_000);
  if (input.price > maxPrice) {
    reasons.push("slippage_guard");
  }

  if (!canTradeSide(input.side, input.state.qYes, input.state.qNo, input.limits)) {
    reasons.push("skew_guard");
  }

  return { ok: reasons.length === 0, reasons };
}

export function canTradeSide(
  side: "YES" | "NO",
  qYes: number,
  qNo: number,
  limits: Pick<RiskLimits, "skewMin" | "skewMax">,
): boolean {
  const ratio = calcSkewRatio(qYes, qNo);
  if (ratio > limits.skewMax) {
    return side === "NO";
  }
  if (ratio < limits.skewMin) {
    return side === "YES";
  }
  return true;
}

export function skewDirection(qYes: number, qNo: number, skewMin: number, skewMax: number): "balanced" | "yes" | "no" {
  const ratio = calcSkewRatio(qYes, qNo);
  if (ratio > skewMax) {
    return "yes";
  }
  if (ratio < skewMin) {
    return "no";
  }
  return "balanced";
}
