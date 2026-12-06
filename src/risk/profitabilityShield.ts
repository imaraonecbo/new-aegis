import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";

export type ExecutionRiskSnapshot = {
  quoteTimestampMs: number;
  quoteBlock: number;
  currentBlock: number;
  targetBlock: number;
  expectedGrossProfitUsd: number;
  principalUsd: number;
  dexFeesUsd: number;
  flashLoanFeeUsd: number;
  relayerFeeUsd?: number;
  gasCostUsd: number;
  /** Funds budgeted for gas; this is a reserve check, not an extra transaction cost. */
  gasReserveUsd: number;
  aaFeeUsd: number;
  slippageBps: number;
  priceImpactBps: number;
  priceMoveBps: number;
  expectedOutputUsd?: number;
};

export type RiskDecision = {
  approved: boolean;
  reason: string;
  netProfitUsd: number;
  totalCostsUsd: number;
};

type RiskState = { day: string; realizedPnlUsd: number; consecutiveFailures: number; settledExecutionIds: string[] };

const numberEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
};
const boolEnv = (name: string, fallback: boolean) => {
  const value = process.env[name];
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
};

const MAX_QUOTE_AGE_MS = numberEnv("MAX_QUOTE_AGE_MS", 1500);
const MAX_PRICE_MOVE_BPS = numberEnv("MAX_PRICE_MOVE_BPS", 25);
const MAX_SLIPPAGE_BPS = numberEnv("MAX_SLIPPAGE_BPS", 30);
const MAX_PRICE_IMPACT_BPS = numberEnv("MAX_PRICE_IMPACT_BPS", 50);
const GAS_RESERVE_MULTIPLIER = numberEnv("GAS_RESERVE_MULTIPLIER", 1.5);
const MAX_CONSECUTIVE_FAILURES = Math.max(1, Math.floor(numberEnv("MAX_CONSECUTIVE_FAILURES", 3)));
const DAILY_LOSS_LIMIT_USD = numberEnv("DAILY_LOSS_LIMIT_USD", 25);
const MAX_TRADE_USD = env.MAX_TRADE_USD;
const stateFile = path.resolve(process.env.AEGIS_RISK_STATE_FILE ?? "runtime/aegis-risk-state.json");

function today(): string { return new Date().toISOString().slice(0, 10); }
function validState(v: any): v is RiskState {
  return !!v && typeof v.day === "string" && Number.isFinite(v.realizedPnlUsd) &&
    Number.isInteger(v.consecutiveFailures) && v.consecutiveFailures >= 0 &&
    (v.settledExecutionIds === undefined || (Array.isArray(v.settledExecutionIds) && v.settledExecutionIds.every((x: unknown) => typeof x === "string")));
}

