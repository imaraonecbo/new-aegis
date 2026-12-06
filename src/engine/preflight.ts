import {
  Contract, Interface, JsonRpcProvider, ZeroAddress, Wallet
} from "ethers";
import { env } from "../config/env.js";
import { TOKENS, UNISWAP_V3 } from "../../server/chain/constants.js";

const SWAP_ROUTER_02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const LEGACY_V3_SWAP_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const ROUTER_02_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)"
];
const LEGACY_ROUTER_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)"
];
const EXECUTOR_ABI = [
  "function paused() view returns(bool)",
  "function treasury() view returns(address)",
  "function AAVE_POOL() view returns(address)",
  "function BALANCER_VAULT() view returns(address)",
  "function targetWhitelist(address) view returns(bool)",
  "function selectorWhitelist(address,bytes4) view returns(bool)",
  "function v2PairWhitelist(address) view returns(bool)",
  "function authorizedRelayers(address) view returns(bool)",
  "function authorizedSigners(address) view returns(bool)"
];
const TOKEN_ABI = ["function balanceOf(address) view returns(uint256)"];

function safeProviderFailure(error: unknown): string {
  const candidate = error && typeof error === "object" ? error as { code?: unknown } : undefined;
  const code = typeof candidate?.code === "string" && /^[A-Z][A-Z0-9_]{0,47}$/.test(candidate.code)
    ? ` [${candidate.code}]`
    : "";
  return `Provider read failed${code}; diagnostic details withheld to protect configured endpoint credentials`;
}
const AAVE_ABI = ["function FLASHLOAN_PREMIUM_TOTAL() view returns(uint128)"];

export type PreflightCheck = { name: string; passed: boolean; detail: string };
export type AegisPreflightResult = {
  readyForLiveExecution: boolean;
  checks: PreflightCheck[];
  supportedFlashSources: string[];
};

