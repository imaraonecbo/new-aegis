import {
  AbiCoder, Contract, Interface, JsonRpcProvider, Wallet, keccak256, ZeroAddress
} from "ethers";
import { env } from "../config/env.js";
import { executeFiveGates, FiveGateOpportunity } from "../engine/runner.js";
import { types, domain } from "../crypto/signer.js";
import { TOKENS, UNISWAP_V3 } from "../../server/chain/constants.js";
import {
  calculateWorstCaseEconomics, ceilDiv, mulBpsDown, mulBpsUp, usdToWei, weiToUsd
} from "../engine/profitability.js";
import { evaluateExecutionRisk } from "../risk/profitabilityShield.js";

const ZERO = ZeroAddress.toLowerCase();
const DEFAULT_SWAP_ROUTER_02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const LEGACY_V3_SWAP_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const FEE_TIERS = [...UNISWAP_V3.feeTiers];
const SOURCE_V3_FEE_TIER = 10_000;
const AAVE_ABI = ["function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)"];
const ERC20_ABI = ["function balanceOf(address) view returns(uint256)"];
const EXECUTOR_ABI = [
  "function executeFlashLoan((address asset,uint256 amount,uint256 minProfit,uint256 relayerFeeCap,address relayer,address feeRecipient,uint256 nonce,uint256 deadline,uint256 targetBlock,bytes32 routeHash) e,(address target,uint256 value,bytes data)[] c,(address token,address spender,uint256 amount)[] a,bytes sig)",
  "function executeBalancerFlashLoan((address asset,uint256 amount,uint256 minProfit,uint256 relayerFeeCap,address relayer,address feeRecipient,uint256 nonce,uint256 deadline,uint256 targetBlock,bytes32 routeHash) e,address[] tokens,uint256[] amounts,(address target,uint256 value,bytes data)[] c,(address token,address spender,uint256 amount)[] a,bytes sig)",
  "function executeUniswapV2FlashLoan((address asset,uint256 amount,uint256 minProfit,uint256 relayerFeeCap,address relayer,address feeRecipient,uint256 nonce,uint256 deadline,uint256 targetBlock,bytes32 routeHash) e,address pair,uint256 amount0Out,uint256 amount1Out,(address target,uint256 value,bytes data)[] c,(address token,address spender,uint256 amount)[] a,bytes sig)",
  "function executeUniswapV3FlashLoan((address asset,uint256 amount,uint256 minProfit,uint256 relayerFeeCap,address relayer,address feeRecipient,uint256 nonce,uint256 deadline,uint256 targetBlock,bytes32 routeHash) e,address pool,uint256 amount0,uint256 amount1,(address target,uint256 value,bytes data)[] c,(address token,address spender,uint256 amount)[] a,bytes sig)",
  "function AAVE_POOL() view returns(address)",
  "function BALANCER_VAULT() view returns(address)",
  "function paused() view returns(bool)",
  "function targetWhitelist(address) view returns(bool)",
  "function selectorWhitelist(address,bytes4) view returns(bool)",
  "function v2PairWhitelist(address) view returns(bool)",
  "function treasury() view returns(address)"
] as const;
// Canonical Arbitrum SwapRouter02 uses structs WITHOUT a deadline field.
// The legacy V3 SwapRouter (0xE592...) has a different ABI and is rejected below
// rather than silently encoding calldata for the wrong router.
const SWAP_ROUTER_02_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)"
];
const LEGACY_V3_SWAP_ROUTER_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)"
];
const QUOTER_ABI = [
  "function quoteExactInputSingle(address tokenIn,address tokenOut,uint24 fee,uint256 amountIn,uint160 sqrtPriceLimitX96) returns(uint256 amountOut)",
  "function quoteExactOutputSingle(address tokenIn,address tokenOut,uint24 fee,uint256 amountOut,uint160 sqrtPriceLimitX96) returns(uint256 amountIn)"
];
const UNI_FACTORY_ABI = ["function getPool(address,address,uint24) view returns(address)"];
const V2_FACTORY_ABI = ["function getPair(address,address) view returns(address)"];
const V2_PAIR_ABI = [
  "function token0() view returns(address)",
  "function token1() view returns(address)",
  "function getReserves() view returns(uint112 reserve0,uint112 reserve1,uint32 blockTimestampLast)"
];
const V3_POOL_ABI = [
  "function token0() view returns(address)",
  "function token1() view returns(address)",
  "function fee() view returns(uint24)",
  "function factory() view returns(address)"
];

