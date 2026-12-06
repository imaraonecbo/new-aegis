import { simulatePrivate } from "../simulators/ethSimulate.js";
import { submitPrivate } from "../mev/relayerRouter.js";
import { assertExecutionSigner, ExecutionIntent } from "../crypto/signer.js";
import { env } from "../config/env.js";
import {
  evaluateExecutionRisk, ExecutionRiskSnapshot, panicActive,
  recordSimulationFailure, recordSuccessfulExecution, reconcileExecution
} from "../risk/profitabilityShield.js";
import { ExecutionLifecycle } from "../execution/executionLifecycle.js";
import { appendExecutionEvent } from "../execution/executionJournal.js";
import { monitorExecutionTransaction } from "../execution/transactionMonitor.js";
import { registerPendingExecution, removePendingExecution } from "../execution/pendingExecutionStore.js";

export type FiveGateOpportunity = {
  executionId: string;
  from: string;
  to: string;
  calldata: string;
  rawTransaction: string;
  targetBlock: number;
  intent: ExecutionIntent;
  signature: string;
  expectedSigner: string;
  risk: ExecutionRiskSnapshot;
  simulationData: string;
  assetDecimals: number;
  assetUsdPrice: number;
};


export async function executeFiveGates(o: FiveGateOpportunity) {
  const lifecycle = new ExecutionLifecycle(o.executionId || o.intent.nonce.toString());
  appendExecutionEvent(lifecycle.history()[0]);
  let txHash: string | undefined;
  let executionAttempted = false;

  try {
    // GATE 0 — explicit arming and supported deployment envelope.
    if (!env.ENGINE_ENABLED || env.ENGINE_DRY_RUN || !env.AEGIS_CONFIRM_LIVE_TRADING) {
      throw new Error("GATE_0: engine disabled, dry-run, or missing explicit live-trading confirmation");
    }
    if (env.CHAIN_ID !== 42161) throw new Error("GATE_0: live WETH/USDC arbitrage is configured for Arbitrum One only");
    if (env.AA_ENABLED) throw new Error("GATE_0: AA live builder is not yet receipt/PnL reconciled; set AA_ENABLED=false");
    if (!env.PRIVATE_SUBMISSION_REQUIRED || !env.PRIVATE_SUBMISSION_ATTESTED) {
      throw new Error("GATE_0: attested private submission is mandatory");
    }
    if (panicActive()) throw new Error("RISK_PANIC: execution halted");
    lifecycle.transition("QUALIFIED");
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    // GATE 1 — risk engine recomputes net profit from the independent cost snapshot.
    const risk = evaluateExecutionRisk(o.risk);
    if (!risk.approved) throw new Error(`GATE_1: ${risk.reason}`);
    lifecycle.transition("RISK_APPROVED");
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    // GATE 2 — bind chain, target block, deadline, and EIP-712 signer.
    if (o.targetBlock <= 0 || o.targetBlock !== Number(o.intent.targetBlock) ||
        o.targetBlock !== o.risk.targetBlock || o.risk.targetBlock !== o.risk.currentBlock + env.TARGET_BLOCK_OFFSET) {
      throw new Error("GATE_2: target block binding failed");
    }
    if (o.intent.deadline <= BigInt(Math.floor(Date.now() / 1000))) throw new Error("GATE_2: execution deadline expired");
    assertExecutionSigner(o.intent, o.signature, o.expectedSigner);
    if (!o.rawTransaction || !o.simulationData) throw new Error("GATE_2: signed transaction or simulation payload missing");
    lifecycle.transition("BUILT");
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    // GATE 3 — dedicated endpoint simulation. A simulation is NOT a trade.
    executionAttempted = true;
    await simulatePrivate({ from: o.from, to: o.to, data: o.simulationData, blockNumber: o.risk.currentBlock });
    lifecycle.transition("SIMULATED");
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    // GATE 4 — submit exactly the signed raw transaction to the attested private RPC.
    txHash = await submitPrivate(o.rawTransaction, o.targetBlock, expectedHash => {
      registerPendingExecution({
        executionId: lifecycle.id,
        txHash: expectedHash,
        nonce: o.intent.nonce.toString(),
        asset: o.intent.asset,
        assetDecimals: o.assetDecimals,
        assetUsdPrice: o.assetUsdPrice
      });
    });
    lifecycle.transition("SUBMITTED", { txHash });
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    // GATE 5 — do not report success or realized P&L until a receipt and the
    // executor's ExecutionCompleted event have both been observed.
    const monitored = await monitorExecutionTransaction({
      txHash,
      executionNonce: o.intent.nonce,
      asset: o.intent.asset,
      assetDecimals: o.assetDecimals,
      assetUsdPrice: o.assetUsdPrice
    });

    if (monitored.status === "PENDING") {
      appendExecutionEvent({
        id: lifecycle.id,
        state: "SUBMITTED",
        timestamp: Date.now(),
        txHash,
        reason: monitored.reason
      });
      return { status: "PENDING_CONFIRMATION" as const, txHash, executionId: lifecycle.id, reason: monitored.reason };
    }

    if (monitored.status === "FAILED") {
      if (monitored.realizedProfitUsd !== undefined) {
        reconcileExecution(monitored.realizedProfitUsd, lifecycle.id);
      }
      removePendingExecution(txHash);
      throw new Error(`GATE_5: ${monitored.reason}`);
    }

    lifecycle.transition("CONFIRMED", { txHash, reason: `block=${monitored.blockNumber}` });
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);
    reconcileExecution(monitored.realizedProfitUsd, lifecycle.id);
    lifecycle.transition("RECONCILED", { txHash, realizedPnlUsd: monitored.realizedProfitUsd });
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);
    recordSuccessfulExecution();
    removePendingExecution(txHash);
    lifecycle.transition("SETTLED", { txHash, realizedPnlUsd: monitored.realizedProfitUsd });
    appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);

    return {
      status: "SETTLED" as const,
      txHash,
      executionId: lifecycle.id,
      blockNumber: monitored.blockNumber,
      realizedProfitAsset: monitored.realizedProfitAsset,
      gasCostWei: monitored.gasCostWei,
      realizedProfitUsd: monitored.realizedProfitUsd,
      expectedNetProfitUsd: risk.netProfitUsd
    };
  } catch (error) {
    if (executionAttempted) {
      try { recordSimulationFailure(); } catch { /* preserve the primary execution error */ }
    }
    const reason = error instanceof Error ? error.message : String(error);
    const state = lifecycle.current();
    if (state === "SUBMITTED" || state === "CONFIRMED") {
      lifecycle.transition("FAILED", { txHash, reason });
      appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);
    } else if (state !== "FAILED" && state !== "REJECTED" && state !== "SETTLED") {
      lifecycle.transition("REJECTED", { txHash, reason });
      appendExecutionEvent(lifecycle.history()[lifecycle.history().length - 1]);
    }
    throw error;
  }
}
