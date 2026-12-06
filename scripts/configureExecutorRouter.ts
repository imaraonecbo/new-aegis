import "dotenv/config";
import { Contract, Interface, JsonRpcProvider, Wallet, isAddress } from "ethers";

const required = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};

const chainId = Number(process.env.CHAIN_ID || 42161);
if (chainId !== 42161) throw new Error("Router configuration script is restricted to Arbitrum One (42161)");
if (process.env.AEGIS_CONFIRM_ROUTER_CONFIGURATION !== "true") {
  throw new Error("Set AEGIS_CONFIRM_ROUTER_CONFIGURATION=true to authorize on-chain executor configuration.");
}
const rpc = required("ARBITRUM_RPC_URL");
const executorAddress = required("EXECUTOR_ADDRESS");
const routerAddress = process.env.UNISWAP_V3_ROUTER?.trim() || "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const ownerKey = required("PRIVATE_KEY");
if (!isAddress(executorAddress) || !isAddress(routerAddress)) throw new Error("Invalid executor/router address");

const provider = new JsonRpcProvider(rpc);
const providerNetwork = await provider.getNetwork();
if (providerNetwork.chainId !== BigInt(chainId)) {
  throw new Error(`Refusing router configuration: expected chain ${chainId}, got ${providerNetwork.chainId}`);
}
const owner = new Wallet(ownerKey, provider);
const executor = new Contract(executorAddress, [
  "function owner() view returns(address)",
  "function setRelayer(address,bool)",
  "function setSigner(address,bool)",
  "function authorizedRelayers(address) view returns(bool)",
  "function authorizedSigners(address) view returns(bool)",
  "function setTarget(address,bool)",
  "function setSelector(address,bytes4,bool)",
  "function setV2Pair(address,bool)",
  "function targetWhitelist(address) view returns(bool)",
  "function selectorWhitelist(address,bytes4) view returns(bool)"
], owner);

const actualOwner = String(await executor.owner());
if (actualOwner.toLowerCase() !== owner.address.toLowerCase()) {
  throw new Error(`OWNER_KEY_MISMATCH: connected signer ${owner.address} is not executor owner ${actualOwner}`);
}

const relayerKey = process.env.EXECUTOR_PRIVATE_KEY?.trim() || ownerKey;
const executionSignerKey = process.env.EXECUTION_SIGNER_PRIVATE_KEY?.trim() || ownerKey;
const relayerAddress = new Wallet(relayerKey).address;
const executionSignerAddress = new Wallet(executionSignerKey).address;
if (!(await executor.authorizedRelayers(relayerAddress))) {
  await (await executor.setRelayer(relayerAddress, true)).wait();
}
if (!(await executor.authorizedSigners(executionSignerAddress))) {
  await (await executor.setSigner(executionSignerAddress, true)).wait();
}

const SWAP_ROUTER_02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const LEGACY_V3_SWAP_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const swapRouter02Abi = [
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256 amountOut)",
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256 amountIn)"
];
const legacyRouterAbi = [
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256 amountOut)",
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256 amountIn)"
];
const routerLower = routerAddress.toLowerCase();
if (routerLower !== SWAP_ROUTER_02.toLowerCase() && routerLower !== LEGACY_V3_SWAP_ROUTER.toLowerCase()) {
  throw new Error("UNISWAP_V3_ROUTER must be the canonical Arbitrum SwapRouter02 or legacy V3 SwapRouter");
}
const routerInterface = new Interface(routerLower === SWAP_ROUTER_02.toLowerCase() ? swapRouter02Abi : legacyRouterAbi);
const routerCode = await provider.getCode(routerAddress);
if (routerCode === "0x") throw new Error("UNISWAP_V3_ROUTER_HAS_NO_CONTRACT_CODE_ON_ARBITRUM_ONE");

if (!(await executor.targetWhitelist(routerAddress))) await (await executor.setTarget(routerAddress, true)).wait();
for (const name of ["exactInputSingle", "exactOutputSingle"]) {
  const selector = routerInterface.getFunction(name)!.selector;
  if (!(await executor.selectorWhitelist(routerAddress, selector))) {
    await (await executor.setSelector(routerAddress, selector, true)).wait();
  }
}

const v2Pair = process.env.UNISWAP_V2_PAIR?.trim();
if (v2Pair) {
  if (!isAddress(v2Pair)) throw new Error("Invalid UNISWAP_V2_PAIR");
  await (await executor.setV2Pair(v2Pair, true)).wait();
}

console.log(JSON.stringify({
  chainId,
  executor: executorAddress,
  router: routerAddress,
  relayer: relayerAddress,
  relayerAuthorized: await executor.authorizedRelayers(relayerAddress),
  executionSigner: executionSignerAddress,
  executionSignerAuthorized: await executor.authorizedSigners(executionSignerAddress),
  routerWhitelisted: await executor.targetWhitelist(routerAddress),
  exactInputSingle: await executor.selectorWhitelist(routerAddress, routerInterface.getFunction("exactInputSingle")!.selector),
  exactOutputSingle: await executor.selectorWhitelist(routerAddress, routerInterface.getFunction("exactOutputSingle")!.selector),
  v2Pair: v2Pair || null
}, null, 2));
