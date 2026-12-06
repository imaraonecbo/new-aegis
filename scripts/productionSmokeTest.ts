import "dotenv/config";
import { runAegisPreflight } from "../src/engine/preflight.js";

runAegisPreflight()
  .then(result => {
    for (const check of result.checks) {
      console.log(`${check.passed ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`);
    }
    console.log("SUPPORTED_FLASH_SOURCES:", result.supportedFlashSources.join(", ") || "none verified");
    console.log(result.readyForLiveExecution ? "LIVE_PREFLIGHT_PASS" : "LIVE_PREFLIGHT_BLOCKED");
    if (!result.readyForLiveExecution) process.exitCode = 1;
  })
  .catch(() => {
    // Unexpected SDK errors can contain configured RPC URLs. Do not print raw details.
    console.error("AEGIS_PREFLIGHT_FAILED: unexpected error; diagnostic details withheld to protect configured credentials");
    process.exitCode = 1;
  });
