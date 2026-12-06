/** Conservative arithmetic for a WETH-denominated atomic round trip. */
export function mulBpsDown(value: bigint, bps: number): bigint {
  if (value < 0n || !Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error("INVALID_BPS_INPUT");
  return value * BigInt(10_000 - bps) / 10_000n;
}

export function mulBpsUp(value: bigint, bps: number): bigint {
  if (value < 0n || !Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error("INVALID_BPS_INPUT");
  const numerator = value * BigInt(10_000 + bps);
  return (numerator + 9_999n) / 10_000n;
}

export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) throw new Error("INVALID_DIVISION");
  return (numerator + denominator - 1n) / denominator;
}

export function weiToUsd(amountWei: bigint, assetUsd: number): number {
  if (!Number.isFinite(assetUsd) || assetUsd <= 0) throw new Error("INVALID_ASSET_USD_PRICE");
  return Number(amountWei) / 1e18 * assetUsd;
}

export function usdToWei(usd: number, assetUsd: number): bigint {
  if (!Number.isFinite(usd) || usd < 0 || !Number.isFinite(assetUsd) || assetUsd <= 0) {
    throw new Error("INVALID_USD_CONVERSION");
  }
  return BigInt(Math.ceil((usd / assetUsd) * 1e18));
}

export type WorstCaseEconomicsInput = {
  principalWei: bigint;
  firstLegMaxInputWei: bigint;
  secondLegMinOutputWei: bigint;
  flashLoanFeeWei: bigint;
  relayerFeeWei: bigint;
  gasCostWei: bigint;
  assetUsd: number;
};

export type WorstCaseEconomics = {
  grossBeforeFlashAndNetworkCostsUsd: number;
  flashLoanFeeUsd: number;
  relayerFeeUsd: number;
  gasCostUsd: number;
  netProfitUsd: number;
  worstCaseResidualWei: bigint;
};

/**
 * The first leg is exact-output and bounded by firstLegMaxInputWei; the second
 * is exact-input and bounded below by secondLegMinOutputWei. Pool fees and
 * price impact are already embedded in these quoter amounts and must not be
 * deducted a second time.
 */
export function calculateWorstCaseEconomics(input: WorstCaseEconomicsInput): WorstCaseEconomics {
  const values = [input.principalWei, input.firstLegMaxInputWei, input.secondLegMinOutputWei,
    input.flashLoanFeeWei, input.relayerFeeWei, input.gasCostWei];
  if (values.some(v => v < 0n) || input.principalWei === 0n) throw new Error("INVALID_ECONOMIC_INPUT");
  if (input.firstLegMaxInputWei > input.principalWei) throw new Error("FIRST_LEG_EXCEEDS_FLASH_PRINCIPAL");
  const grossWei = input.secondLegMinOutputWei - input.firstLegMaxInputWei;
  const grossUsd = weiToUsd(grossWei, input.assetUsd);
  const flashLoanFeeUsd = weiToUsd(input.flashLoanFeeWei, input.assetUsd);
  const relayerFeeUsd = weiToUsd(input.relayerFeeWei, input.assetUsd);
  const gasCostUsd = weiToUsd(input.gasCostWei, input.assetUsd);
  return {
    grossBeforeFlashAndNetworkCostsUsd: grossUsd,
    flashLoanFeeUsd,
    relayerFeeUsd,
    gasCostUsd,
    netProfitUsd: grossUsd - flashLoanFeeUsd - relayerFeeUsd - gasCostUsd,
    worstCaseResidualWei: grossWei - input.flashLoanFeeWei - input.relayerFeeWei - input.gasCostWei
  };
}
