export const TINY = 1e-9;

export function bpsToDecimal(bps: number): number {
  return bps / 10_000;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function calcPairedQty(qYes: number, qNo: number): number {
  return Math.min(qYes, qNo);
}

export function calcAvgPairCost(costTotal: number, pairedQty: number): number {
  const denom = pairedQty > 0 ? pairedQty : TINY;
  return costTotal / denom;
}

export function calcLockedProfit(qYes: number, qNo: number, costTotal: number): number {
  const payoutWorst = calcPairedQty(qYes, qNo) * 1.0;
  return payoutWorst - costTotal;
}

export function calcSkewRatio(qYes: number, qNo: number): number {
  if (qNo === 0 && qYes === 0) {
    return 1;
  }
  if (qNo === 0) {
    return Number.POSITIVE_INFINITY;
  }
  return qYes / qNo;
}
