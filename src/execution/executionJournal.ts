import fs from "node:fs";
import path from "node:path";
import type { ExecutionEvent } from "./executionLifecycle.js";

const journalPath = path.resolve(process.env.AEGIS_EXECUTION_JOURNAL_FILE ?? "runtime/aegis-executions.jsonl");

/** Append-only local execution journal; never writes private keys or calldata. */
export function appendExecutionEvent(event: ExecutionEvent): void {
  fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  fs.appendFileSync(journalPath, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o600 });
}