export async function runAegisPreflight(): Promise<AegisPreflightResult> {
  const checks: PreflightCheck[] = [];
  const supportedFlashSources: string[] = [];
  const add = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });
  const provider = new JsonRpcProvider(env.ARBITRUM_RPC_URL, env.CHAIN_ID, { staticNetwork: true });

  let networkOk = false;
  try {
    const network = await provider.getNetwork();
    networkOk = network.chainId === 42161n && env.CHAIN_ID === 42161;
    add("read_rpc_chain", networkOk, `chainId=${network.chainId.toString()} configured=${env.CHAIN_ID}`);
  } catch (error) {
    add("read_rpc_chain", false, safeProviderFailure(error));
  }
  if (!networkOk) {
    return { readyForLiveExecution: false, checks, supportedFlashSources };
  }

  const executorCode = await provider.getCode(env.EXECUTOR_ADDRESS);
  const executorExists = executorCode !== "0x";
  add("executor_contract_code", executorExists, executorExists ? `bytecodeBytes=${(executorCode.length - 2) / 2}` : "No contract bytecode at EXECUTOR_ADDRESS");
  if (!executorExists) return { readyForLiveExecution: false, checks, supportedFlashSources };

  const executor = new Contract(env.EXECUTOR_ADDRESS, EXECUTOR_ABI, provider);
  const [paused, treasury, aaveAddress, balancerAddress] = await Promise.all([
    executor.paused(), executor.treasury(), executor.AAVE_POOL(), executor.BALANCER_VAULT()
  ]);
  add("executor_unpaused", !paused, paused ? "Executor is paused" : "Executor is not paused");
  add("treasury_configured", treasury !== ZeroAddress, `treasury=${treasury}`);

  const tradeSizeWeth = Number(process.env.AEGIS_TRADE_SIZE_WETH ?? "0.05");
  const requiredWeth = Number.isFinite(tradeSizeWeth) && tradeSizeWeth > 0
    ? BigInt(Math.floor(tradeSizeWeth * 1e18))
    : 0n;
  const tradeSizeOk = requiredWeth > 0n;
  add("configured_trade_size", tradeSizeOk, tradeSizeOk ? `${tradeSizeWeth} WETH` : "AEGIS_TRADE_SIZE_WETH must be positive and representable");
  const weth = new Contract(TOKENS.WETH.address, TOKEN_ABI, provider);
  if (aaveAddress !== ZeroAddress && tradeSizeOk) {
    try {
      const [premiumBps, available] = await Promise.all([
        new Contract(aaveAddress, AAVE_ABI, provider).FLASHLOAN_PREMIUM_TOTAL(),
        weth.balanceOf(aaveAddress)
      ]);
      const ok = BigInt(available) >= requiredWeth;
      add("aave_flash_source", ok, `premiumBps=${premiumBps.toString()} WETH_liquidity=${available.toString()} required=${requiredWeth.toString()}`);
      if (ok) supportedFlashSources.push("Aave V3");
    } catch (error) {
      add("aave_flash_source", false, safeProviderFailure(error));
    }
  } else {
    add("aave_flash_source", false, tradeSizeOk ? "Executor has zero AAVE_POOL" : "Cannot check source liquidity until trade size is valid");
  }

  if (balancerAddress !== ZeroAddress && tradeSizeOk) {
    try {
      const available = BigInt(await weth.balanceOf(balancerAddress));
      const feeCapSet = env.BALANCER_MAX_FLASH_FEE_BPS !== undefined;
      const ok = available >= requiredWeth && feeCapSet;
      add("balancer_flash_source", ok, `WETH_liquidity=${available.toString()} required=${requiredWeth.toString()} maxFeeCapConfigured=${feeCapSet}`);
      if (ok) supportedFlashSources.push("Balancer Vault");
    } catch (error) {
      add("balancer_flash_source", false, safeProviderFailure(error));
    }
  } else {
    add("balancer_flash_source", false, balancerAddress === ZeroAddress ? "Balancer Vault not configured in executor (optional source)" : "Cannot check source liquidity until trade size is valid");
  }

  const routerAddress = env.UNISWAP_V3_ROUTER || SWAP_ROUTER_02;
  const routerLower = routerAddress.toLowerCase();
  const knownRouter = routerLower === SWAP_ROUTER_02.toLowerCase() || routerLower === LEGACY_V3_SWAP_ROUTER.toLowerCase();
  add("uniswap_v3_router_address", knownRouter, knownRouter ? routerAddress : "Router address is not one of the supported Arbitrum V3 deployments");
  if (knownRouter) {
    const routerCode = await provider.getCode(routerAddress);
    const codeOk = routerCode !== "0x";
    add("uniswap_v3_router_code", codeOk, codeOk ? "Router bytecode exists" : "No router bytecode at configured address");
    const routerInterface = new Interface(routerLower === SWAP_ROUTER_02.toLowerCase() ? ROUTER_02_ABI : LEGACY_ROUTER_ABI);
    const exactOutputSelector = routerInterface.getFunction("exactOutputSingle")!.selector;
    const exactInputSelector = routerInterface.getFunction("exactInputSingle")!.selector;
    const [targetAllowed, outputAllowed, inputAllowed] = await Promise.all([
      executor.targetWhitelist(routerAddress),
      executor.selectorWhitelist(routerAddress, exactOutputSelector),
      executor.selectorWhitelist(routerAddress, exactInputSelector)
    ]);
    add("uniswap_v3_router_whitelist", Boolean(targetAllowed), `targetWhitelisted=${Boolean(targetAllowed)}`);
    add("uniswap_v3_exact_output_selector", Boolean(outputAllowed), `${exactOutputSelector} allowed=${Boolean(outputAllowed)}`);
    add("uniswap_v3_exact_input_selector", Boolean(inputAllowed), `${exactInputSelector} allowed=${Boolean(inputAllowed)}`);
  }

  // Check the optional, canonical Uniswap V2 pair configured for flash swaps.
  const v2Pair = process.env.UNISWAP_V2_PAIR?.trim();
  if (v2Pair && tradeSizeOk) {
    try {
      const allowed = await executor.v2PairWhitelist(v2Pair);
      const balance = BigInt(await weth.balanceOf(v2Pair));
      const ok = Boolean(allowed) && balance >= requiredWeth;
      add("uniswap_v2_flash_pair", ok, `pairWhitelisted=${Boolean(allowed)} WETH_balance=${balance.toString()} required=${requiredWeth.toString()}`);
      if (ok) supportedFlashSources.push("Uniswap V2 flash swap");
    } catch (error) {
      add("uniswap_v2_flash_pair", false, safeProviderFailure(error));
    }
  } else {
    add("uniswap_v2_flash_pair", false, v2Pair ? "Cannot check source liquidity until trade size is valid" : "UNISWAP_V2_PAIR not set (optional source)");
  }

  // Uniswap V3 1% WETH/USDC pool is considered only as a flash source.
  try {
    const factory = new Contract(UNISWAP_V3.factory, ["function getPool(address,address,uint24) view returns(address)"], provider);
    const poolAddress = String(await factory.getPool(TOKENS.WETH.address, TOKENS.USDC.address, 10_000));
    if (poolAddress !== ZeroAddress && tradeSizeOk) {
      const poolBalance = BigInt(await weth.balanceOf(poolAddress));
      const ok = poolBalance >= requiredWeth;
      add("uniswap_v3_flash_pool", ok, `pool=${poolAddress} WETH_balance=${poolBalance.toString()} required=${requiredWeth.toString()}`);
      if (ok) supportedFlashSources.push("Uniswap V3 1% flash pool");
    } else add("uniswap_v3_flash_pool", false, !tradeSizeOk ? "Cannot check source liquidity until trade size is valid" : "Canonical WETH/USDC 1% pool not deployed");
  } catch (error) {
    add("uniswap_v3_flash_pool", false, safeProviderFailure(error));
  }

  const signerKey = env.EXECUTION_SIGNER_PRIVATE_KEY || env.PRIVATE_KEY;
  let signerAllowed = false;
  if (signerKey) {
    const signer = new Wallet(signerKey);
    signerAllowed = Boolean(await executor.authorizedSigners(signer.address));
  }
  add("execution_signer_authorized", signerAllowed, `authorized=${signerAllowed}`);

  let relayerAllowed = false;
  let relayerBalance = 0n;
  const relayerKey = env.EXECUTOR_PRIVATE_KEY || env.PRIVATE_KEY;
  if (relayerKey) {
    const relayer = new Wallet(relayerKey, provider);
    [relayerAllowed, relayerBalance] = await Promise.all([
      executor.authorizedRelayers(relayer.address), provider.getBalance(relayer.address)
    ]);
    add("execution_relayer_authorized", Boolean(relayerAllowed), `authorized=${Boolean(relayerAllowed)}`);
    add("execution_relayer_gas_balance", relayerBalance > 0n, `nativeBalanceWei=${relayerBalance.toString()}`);
  } else {
    add("execution_relayer_authorized", false, "EXECUTOR_PRIVATE_KEY not configured");
    add("execution_relayer_gas_balance", false, "Cannot check relayer balance without local signer configuration");
  }

  let simulationRpcOk = false;
  if (!env.ARBITRUM_SIMULATION_RPC_URL) {
    add("simulation_rpc_attested", false, "ARBITRUM_SIMULATION_RPC_URL is not configured");
  } else {
    try {
      const sim = new JsonRpcProvider(env.ARBITRUM_SIMULATION_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
      const simNetwork = await sim.getNetwork();
      simulationRpcOk = simNetwork.chainId === 42161n &&
        env.ARBITRUM_SIMULATION_RPC_URL !== env.ARBITRUM_RPC_URL &&
        env.ARBITRUM_SIMULATION_RPC_URL !== env.ARBITRUM_PRIVATE_RPC_URL &&
        env.SIMULATION_ENDPOINT_ATTESTED;
      add("simulation_rpc_attested", simulationRpcOk, `chainId=${simNetwork.chainId.toString()} dedicatedAndAttested=${simulationRpcOk}`);
    } catch (error) {
      add("simulation_rpc_attested", false, safeProviderFailure(error));
    }
  }

  let submissionRpcOk = false;
  if (!env.ARBITRUM_PRIVATE_RPC_URL) {
    add("private_submission_rpc_attested", false, "ARBITRUM_PRIVATE_RPC_URL is not configured");
  } else {
    try {
      const privateProvider = new JsonRpcProvider(env.ARBITRUM_PRIVATE_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
      const privateNetwork = await privateProvider.getNetwork();
      submissionRpcOk = privateNetwork.chainId === 42161n &&
        env.ARBITRUM_PRIVATE_RPC_URL !== env.ARBITRUM_RPC_URL &&
        env.ARBITRUM_PRIVATE_RPC_URL !== env.ARBITRUM_SIMULATION_RPC_URL &&
        env.PRIVATE_SUBMISSION_REQUIRED && env.PRIVATE_SUBMISSION_ATTESTED;
      add("private_submission_rpc_attested", submissionRpcOk, `chainId=${privateNetwork.chainId.toString()} dedicatedAndAttested=${submissionRpcOk}`);
    } catch (error) {
      add("private_submission_rpc_attested", false, safeProviderFailure(error));
    }
  }

  const modeOk = env.ENGINE_ENABLED && !env.ENGINE_DRY_RUN && env.AEGIS_CONFIRM_LIVE_TRADING && !env.AA_ENABLED;
  add("engine_arming_flags", modeOk, `ENGINE_ENABLED=${env.ENGINE_ENABLED} ENGINE_DRY_RUN=${env.ENGINE_DRY_RUN} AEGIS_CONFIRM_LIVE_TRADING=${env.AEGIS_CONFIRM_LIVE_TRADING} AA_ENABLED=${env.AA_ENABLED}`);

  const critical = checks.filter(x => ![
    "aave_flash_source", "balancer_flash_source", "uniswap_v2_flash_pair", "uniswap_v3_flash_pool"
  ].includes(x.name));
  const readyForLiveExecution = critical.every(x => x.passed) && supportedFlashSources.length > 0;
  return { readyForLiveExecution, checks, supportedFlashSources };
}
