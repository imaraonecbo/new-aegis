import {
  listPendingExecutions, removePendingExecution
} from "./pendingExecutionStore.js";
import { monitorExecutionTransaction } from "./transactionMonitor.js";
import {
  recordSimulationFailure, recordSuccessfulExecution, reconcileExecution
} from "../risk/profitabilityShield.js";
import { appendExecutionEvent } from "./executionJournal.js";

export type PendingReconciliationSummary = {
  checked: number;
  pending: number;
  settled: number;
  failed: number;
};

export async function reconcilePendingExecutions(): Promise<PendingReconciliationSummary> {
  const pending = listPendingExecutions();
  const summary: PendingReconciliationSummary = { checked: pending.length, pending: 0, settled: 0, failed: 0 };

  for (const item of pending) {
    const result = await monitorExecutionTransaction({
      txHash: item.txHash,
      executionNonce: BigInt(item.nonce),
      asset: item.asset,
      assetDecimals: item.assetDecimals,
      assetUsdPrice: item.assetUsdPrice
    });

    if (result.status === "PENDING") {
      summary.pending++;
      console.log(JSON.stringify({ executionId: item.executionId, status: result.status, txHash: item.txHash, reason: result.reason }));
      continue;
    }

    if (result.status === "FAILED") {
      if (result.realizedProfitUsd !== undefined) {
        reconcileExecution(result.realizedProfitUsd, item.executionId);
      }
      recordSimulationFailure();
      appendExecutionEvent({
        id: item.executionId, state: "FAILED", timestamp: Date.now(),
        txHash: item.txHash, reason: result.reason, realizedPnlUsd: result.realizedProfitUsd
      });
      removePendingExecution(item.txHash);
      summary.failed++;
      console.log(JSON.stringify({ executionId: item.executionId, status: result.status, txHash: item.txHash, reason: result.reason }));
      continue;
    }

    const firstReconciliation = reconcileExecution(result.realizedProfitUsd, item.executionId);
    // A duplicate reconciliation does not add P&L twice. Resetting the breaker
    // is still appropriate because this transaction has now been confirmed.
    recordSuccessfulExecution();
    appendExecutionEvent({
      id: item.executionId, state: "CONFIRMED", timestamp: Date.now(),
      txHash: item.txHash, reason: `block=${result.blockNumber}`
    });
    appendExecutionEvent({
      id: item.executionId, state: "RECONCILED", timestamp: Date.now(),
      txHash: item.txHash, realizedPnlUsd: result.realizedProfitUsd,
      ...(!firstReconciliation ? { reason: "P&L already reconciled; duplicate avoided" } : {})
    });
    appendExecutionEvent({
      id: item.executionId, state: "SETTLED", timestamp: Date.now(),
      txHash: item.txHash, realizedPnlUsd: result.realizedProfitUsd
    });
    removePendingExecution(item.txHash);
    summary.settled++;
    console.log(JSON.stringify({
      executionId: item.executionId, status: "SETTLED", txHash: item.txHash,
      blockNumber: result.blockNumber, realizedProfitAsset: result.realizedProfitAsset,
      gasCostWei: result.gasCostWei, realizedProfitUsd: result.realizedProfitUsd
    }));
  }
  return summary;
}
