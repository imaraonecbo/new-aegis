import fs from "node:fs";
import path from "node:path";

type PendingExecution = {
  executionId: string;
  txHash: string;
  nonce: string;
  asset: string;
  assetDecimals: number;
  assetUsdPrice: number;
  submittedAt: number;
};

const storePath = path.resolve(process.env.AEGIS_PENDING_EXECUTIONS_FILE ?? "runtime/aegis-pending-executions.json");

function readAll(): PendingExecution[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
    if (!Array.isArray(parsed) || parsed.some(x => !x || typeof x.executionId !== "string" ||
      typeof x.txHash !== "string" || typeof x.nonce !== "string" || typeof x.asset !== "string" ||
      !Number.isInteger(x.assetDecimals) || !Number.isFinite(x.assetUsdPrice))) {
      throw new Error("PENDING_EXECUTION_STORE_INVALID_SCHEMA");
    }
    return parsed as PendingExecution[];
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    throw new Error(`PENDING_EXECUTION_STORE_UNREADABLE: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function writeAll(items: PendingExecution[]): void {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const temp = `${storePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(items, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, storePath);
}

export function registerPendingExecution(item: Omit<PendingExecution, "submittedAt">): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(item.txHash) || !item.executionId || !/^0x[0-9a-fA-F]{40}$/.test(item.asset) ||
      !Number.isInteger(item.assetDecimals) || item.assetDecimals < 0 || item.assetDecimals > 36 ||
      !Number.isFinite(item.assetUsdPrice) || item.assetUsdPrice <= 0) {
    throw new Error("PENDING_EXECUTION_INVALID_RECORD");
  }
  const items = readAll();
  if (items.some(x => x.txHash.toLowerCase() === item.txHash.toLowerCase() || x.executionId === item.executionId)) {
    throw new Error("PENDING_EXECUTION_DUPLICATE");
  }
  items.push({ ...item, submittedAt: Date.now() });
  writeAll(items);
}

export function listPendingExecutions(): PendingExecution[] { return readAll(); }

export function removePendingExecution(txHash: string): void {
  const items = readAll();
  writeAll(items.filter(x => x.txHash.toLowerCase() !== txHash.toLowerCase()));
}