type Call = { target: string; value: bigint; data: string };
type Approval = { token: string; spender: string; amount: bigint };
type RouteQuote = {
  sellFee: number;
  buyFee: number;
  desiredUsdc: bigint;
  quotedFirstInput: bigint;
  firstMaxInput: bigint;
  quotedSecondOutput: bigint;
  secondMinOutput: bigint;
  grossWorstWei: bigint;
  priceImpactBps: number;
  priceMoveBps: number;
  wethUsd: number;
  quoteTimestampMs: number;
};
type SourceKind = "AAVE" | "BALANCER" | "UNISWAP_V2" | "UNISWAP_V3";
type FlashSource = {
  kind: SourceKind;
  address: string;
  feeWei: bigint;
  token0?: string;
  feeNote: string;
};
type Payload = { intent: any; signature: string; data: string; simulationData: string };

const coder = AbiCoder.defaultAbiCoder();
async function staticCall(contract: Contract, name: string, ...args: any[]): Promise<any> {
  return contract.getFunction(name).staticCall(...args);
}

async function estimateGasAtBlock(
  provider: JsonRpcProvider, from: string, to: string, data: string, blockNumber: number
): Promise<bigint> {
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0) throw new Error("GAS_ESTIMATE_BLOCK_INVALID");
  const blockTag = `0x${blockNumber.toString(16)}`;
  const estimate = await provider.send("eth_estimateGas", [{ from, to, data, value: "0x0" }, blockTag]);
  const result = BigInt(estimate);
  if (result <= 0n) throw new Error("GAS_ESTIMATE_RETURNED_ZERO");
  return result;
}

async function quoteExactInput(
  quoter: Contract, tokenIn: string, tokenOut: string, fee: number, amountIn: bigint, blockTag: number
): Promise<bigint> {
  return BigInt(await staticCall(quoter, "quoteExactInputSingle", tokenIn, tokenOut, fee, amountIn, 0n, { blockTag }));
}

async function quoteExactOutput(
  quoter: Contract, tokenIn: string, tokenOut: string, fee: number, amountOut: bigint, blockTag: number
): Promise<bigint> {
  return BigInt(await staticCall(quoter, "quoteExactOutputSingle", tokenIn, tokenOut, fee, amountOut, 0n, { blockTag }));
}

function selector(data: string): string { return data.slice(0, 10).toLowerCase(); }

async function assertSwapRouteAllowed(executor: Contract, router: string, calls: Call[], approvals: Approval[]) {
  if (await staticCall(executor, "paused")) throw new Error("LIVE_EXECUTOR_PAUSED");
  if (!(await staticCall(executor, "targetWhitelist", router))) throw new Error(`ROUTER_NOT_WHITELISTED:${router}`);
  for (const c of calls) {
    if (c.target.toLowerCase() !== router.toLowerCase()) throw new Error("UNEXPECTED_SWAP_TARGET");
    if (!(await staticCall(executor, "selectorWhitelist", c.target, selector(c.data)))) {
      throw new Error(`ROUTER_SELECTOR_NOT_WHITELISTED:${selector(c.data)}`);
    }
  }
  for (const a of approvals) {
    if (a.spender.toLowerCase() !== router.toLowerCase() || !(await staticCall(executor, "targetWhitelist", a.spender))) {
      throw new Error(`APPROVAL_SPENDER_NOT_WHITELISTED:${a.spender}`);
    }
  }
}

