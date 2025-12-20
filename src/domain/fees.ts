export interface FeeModel {
  makerBps: number;
  takerBps: number;
  flatFeeUsdc: number;
}

export const DEFAULT_FEES: FeeModel = {
  makerBps: 0,
  takerBps: 0,
  flatFeeUsdc: 0,
};

export function estimateTakerFee(notional: number, fees: FeeModel = DEFAULT_FEES): number {
  return (notional * fees.takerBps) / 10_000 + fees.flatFeeUsdc;
}

export function estimateMakerFee(notional: number, fees: FeeModel = DEFAULT_FEES): number {
  return (notional * fees.makerBps) / 10_000 + fees.flatFeeUsdc;
}
