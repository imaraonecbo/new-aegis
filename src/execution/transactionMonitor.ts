import { Interface, JsonRpcProvider } from "ethers";
import { env } from "../config/env.js";

const executionEvents = new Interface([
  "event ExecutionCompleted(uint256 indexed nonce,address indexed asset,uint256 principal,uint256 fee,uint256 relayerFeeCap,uint256 profit,bytes32 routeHash)"
]);

export type TransactionMonitorResult =
  | { status: "PENDING"; txHash: string; reason: string }
  | { status: "FAILED"; txHash: string; reason: string; realizedProfitUsd?: number; gasCostWei?: string }
  | { status: "CONFIRMED"; txHash: string; blockNumber: number; realizedProfitAsset: string; gasCostWei: string; realizedProfitUsd: number };

export async function monitorExecutionTransaction(input: {
  txHash: string;
  executionNonce: bigint;
  asset: string;
  assetDecimals: number;
  assetUsdPrice: number;
}): Promise<TransactionMonitorResult> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash) || !/^0x[0-9a-fA-F]{40}$/.test(input.asset) ||
      !Number.isInteger(input.assetDecimals) || input.assetDecimals < 0 || input.assetDecimals > 36 ||
      !Number.isFinite(input.assetUsdPrice) || input.assetUsdPrice <= 0) {
    return { status: "FAILED", txHash: input.txHash, reason: "INVALID_REALIZED_PNL_CONVERSION" };
  }

  const provider = new JsonRpcProvider(env.ARBITRUM_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
  let receipt;
  try {
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(env.CHAIN_ID)) {
      return { status: "PENDING", txHash: input.txHash, reason: "RECEIPT_RPC_CHAIN_MISMATCH" };
    }
    receipt = await provider.waitForTransaction(
      input.txHash, env.EXECUTION_CONFIRMATIONS, env.EXECUTION_RECEIPT_TIMEOUT_MS
    );
  } catch (error) {
    return { status: "PENDING", txHash: input.txHash,
      reason: `RECEIPT_RPC_TEMPORARY_ERROR:${error instanceof Error ? error.message : String(error)}` };
  }
  if (!receipt) return { status: "PENDING", txHash: input.txHash, reason: "RECEIPT_TIMEOUT_PENDING" };

  // On Arbitrum Nitro, gasUsedForL1 is the parent-chain data charge expressed
  // in child-chain gas units. Add it to L2 gasUsed before multiplying by the
  // effective gas price. Do not book a settlement until these receipt fields
  // are available, including for reverted transactions.
  let rawReceipt: any;
  try {
    rawReceipt = await provider.send("eth_getTransactionReceipt", [input.txHash]);
  } catch (error) {
    return { status: "PENDING", txHash: input.txHash,
      reason: `ARBITRUM_RECEIPT_DETAILS_TEMPORARILY_UNAVAILABLE:${error instanceof Error ? error.message : String(error)}` };
  }
  const effectiveGasPrice = rawReceipt?.effectiveGasPrice
    ? BigInt(rawReceipt.effectiveGasPrice)
    : receipt.gasPrice;
  const gasUsedForL1 = rawReceipt?.gasUsedForL1 === undefined
    ? undefined
    : BigInt(rawReceipt.gasUsedForL1);
  if (effectiveGasPrice === undefined || effectiveGasPrice <= 0n || gasUsedForL1 === undefined || gasUsedForL1 < 0n) {
    return { status: "PENDING", txHash: input.txHash, reason: "ARBITRUM_ACTUAL_GAS_FIELDS_UNAVAILABLE" };
  }
  const gasCostWei = (receipt.gasUsed + gasUsedForL1) * effectiveGasPrice;
  const gasCostUsd = Number(gasCostWei) / 1e18 * input.assetUsdPrice;
  if (!Number.isFinite(gasCostUsd)) {
    return { status: "FAILED", txHash: input.txHash, reason: "REALIZED_GAS_COST_NOT_FINITE" };
  }

  if (receipt.status !== 1) {
    return { status: "FAILED", txHash: input.txHash, reason: "TRANSACTION_REVERTED",
      realizedProfitUsd: -gasCostUsd, gasCostWei: gasCostWei.toString() };
  }

  let realizedProfit: bigint | undefined;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== env.EXECUTOR_ADDRESS.toLowerCase()) continue;
    try {
      const parsed = executionEvents.parseLog({ topics: [...log.topics], data: log.data });
      if (!parsed || parsed.name !== "ExecutionCompleted") continue;
      if (BigInt(parsed.args[0]) !== input.executionNonce) continue;
      if (String(parsed.args[1]).toLowerCase() !== input.asset.toLowerCase()) continue;
      realizedProfit = BigInt(parsed.args[5]);
      break;
    } catch {
      // Ignore unrelated executor logs; an exact matching event is required below.
    }
  }
  if (realizedProfit === undefined) {
    // Successful receipt without the executor settlement event is anomalous.
    // Book only the known gas loss; never invent an asset profit.
    return { status: "FAILED", txHash: input.txHash, reason: "EXECUTION_COMPLETED_EVENT_NOT_FOUND",
      realizedProfitUsd: -gasCostUsd, gasCostWei: gasCostWei.toString() };
  }

  const realizedAsset = Number(realizedProfit) / (10 ** input.assetDecimals);
  const realizedProfitUsd = realizedAsset * input.assetUsdPrice - gasCostUsd;
  if (!Number.isFinite(realizedProfitUsd)) {
    return { status: "FAILED", txHash: input.txHash, reason: "REALIZED_PNL_NOT_FINITE",
      realizedProfitUsd: -gasCostUsd, gasCostWei: gasCostWei.toString() };
  }
  return {
    status: "CONFIRMED", txHash: input.txHash, blockNumber: receipt.blockNumber,
    realizedProfitAsset: realizedProfit.toString(), gasCostWei: gasCostWei.toString(), realizedProfitUsd
  };
}