async function chooseRoundTrip(
  quoter: Contract, amount: bigint, currentBlock: number, slippageBps: number
): Promise<RouteQuote> {
  const quoteTimestampMs = Date.now();
  const weth = TOKENS.WETH;
  const usdc = TOKENS.USDC;
  const forward = await Promise.all(FEE_TIERS.map(async fee => ({
    fee,
    out: await quoteExactInput(quoter, weth.address, usdc.address, fee, amount, currentBlock).catch(() => 0n)
  })));
  const targets = [...new Set(forward.filter(x => x.out > 0n).map(x => x.out.toString()))].map(BigInt);
  if (!targets.length) throw new Error("NO_UNISWAP_V3_FORWARD_QUOTES");

  let best: RouteQuote | undefined;
  for (const desiredUsdc of targets) {
    const sellQuotes = await Promise.all(FEE_TIERS.map(async fee => ({
      fee,
      input: await quoteExactOutput(quoter, weth.address, usdc.address, fee, desiredUsdc, currentBlock).catch(() => 0n)
    })));
    const buyQuotes = await Promise.all(FEE_TIERS.map(async fee => ({
      fee,
      output: await quoteExactInput(quoter, usdc.address, weth.address, fee, desiredUsdc, currentBlock).catch(() => 0n)
    })));

    for (const sell of sellQuotes) for (const buy of buyQuotes) {
      if (sell.input <= 0n || buy.output <= 0n) continue;
      const firstMaxInput = mulBpsUp(sell.input, slippageBps);
      const secondMinOutput = mulBpsDown(buy.output, slippageBps);
      if (firstMaxInput > amount) continue;
      const grossWorstWei = secondMinOutput - firstMaxInput;
      if (grossWorstWei <= 0n) continue;
      const wethUsd = (Number(desiredUsdc) / 1e6) / (Number(sell.input) / 1e18);
      if (!Number.isFinite(wethUsd) || wethUsd <= 0) continue;
      const candidate: RouteQuote = {
        sellFee: sell.fee,
        buyFee: buy.fee,
        desiredUsdc,
        quotedFirstInput: sell.input,
        firstMaxInput,
        quotedSecondOutput: buy.output,
        secondMinOutput,
        grossWorstWei,
        priceImpactBps: 0,
        priceMoveBps: 0,
        wethUsd,
        quoteTimestampMs
      };
      if (!best || candidate.grossWorstWei > best.grossWorstWei) best = candidate;
    }
  }
  if (!best) throw new Error("NO_POSITIVE_WORST_CASE_ROUND_TRIP");

  // Probe the selected two pools at 25%, 50%, 80% and 100% of the loan size.
  const multipliers = [2500n, 5000n, 8000n, 10000n];
  const rates = await Promise.all(multipliers.map(async multiplier => {
    const probeIn = amount * multiplier / 10000n;
    const forwardOut = await quoteExactInput(quoter, weth.address, usdc.address, best!.sellFee, probeIn, currentBlock);
    const reverseOut = await quoteExactInput(quoter, usdc.address, weth.address, best!.buyFee, forwardOut, currentBlock);
    if (forwardOut <= 0n || reverseOut <= 0n) throw new Error("DEPTH_PROBE_QUOTE_MISSING");
    return Number(reverseOut) / Number(probeIn);
  }));
  const smallRate = rates[0];
  const fullRate = rates[rates.length - 1];
  best.priceImpactBps = smallRate > 0 ? Math.max(0, Math.ceil((smallRate - fullRate) / smallRate * 10000)) : 10_001;

  // A same-size previous-block quote is used to reject abrupt block-to-block moves.
  if (currentBlock < 1) throw new Error("PRICE_HISTORY_BLOCK_UNAVAILABLE");
  const previousInput = await quoteExactOutput(
    quoter, weth.address, usdc.address, best.sellFee, best.desiredUsdc, currentBlock - 1
  );
  if (previousInput <= 0n) throw new Error("PREVIOUS_BLOCK_QUOTE_UNAVAILABLE");
  const delta = best.quotedFirstInput >= previousInput
    ? best.quotedFirstInput - previousInput
    : previousInput - best.quotedFirstInput;
  best.priceMoveBps = Number((delta * 10000n + previousInput - 1n) / previousInput);
  return best;
}

