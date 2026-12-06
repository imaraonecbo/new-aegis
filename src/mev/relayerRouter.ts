import { JsonRpcProvider, Wallet, Transaction, keccak256 } from "ethers";
import { env } from "../config/env.js";

export async function submitPrivate(
  rawTransaction: string,
  targetBlock: number,
  onPrepared?: (expectedHash: string) => void | Promise<void>
): Promise<string> {
  if (!env.PRIVATE_SUBMISSION_ATTESTED) throw new Error("Private submission endpoint is not attested");
  if (!env.ARBITRUM_PRIVATE_RPC_URL) throw new Error("ARBITRUM_PRIVATE_RPC_URL_REQUIRED");
  if (env.ARBITRUM_PRIVATE_RPC_URL === env.ARBITRUM_RPC_URL ||
      env.ARBITRUM_PRIVATE_RPC_URL === env.ARBITRUM_SIMULATION_RPC_URL) {
    throw new Error("Private submission RPC must be dedicated");
  }
  const tx = Transaction.from(rawTransaction);
  if (tx.chainId !== BigInt(env.CHAIN_ID)) throw new Error("PRIVATE_SUBMISSION_CHAIN_ID_MISMATCH");
  if (!tx.to || tx.to.toLowerCase() !== env.EXECUTOR_ADDRESS.toLowerCase()) {
    throw new Error("PRIVATE_SUBMISSION_TARGET_MISMATCH");
  }

  const provider = new JsonRpcProvider(env.ARBITRUM_PRIVATE_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(env.CHAIN_ID)) throw new Error("PRIVATE_SUBMISSION_RPC_CHAIN_ID_MISMATCH");
  const now = await provider.getBlockNumber();
  if (targetBlock !== now + env.TARGET_BLOCK_OFFSET) throw new Error("Stale target block; aborting");

  const expectedHash = keccak256(rawTransaction).toLowerCase();
  // Persist the signed transaction identity before broadcast. If the process
  // exits immediately after the RPC accepts it, startup reconciliation still
  // knows which transaction to monitor and will not blindly create a second trade.
  if (onPrepared) await onPrepared(expectedHash);
  const returnedHash = await provider.send(env.PRIVATE_RPC_METHOD, [rawTransaction]);
  if (typeof returnedHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(returnedHash)) {
    throw new Error("Private submission failed: RPC did not return a transaction hash");
  }
  if (returnedHash.toLowerCase() !== expectedHash) throw new Error("Private submission hash does not match signed transaction");
  return returnedHash;
}

export async function signRawTransaction(tx: Parameters<Wallet["signTransaction"]>[0]) {
  const privateKey = env.EXECUTOR_PRIVATE_KEY || env.PRIVATE_KEY;
  if (!privateKey) throw new Error("EXECUTOR_PRIVATE_KEY_OR_PRIVATE_KEY_REQUIRED");
  return new Wallet(privateKey).signTransaction(tx);
}
