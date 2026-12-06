import { JsonRpcProvider } from "ethers";
import { env } from "../config/env.js";

export type SimulationRequest = { from: string; to: string; data: string; value?: string; blockNumber?: number };

export async function simulatePrivate(tx: SimulationRequest) {
  if (!env.SIMULATION_ENDPOINT_ATTESTED) throw new Error("Simulation endpoint is not attested private");
  if (!env.ARBITRUM_SIMULATION_RPC_URL) throw new Error("ARBITRUM_SIMULATION_RPC_URL_REQUIRED");
  if (env.ARBITRUM_SIMULATION_RPC_URL === env.ARBITRUM_RPC_URL ||
      env.ARBITRUM_SIMULATION_RPC_URL === env.ARBITRUM_PRIVATE_RPC_URL) {
    throw new Error("Simulation endpoint must be dedicated and distinct from read/submission RPCs");
  }
  const provider = new JsonRpcProvider(env.ARBITRUM_SIMULATION_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
  const chain = await provider.getNetwork();
  if (chain.chainId !== BigInt(env.CHAIN_ID)) throw new Error("Simulation RPC chain ID mismatch");
  if (tx.blockNumber !== undefined && (!Number.isSafeInteger(tx.blockNumber) || tx.blockNumber < 0)) {
    throw new Error("SIMULATION_BLOCK_NUMBER_INVALID");
  }
  const { blockNumber, ...rpcTransaction } = tx;
  const blockTag = blockNumber === undefined ? "latest" : `0x${blockNumber.toString(16)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      provider.send("eth_call", [rpcTransaction, blockTag]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("PRIVATE_SIMULATION_TIMEOUT")), env.SIMULATION_TIMEOUT_MS);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