async function discoverFlashSources(
  provider: JsonRpcProvider, executor: Contract, amount: bigint
): Promise<FlashSource[]> {
  const weth = TOKENS.WETH;
  const usdc = TOKENS.USDC;
  const token = new Contract(weth.address, ERC20_ABI, provider);
  const sources: FlashSource[] = [];
  try {
    const aaveAddress = String(await staticCall(executor, "AAVE_POOL"));
    if (aaveAddress.toLowerCase() !== ZERO) {
      const pool = new Contract(aaveAddress, AAVE_ABI, provider);
      const [premiumBps, available] = await Promise.all([
        staticCall(pool, "FLASHLOAN_PREMIUM_TOTAL").then(Number),
        staticCall(token, "balanceOf", aaveAddress).then(BigInt)
      ]);
      if (Number.isInteger(premiumBps) && premiumBps >= 0 && available >= amount) {
        sources.push({ kind: "AAVE", address: aaveAddress,
          feeWei: ceilDiv(amount * BigInt(premiumBps), 10000n), feeNote: `Aave premium ${premiumBps} bps` });
      }
    }
  } catch { /* Continue discovering the other configured flash sources. */ }

  try {
    const balancerAddress = String(await staticCall(executor, "BALANCER_VAULT"));
    if (balancerAddress.toLowerCase() !== ZERO && env.BALANCER_MAX_FLASH_FEE_BPS !== undefined) {
      const available = BigInt(await staticCall(token, "balanceOf", balancerAddress));
      if (available >= amount) {
        sources.push({ kind: "BALANCER", address: balancerAddress,
          feeWei: ceilDiv(amount * BigInt(env.BALANCER_MAX_FLASH_FEE_BPS), 10000n),
          feeNote: `Balancer configured maximum ${env.BALANCER_MAX_FLASH_FEE_BPS} bps` });
      }
    }
  } catch { /* Continue discovering the other configured flash sources. */ }

  if (env.UNISWAP_V2_FACTORY) {
    try {
    const factory = new Contract(env.UNISWAP_V2_FACTORY, V2_FACTORY_ABI, provider);
    const pairAddress = String(await staticCall(factory, "getPair", weth.address, usdc.address));
    if (pairAddress.toLowerCase() !== ZERO && await staticCall(executor, "v2PairWhitelist", pairAddress)) {
      const pair = new Contract(pairAddress, V2_PAIR_ABI, provider);
      const [token0, token1, reserves, available] = await Promise.all([
        staticCall(pair, "token0"), staticCall(pair, "token1"), staticCall(pair, "getReserves"), staticCall(token, "balanceOf", pairAddress)
      ]);
      const pairTokens = [String(token0).toLowerCase(), String(token1).toLowerCase()].sort();
      const expectedTokens = [weth.address.toLowerCase(), usdc.address.toLowerCase()].sort();
      if (pairTokens[0] === expectedTokens[0] && pairTokens[1] === expectedTokens[1]) {
        const reserveWeth = String(token0).toLowerCase() === weth.address.toLowerCase() ? BigInt(reserves[0]) : BigInt(reserves[1]);
        if (BigInt(available) >= amount && reserveWeth > amount) {
          // Match the exact conservative fee formula enforced by the executor contract.
          const feeWei = (amount * 3n + 996n) / 997n + 1n;
          sources.push({ kind: "UNISWAP_V2", address: pairAddress, feeWei, token0: String(token0), feeNote: "Uniswap V2 3/997 fee plus contract rounding" });
        }
      }
    }
    } catch { /* Invalid or unavailable V2 factory/pair is excluded. */ }
  }

  // The 1% V3 pool is used only as a possible flash source, never as a swap leg.
  try {
  const uniFactory = new Contract(UNISWAP_V3.factory, UNI_FACTORY_ABI, provider);
  const sourceV3Pool = String(await staticCall(uniFactory, "getPool", weth.address, usdc.address, SOURCE_V3_FEE_TIER));
  if (sourceV3Pool.toLowerCase() !== ZERO) {
    const pool = new Contract(sourceV3Pool, V3_POOL_ABI, provider);
    const [token0, token1, fee, factoryAddress, available] = await Promise.all([
      staticCall(pool, "token0"), staticCall(pool, "token1"), staticCall(pool, "fee"), staticCall(pool, "factory"), staticCall(token, "balanceOf", sourceV3Pool)
    ]);
    const poolTokens = [String(token0).toLowerCase(), String(token1).toLowerCase()].sort();
    const expectedTokens = [weth.address.toLowerCase(), usdc.address.toLowerCase()].sort();
    if (poolTokens[0] === expectedTokens[0] && poolTokens[1] === expectedTokens[1] &&
        String(factoryAddress).toLowerCase() === UNISWAP_V3.factory.toLowerCase() && BigInt(available) >= amount) {
      const feeValue = Number(fee);
      sources.push({ kind: "UNISWAP_V3", address: sourceV3Pool,
        feeWei: ceilDiv(amount * BigInt(feeValue), 1_000_000n), token0: String(token0),
        feeNote: `Canonical Uniswap V3 pool fee ${feeValue} ppm` });
    }
  }
  } catch { /* Invalid or unavailable V3 flash pool is excluded. */ }

  return sources.sort((a, b) => a.feeWei < b.feeWei ? -1 : a.feeWei > b.feeWei ? 1 : a.kind.localeCompare(b.kind));
}