function loadState(): RiskState {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (!validState(parsed)) throw new Error("INVALID_RISK_STATE_SCHEMA");
    const settledExecutionIds = parsed.settledExecutionIds ?? [];
    if (parsed.day === today()) return { ...parsed, settledExecutionIds };
    // Reset daily P&L at UTC midnight, but preserve idempotency and an open breaker.
    return { day: today(), realizedPnlUsd: 0, consecutiveFailures: parsed.consecutiveFailures, settledExecutionIds };
  } catch (error: any) {
    if (error?.code === "ENOENT") return { day: today(), realizedPnlUsd: 0, consecutiveFailures: 0, settledExecutionIds: [] };
    throw new Error(`RISK_STATE_UNREADABLE: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function saveState(state: RiskState): void {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const temp = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, stateFile);
}

function reject(reason: string, netProfitUsd = 0, totalCostsUsd = 0): RiskDecision {
  return { approved: false, reason, netProfitUsd, totalCostsUsd };
}

export function evaluateExecutionRisk(snapshot: ExecutionRiskSnapshot): RiskDecision {
  const relayerFeeUsd = snapshot.relayerFeeUsd ?? 0;
  const numericValues = [snapshot.quoteTimestampMs, snapshot.expectedGrossProfitUsd, snapshot.principalUsd,
    snapshot.dexFeesUsd, snapshot.flashLoanFeeUsd, relayerFeeUsd, snapshot.gasCostUsd,
    snapshot.gasReserveUsd, snapshot.aaFeeUsd, snapshot.slippageBps,
    snapshot.priceImpactBps, snapshot.priceMoveBps];
  if (numericValues.some(v => !Number.isFinite(v) || v < 0)) return reject("RISK_INVALID_OR_NEGATIVE_INPUT");
  if (!Number.isInteger(snapshot.quoteBlock) || !Number.isInteger(snapshot.currentBlock) ||
      !Number.isInteger(snapshot.targetBlock) || snapshot.quoteBlock < 0 || snapshot.currentBlock < 0) {
    return reject("RISK_INVALID_BLOCK_INPUT");
  }
  const quoteAge = Date.now() - snapshot.quoteTimestampMs;
  if (quoteAge < 0 || quoteAge > MAX_QUOTE_AGE_MS) return reject("RISK_QUOTE_STALE");
  if (snapshot.currentBlock > snapshot.targetBlock) return reject("RISK_TARGET_BLOCK_EXPIRED");
  if (snapshot.targetBlock !== snapshot.currentBlock + env.TARGET_BLOCK_OFFSET) return reject("RISK_TARGET_BLOCK_MISMATCH");
  if (snapshot.quoteBlock > snapshot.currentBlock) return reject("RISK_QUOTE_BLOCK_INVALID");
  if (snapshot.priceMoveBps > MAX_PRICE_MOVE_BPS) return reject("RISK_PRICE_MOVED");
  if (snapshot.slippageBps > MAX_SLIPPAGE_BPS) return reject("RISK_SLIPPAGE_TOO_HIGH");
  if (snapshot.priceImpactBps > MAX_PRICE_IMPACT_BPS) return reject("RISK_PRICE_IMPACT_TOO_HIGH");
  if (snapshot.principalUsd <= 0 || snapshot.principalUsd > MAX_TRADE_USD) return reject("RISK_TRADE_SIZE");

  const requiredGasReserve = snapshot.gasCostUsd * GAS_RESERVE_MULTIPLIER;
  if (snapshot.gasReserveUsd + 1e-9 < requiredGasReserve) return reject("RISK_GAS_RESERVE_INSUFFICIENT");

  // Reserve is a liquidity/budget requirement. Only the expected gas charge is
  // deducted from profit; subtracting the reserve as well would double-count it.
  const totalCostsUsd = snapshot.dexFeesUsd + snapshot.flashLoanFeeUsd + relayerFeeUsd +
    snapshot.gasCostUsd + snapshot.aaFeeUsd;
  const netProfitUsd = snapshot.expectedGrossProfitUsd - totalCostsUsd;
  const netProfitBps = (netProfitUsd / snapshot.principalUsd) * 10_000;
  const state = loadState();
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return reject("RISK_CIRCUIT_BREAKER", netProfitUsd, totalCostsUsd);
  if (state.realizedPnlUsd <= -DAILY_LOSS_LIMIT_USD) return reject("RISK_DAILY_LOSS_LIMIT", netProfitUsd, totalCostsUsd);

  const requiredProfit = Math.max(env.MIN_PROFIT_USD, snapshot.principalUsd * env.MIN_PROFIT_BPS / 10_000);
  if (netProfitUsd < requiredProfit) return reject("RISK_NET_PROFIT_TOO_LOW", netProfitUsd, totalCostsUsd);
  if (netProfitBps < env.MIN_PROFIT_BPS) return reject("RISK_NET_PROFIT_BPS_TOO_LOW", netProfitUsd, totalCostsUsd);
  return { approved: true, reason: "RISK_APPROVED", netProfitUsd, totalCostsUsd };
}

/** Call only after a mined transaction has been confirmed and reconciled. */
export function recordSuccessfulExecution(): void {
  const state = loadState();
  state.consecutiveFailures = 0;
  saveState(state);
}

export function recordSimulationFailure(): void {
  const state = loadState();
  state.consecutiveFailures += 1;
  saveState(state);
}

/** P&L comes only from the executor event in a successful transaction receipt. */
export function reconcileExecution(realizedPnlUsd: number, executionId?: string): boolean {
  if (!Number.isFinite(realizedPnlUsd)) throw new Error("RISK_RECONCILIATION_INVALID_PNL");
  const state = loadState();
  if (executionId) {
    if (!executionId.trim()) throw new Error("RISK_RECONCILIATION_INVALID_EXECUTION_ID");
    if (state.settledExecutionIds.includes(executionId)) return false;
    state.settledExecutionIds.push(executionId);
  }
  state.realizedPnlUsd += realizedPnlUsd;
  saveState(state);
  return true;
}

export function riskStatus() {
  const state = loadState();
  return { ...state, dailyLossLimitUsd: DAILY_LOSS_LIMIT_USD,
    circuitBreakerThreshold: MAX_CONSECUTIVE_FAILURES, maxQuoteAgeMs: MAX_QUOTE_AGE_MS,
    maxPriceMoveBps: MAX_PRICE_MOVE_BPS, maxSlippageBps: MAX_SLIPPAGE_BPS,
    maxPriceImpactBps: MAX_PRICE_IMPACT_BPS, gasReserveMultiplier: GAS_RESERVE_MULTIPLIER,
    maxTradeUsd: MAX_TRADE_USD };
}

export function panicActive(): boolean {
  if (!boolEnv("RISK_PANIC_ENABLED", true)) return false;
  return fs.existsSync(path.resolve(env.AEGIS_PANIC_FILE));
}
