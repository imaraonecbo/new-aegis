import "dotenv/config";
import { reconcilePendingExecutions } from "../src/execution/reconcilePending.js";

reconcilePendingExecutions().then(summary => {
  console.log("PENDING_EXECUTION_RECONCILIATION_SUMMARY", JSON.stringify(summary));
}).catch(error => {
  console.error("PENDING_EXECUTION_RECONCILIATION_FAILED:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
