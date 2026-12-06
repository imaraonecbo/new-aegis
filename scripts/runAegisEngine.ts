import "dotenv/config";
import { env } from "../src/config/env.js";
import { runAegisPreflight } from "../src/engine/preflight.js";
import { buildAndExecuteWethArb } from "../src/execution/liveAaveArbitrage.js";
import { listPendingExecutions } from "../src/execution/pendingExecutionStore.js";
import { reconcilePendingExecutions } from "../src/execution/reconcilePending.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const intervalMs = Math.max(2_000, Number(process.env.AEGIS_SCAN_INTERVAL_MS || 5_000));
const tradeSizeWeth = Number(process.env.AEGIS_TRADE_SIZE_WETH || 0.05);

async function main(): Promise<void> {
  if (!Number.isFinite(tradeSizeWeth) || tradeSizeWeth <= 0) throw new Error("AEGIS_TRADE_SIZE_WETH must be a positive number");
  if (!env.ENGINE_ENABLED || env.ENGINE_DRY_RUN || !env.AEGIS_CONFIRM_LIVE_TRADING) {
    console.log("AEGIS LOCKED: engine must be enabled, dry-run must be false, and AEGIS_CONFIRM_LIVE_TRADING=true. No trade was attempted.");
    console.log("Run npm run aegis:preflight for the read-only on-chain readiness report.");
    return;
  }

  const preflight = await runAegisPreflight();
  if (!preflight.readyForLiveExecution) {
    console.error("AEGIS LOCKED: live preflight did not pass. No trade was attempted.");
    for (const check of preflight.checks.filter(x => !x.passed)) console.error(`BLOCKED ${check.name}: ${check.detail}`);
    process.exitCode = 1;
    return;
  }

  console.log(JSON.stringify({
    status: "AEGIS_ENGINE_ARMED",
    chainId: env.CHAIN_ID,
    tradeSizeWeth,
    intervalMs,
    supportedFlashSources: preflight.supportedFlashSources
  }));

  for (;;) {
    try {
      const pendingBefore = listPendingExecutions().length;
      if (pendingBefore > 0) {
        const summary = await reconcilePendingExecutions();
        const pendingAfter = listPendingExecutions().length;
        if (pendingAfter > 0) {
          console.log(JSON.stringify({ status: "WAITING_FOR_EXISTING_TRANSACTION", summary, pendingAfter }));
          await sleep(intervalMs);
          continue;
        }
      }

      const result = await buildAndExecuteWethArb(tradeSizeWeth);
      console.log(JSON.stringify({ timestamp: new Date().toISOString(), result }, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value
      ));
    } catch (error) {
      // A stale quote, missed target block, or failed preflight is not retried
      // with the same signed payload. The next cycle builds fresh quotes/signatures.
      console.error("AEGIS_CYCLE_ABORTED:", error instanceof Error ? error.message : String(error));
    }
    await sleep(intervalMs);
  }
}

main().catch(error => {
  console.error("AEGIS_ENGINE_START_FAILED:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