function encodeSourceCall(
  executorInterface: Interface,
  source: FlashSource,
  intent: any,
  calls: Call[],
  approvals: Approval[],
  signature: string,
  amount: bigint
): string {
  const execution = [intent.asset, intent.amount, intent.minProfit, intent.relayerFeeCap,
    intent.relayer, intent.feeRecipient, intent.nonce, intent.deadline, intent.targetBlock, intent.routeHash];
  if (source.kind === "AAVE") return executorInterface.encodeFunctionData("executeFlashLoan", [execution, calls, approvals, signature]);
  if (source.kind === "BALANCER") return executorInterface.encodeFunctionData("executeBalancerFlashLoan", [execution, [TOKENS.WETH.address], [amount], calls, approvals, signature]);
  if (source.kind === "UNISWAP_V2") {
    const amount0Out = source.token0?.toLowerCase() === TOKENS.WETH.address.toLowerCase() ? amount : 0n;
    const amount1Out = amount0Out === 0n ? amount : 0n;
    return executorInterface.encodeFunctionData("executeUniswapV2FlashLoan", [execution, source.address, amount0Out, amount1Out, calls, approvals, signature]);
  }
  const amount0 = source.token0?.toLowerCase() === TOKENS.WETH.address.toLowerCase() ? amount : 0n;
  const amount1 = amount0 === 0n ? amount : 0n;
  return executorInterface.encodeFunctionData("executeUniswapV3FlashLoan", [execution, source.address, amount0, amount1, calls, approvals, signature]);
}

async function makePayload(
  source: FlashSource,
  signer: Wallet,
  executorInterface: Interface,
  calls: Call[],
  approvals: Approval[],
  routeHash: string,
  amount: bigint,
  relayer: string,
  relayerFeeCap: bigint,
  nonce: bigint,
  deadline: bigint,
  minProfit: bigint,
  currentBlock: number,
  targetBlock: number
): Promise<Payload> {
  const base = {
    asset: TOKENS.WETH.address,
    amount,
    minProfit,
    relayerFeeCap,
    relayer,
    feeRecipient: relayer,
    nonce,
    deadline,
    routeHash
  };
  const intent = { ...base, targetBlock: BigInt(targetBlock) };
  const signature = await signer.signTypedData(domain, types, intent);
  const simIntent = { ...base, targetBlock: BigInt(currentBlock) };
  const simSignature = await signer.signTypedData(domain, types, simIntent);
  const data = encodeSourceCall(executorInterface, source, intent, calls, approvals, signature, amount);
  const simulationData = encodeSourceCall(executorInterface, source, simIntent, calls, approvals, simSignature, amount);
  return { intent, signature, data, simulationData };
}

