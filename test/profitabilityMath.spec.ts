import { expect } from "chai";
import { calculateWorstCaseEconomics, mulBpsDown, mulBpsUp } from "../src/engine/profitability.js";

describe("Aegis worst-case arbitrage economics", () => {
  it("applies upward and downward slippage bounds with integer rounding", () => {
    expect(mulBpsUp(1000n, 100)).to.equal(1010n);
    expect(mulBpsDown(1000n, 100)).to.equal(990n);
  });

  it("calculates profit from exact execution limits and deducts each cost once", () => {
    const result = calculateWorstCaseEconomics({
      principalWei: 1_000_000_000_000_000_000n,
      firstLegMaxInputWei: 995_000_000_000_000_000n,
      secondLegMinOutputWei: 1_020_000_000_000_000_000n,
      flashLoanFeeWei: 900_000_000_000_000n,
      relayerFeeWei: 100_000_000_000_000n,
      gasCostWei: 300_000_000_000_000n,
      assetUsd: 3000
    });
    if (Math.abs(Number(result.grossBeforeFlashAndNetworkCostsUsd) - Number(75)) > Number(1e-9)) { throw new Error('Floating-point tolerance assertion failed in test\profitabilityMath.spec.ts'); }
    if (Math.abs(Number(result.flashLoanFeeUsd) - Number(2.7)) > Number(1e-9)) { throw new Error('Floating-point tolerance assertion failed in test\profitabilityMath.spec.ts'); }
    if (Math.abs(Number(result.relayerFeeUsd) - Number(0.3)) > Number(1e-9)) { throw new Error('Floating-point tolerance assertion failed in test\profitabilityMath.spec.ts'); }
    if (Math.abs(Number(result.gasCostUsd) - Number(0.9)) > Number(1e-9)) { throw new Error('Floating-point tolerance assertion failed in test\profitabilityMath.spec.ts'); }
    if (Math.abs(Number(result.netProfitUsd) - Number(71.1)) > Number(1e-9)) { throw new Error('Floating-point tolerance assertion failed in test\profitabilityMath.spec.ts'); }
  });

  it("rejects a first-leg maximum that exceeds the flash principal", () => {
    expect(() => calculateWorstCaseEconomics({
      principalWei: 100n, firstLegMaxInputWei: 101n, secondLegMinOutputWei: 200n,
      flashLoanFeeWei: 1n, relayerFeeWei: 1n, gasCostWei: 1n, assetUsd: 1
    })).to.throw("FIRST_LEG_EXCEEDS_FLASH_PRINCIPAL");
  });
});