export async function buildAndExecuteWethArb(testSizeWeth: number) {
  if (!env.ENGINE_ENABLED || env.ENGINE_DRY_RUN || !env.AEGIS_CONFIRM_LIVE_TRADING) {
    throw new Error("LIVE_ENGINE_NOT_ARMED_OR_CONFIRMATION_MISSING");
  }
  if (env.CHAIN_ID !== 42161) throw new Error("LIVE_WETH_USDC_BUILDER_SUPPORTS_ARBITRUM_ONE_ONLY");
  if (env.AA_ENABLED) throw new Error("AA_LIVE_BUILDER_NOT_YET_SUPPORTED_BY_RECEIPT_RECONCILIATION");
  const relayerPrivateKey = env.EXECUTOR_PRIVATE_KEY || env.PRIVATE_KEY;
  const signerPrivateKey = env.EXECUTION_SIGNER_PRIVATE_KEY || env.PRIVATE_KEY;
  if (!relayerPrivateKey) throw new Error("EXECUTOR_PRIVATE_KEY_OR_PRIVATE_KEY_REQUIRED");
  if (!signerPrivateKey) throw new Error("EXECUTION_SIGNER_PRIVATE_KEY_OR_PRIVATE_KEY_REQUIRED");
  if (!Number.isFinite(testSizeWeth) || testSizeWeth <= 0) throw new Error("INVALID_FLASH_AMOUNT");

  const provider = new JsonRpcProvider(env.ARBITRUM_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
  if ((await provider.getNetwork()).chainId !== BigInt(env.CHAIN_ID)) throw new Error("READ_RPC_CHAIN_ID_MISMATCH");
  const currentBlock = await provider.getBlockNumber();
  const targetBlock = currentBlock + env.TARGET_BLOCK_OFFSET;
  const amount = BigInt(Math.floor(testSizeWeth * 1e18));
  if (amount <= 0n) throw new Error("INVALID_FLASH_AMOUNT");

  const routerAddress = env.UNISWAP_V3_ROUTER || DEFAULT_SWAP_ROUTER_02;
  const routerLower = routerAddress.toLowerCase();
  const isRouter02 = routerLower === DEFAULT_SWAP_ROUTER_02.toLowerCase();
  const isLegacyRouter = routerLower === LEGACY_V3_SWAP_ROUTER.toLowerCase();
  if (!isRouter02 && !isLegacyRouter) throw new Error("UNSUPPORTED_UNISWAP_V3_ROUTER_ABI");
  const swapInterface = new Interface(isRouter02 ? SWAP_ROUTER_02_ABI : LEGACY_V3_SWAP_ROUTER_ABI);
  const quoter = new Contract(UNISWAP_V3.quoter, QUOTER_ABI, provider);
  const executor = new Contract(env.EXECUTOR_ADDRESS, EXECUTOR_ABI, provider);
  const executorInterface = new Interface(EXECUTOR_ABI);
  const signer = new Wallet(signerPrivateKey);
  const relayer = new Wallet(relayerPrivateKey, provider);
  const quote = await chooseRoundTrip(quoter, amount, currentBlock, env.MAX_SLIPPAGE_BPS);
  const quoteTimestampMs = quote.quoteTimestampMs;

  const deadline = BigInt(Math.floor(Date.now() / 1000) + 20);
  const feeCapBps = Math.floor(env.RELAYER_FEE_CAP_BPS);
  const relayerFeeCap = ceilDiv(amount * BigInt(feeCapBps), 10_000n);
  const nonce = BigInt(Date.now()) * 1000n + BigInt(currentBlock);
  const requiredProfitUsd = Math.max(env.MIN_PROFIT_USD, (Number(amount) / 1e18 * quote.wethUsd) * env.MIN_PROFIT_BPS / 10_000);

  const firstData = swapInterface.encodeFunctionData("exactOutputSingle", [{
    tokenIn: TOKENS.WETH.address,
    tokenOut: TOKENS.USDC.address,
    fee: quote.sellFee,
    recipient: env.EXECUTOR_ADDRESS,
    ...(isLegacyRouter ? { deadline: Number(deadline) } : {}),
    amountOut: quote.desiredUsdc,
    amountInMaximum: quote.firstMaxInput,
    sqrtPriceLimitX96: 0
  }]);
  const secondData = swapInterface.encodeFunctionData("exactInputSingle", [{
    tokenIn: TOKENS.USDC.address,
    tokenOut: TOKENS.WETH.address,
    fee: quote.buyFee,
    recipient: env.EXECUTOR_ADDRESS,
    ...(isLegacyRouter ? { deadline: Number(deadline) } : {}),
    amountIn: quote.desiredUsdc,
    amountOutMinimum: quote.secondMinOutput,
    sqrtPriceLimitX96: 0
  }]);
  const calls: Call[] = [
    { target: routerAddress, value: 0n, data: firstData },
    { target: routerAddress, value: 0n, data: secondData }
  ];
  const approvals: Approval[] = [
    { token: TOKENS.WETH.address, spender: routerAddress, amount: quote.firstMaxInput },
    { token: TOKENS.USDC.address, spender: routerAddress, amount: quote.desiredUsdc }
  ];
  await assertSwapRouteAllowed(executor, routerAddress, calls, approvals);

  const routeHash = keccak256(coder.encode(
    ["tuple(address target,uint256 value,bytes data)[]", "tuple(address token,address spender,uint256 amount)[]"],
    [calls, approvals]
  ));

  const sources = await discoverFlashSources(provider, executor, amount);
  if (!sources.length) throw new Error("NO_CONFIGURED_FLASH_SOURCE_HAS_SUFFICIENT_WETH_LIQUIDITY");
  const feeData = await provider.getFeeData();
  const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice;
  if (!maxFeePerGas || maxFeePerGas <= 0n) throw new Error("GAS_PRICE_UNAVAILABLE");

  const evaluated: Array<{
    source: FlashSource; payload: Payload; risk: any; gasLimit: bigint; gasCostWei: bigint; netProfitUsd: number
  }> = [];
  const sourceFailures: string[] = [];

  for (const source of sources) {
    try {
      let estimatedGasCostUsd = 0;
      let finalPayload: Payload | undefined;
      let finalGasLimit = 0n;
      let finalGasCostWei = 0n;

      // Iterate until the on-chain minimum-profit floor includes a conservative
      // gas reserve. Each estimate executes the exact calldata at the current block.
      for (let attempt = 0; attempt < 3; attempt++) {
        const minProfit = usdToWei(requiredProfitUsd + estimatedGasCostUsd * env.GAS_RESERVE_MULTIPLIER, quote.wethUsd);
        const payload = await makePayload(source, signer, executorInterface, calls, approvals, routeHash,
          amount, relayer.address, relayerFeeCap, nonce, deadline, minProfit, currentBlock, targetBlock);
        const estimated = await estimateGasAtBlock(provider, relayer.address, env.EXECUTOR_ADDRESS, payload.simulationData, currentBlock);
        const gasLimit = ceilDiv(estimated * 120n, 100n);
        const gasCostWei = gasLimit * maxFeePerGas;
        const nextGasCostUsd = weiToUsd(gasCostWei, quote.wethUsd);
        finalPayload = payload;
        finalGasLimit = gasLimit;
        finalGasCostWei = gasCostWei;
        if (nextGasCostUsd <= estimatedGasCostUsd + 0.000001 && attempt > 0) {
          estimatedGasCostUsd = nextGasCostUsd;
          break;
        }
        estimatedGasCostUsd = nextGasCostUsd;
      }
      if (!finalPayload || finalGasLimit <= 0n) throw new Error("GAS_ESTIMATION_FAILED");

      // Rebuild after the last gas estimate; verify that its minProfit still
      // contains the measured reserve. If a final quote cannot be estimated, fail closed.
      const finalMinProfit = usdToWei(requiredProfitUsd + estimatedGasCostUsd * env.GAS_RESERVE_MULTIPLIER, quote.wethUsd);
      finalPayload = await makePayload(source, signer, executorInterface, calls, approvals, routeHash,
        amount, relayer.address, relayerFeeCap, nonce, deadline, finalMinProfit, currentBlock, targetBlock);
      const verifyGas = await estimateGasAtBlock(provider, relayer.address, env.EXECUTOR_ADDRESS, finalPayload.simulationData, currentBlock);
      const verifyGasLimit = ceilDiv(verifyGas * 120n, 100n);
      const verifyGasCostWei = verifyGasLimit * maxFeePerGas;
      const verifyGasCostUsd = weiToUsd(verifyGasCostWei, quote.wethUsd);
      if (verifyGasCostUsd * env.GAS_RESERVE_MULTIPLIER > estimatedGasCostUsd * env.GAS_RESERVE_MULTIPLIER + 0.000001) {
        throw new Error("GAS_ESTIMATE_INCREASED_AFTER_MIN_PROFIT_SIGNING");
      }

      const economics = calculateWorstCaseEconomics({
        principalWei: amount,
        firstLegMaxInputWei: quote.firstMaxInput,
        secondLegMinOutputWei: quote.secondMinOutput,
        flashLoanFeeWei: source.feeWei,
        relayerFeeWei: relayerFeeCap,
        gasCostWei: verifyGasCostWei,
        assetUsd: quote.wethUsd
      });
      const risk = {
        quoteTimestampMs,
        quoteBlock: currentBlock,
        currentBlock,
        targetBlock,
        expectedGrossProfitUsd: economics.grossBeforeFlashAndNetworkCostsUsd,
        principalUsd: Number(amount) / 1e18 * quote.wethUsd,
        // Both Uniswap V3 pool fees are already reflected in the exact-output
        // and exact-input quoter amounts; do not subtract them twice.
        dexFeesUsd: 0,
        flashLoanFeeUsd: economics.flashLoanFeeUsd,
        relayerFeeUsd: economics.relayerFeeUsd,
        gasCostUsd: economics.gasCostUsd,
        gasReserveUsd: economics.gasCostUsd * env.GAS_RESERVE_MULTIPLIER,
        aaFeeUsd: 0,
        slippageBps: env.MAX_SLIPPAGE_BPS,
        priceImpactBps: quote.priceImpactBps,
        priceMoveBps: quote.priceMoveBps,
        expectedOutputUsd: weiToUsd(quote.secondMinOutput, quote.wethUsd)
      };
      const decision = evaluateExecutionRisk(risk);
      if (!decision.approved) throw new Error(decision.reason);

      const relayerBalance = await provider.getBalance(relayer.address);
      const nativeReserve = ceilDiv(verifyGasCostWei * BigInt(Math.ceil(env.GAS_RESERVE_MULTIPLIER * 10_000)), 10_000n);
      if (relayerBalance < nativeReserve) throw new Error("RELAYER_NATIVE_GAS_RESERVE_INSUFFICIENT");

      evaluated.push({ source, payload: finalPayload, risk, gasLimit: verifyGasLimit,
        gasCostWei: verifyGasCostWei, netProfitUsd: decision.netProfitUsd });
      // Continue evaluating every configured source. Different callback paths
      // have different gas usage; the final choice is highest independently
      // computed net profit after each source passes its own preflight.
    } catch (error) {
      sourceFailures.push(`${source.kind}:${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!evaluated.length) throw new Error(`NO_FLASH_SOURCE_PASSED_PREFLIGHT: ${sourceFailures.join(" | ")}`);
  const selected = evaluated.sort((a, b) => b.netProfitUsd - a.netProfitUsd)[0];
  const txNonce = await provider.getTransactionCount(relayer.address, "pending");
  const transaction: any = {
    to: env.EXECUTOR_ADDRESS,
    data: selected.payload.data,
    value: 0n,
    chainId: env.CHAIN_ID,
    nonce: txNonce,
    gasLimit: selected.gasLimit
  };
  if (feeData.maxFeePerGas && feeData.maxPriorityFeePerGas !== null) {
    transaction.type = 2;
    transaction.maxFeePerGas = feeData.maxFeePerGas;
    transaction.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas ?? 0n;
  } else {
    transaction.gasPrice = feeData.gasPrice ?? maxFeePerGas;
  }
  const rawTransaction = await relayer.signTransaction(transaction);

  const opportunity: FiveGateOpportunity = {
    executionId: `arb-${nonce.toString()}`,
    from: relayer.address,
    to: env.EXECUTOR_ADDRESS,
    calldata: selected.payload.data,
    rawTransaction,
    targetBlock,
    intent: selected.payload.intent,
    signature: selected.payload.signature,
    expectedSigner: signer.address,
    risk: selected.risk,
    simulationData: selected.payload.simulationData,
    assetDecimals: TOKENS.WETH.decimals,
    assetUsdPrice: quote.wethUsd
  };

  const result = await executeFiveGates(opportunity);
  return {
    result,
    source: { kind: selected.source.kind, address: selected.source.address, feeWei: selected.source.feeWei.toString(), note: selected.source.feeNote },
    route: {
      venue: "Uniswap V3",
      sellFee: quote.sellFee,
      buyFee: quote.buyFee,
      desiredUsdc: quote.desiredUsdc.toString(),
      maxWethInput: quote.firstMaxInput.toString(),
      minWethOutput: quote.secondMinOutput.toString(),
      worstCaseGrossWeth: quote.grossWorstWei.toString(),
      priceImpactBps: quote.priceImpactBps,
      priceMoveBps: quote.priceMoveBps
    },
    expectedNetProfitUsd: selected.netProfitUsd,
    treasury: await staticCall(executor, "treasury")
  };
}
