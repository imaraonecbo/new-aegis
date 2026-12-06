// @ts-nocheck
import "dotenv/config";
import { network } from "hardhat";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isAddress, getAddress, Interface, Wallet } from "ethers";

const required = (name: string): string => { const value = process.env[name]?.trim(); if (!value) throw new Error(`Missing required environment variable: ${name}`); return value; };
const address = (name: string): string => { const value = required(name); if (!isAddress(value)) throw new Error(`Invalid Ethereum address in ${name}`); return getAddress(value); };
const optionalAddress = (name: string): string | undefined => { const value = process.env[name]?.trim(); if (!value) return undefined; if (!isAddress(value)) throw new Error(`Invalid Ethereum address in ${name}`); return getAddress(value); };
const optionalSelector = (name: string): string | undefined => { const value = process.env[name]?.trim(); if (!value) return undefined; if (!/^0x[0-9a-fA-F]{8}$/.test(value)) throw new Error(`Invalid 4-byte selector in ${name}`); return value.toLowerCase(); };

const SWAP_ROUTER_02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const SWAP_ROUTER_02_SEPOLIA = "0x101F443B4d1b059569D643917553c771E1b9663E";
const LEGACY_V3_SWAP_ROUTER = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const SWAP_ROUTER_02_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)"
];
const LEGACY_V3_ROUTER_ABI = [
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)",
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns(uint256)"
];

const artifactPath = resolve("artifacts/contracts/AegisFlashLoanExecutor.sol/AegisFlashLoanExecutor.json");
const chainIdValue = process.env.DEPLOY_CHAIN_ID?.trim();
if (!chainIdValue) throw new Error("DEPLOY_CHAIN_ID must be explicitly set to 42161 or 421614.");
const chainId = Number(chainIdValue);
if (![42161, 421614].includes(chainId)) throw new Error("Only Arbitrum One and Arbitrum Sepolia deployment are supported.");
if (process.env.AEGIS_CONFIRM_DEPLOYMENT !== "true") throw new Error("Set AEGIS_CONFIRM_DEPLOYMENT=true to authorize an on-chain deployment.");
if (chainId === 42161 && process.env.AEGIS_CONFIRM_MAINNET_DEPLOYMENT !== "true") {
  throw new Error("Set AEGIS_CONFIRM_MAINNET_DEPLOYMENT=true to authorize an Arbitrum One deployment.");
}
const deploymentPath = resolve(process.env.DEPLOYMENT_FILE || (chainId === 421614 ? "deployments/arbitrum-sepolia.json" : "deployments/arbitrum-mainnet.json"));
const { ethers } = await network.connect();
const provider = ethers.provider;
const [deployer] = await ethers.getSigners();
if (!deployer) throw new Error("No deployer signer is configured. Set PRIVATE_KEY.");
const networkInfo = await provider.getNetwork();
if (networkInfo.chainId !== BigInt(chainId)) throw new Error(`Refusing deployment: expected chain ${chainId}, got ${networkInfo.chainId}`);
const deployerAddress = await deployer.getAddress();
const balance = await provider.getBalance(deployerAddress);
if (balance === 0n && process.env.REQUIRE_DEPLOYER_FUNDS === "true") throw new Error("Deployer has zero native balance and REQUIRE_DEPLOYER_FUNDS=true.");

const aave = address("AAVE_V3_POOL");
const balancer = optionalAddress("BALANCER_VAULT");
const relayer = address("RELAYER_ADDRESS");
const runtimeRelayerKey = process.env.EXECUTOR_PRIVATE_KEY?.trim() || process.env.PRIVATE_KEY?.trim();
if (!runtimeRelayerKey) throw new Error("EXECUTOR_PRIVATE_KEY or PRIVATE_KEY is required for the configured relayer");
const runtimeRelayerAddress = new Wallet(runtimeRelayerKey).address;
if (runtimeRelayerAddress.toLowerCase() !== relayer.toLowerCase()) {
  throw new Error(`RELAYER_ADDRESS (${relayer}) does not match EXECUTOR_PRIVATE_KEY/PRIVATE_KEY (${runtimeRelayerAddress})`);
}
const runtimeSignerKey = process.env.EXECUTION_SIGNER_PRIVATE_KEY?.trim() || process.env.PRIVATE_KEY?.trim();
if (!runtimeSignerKey) throw new Error("EXECUTION_SIGNER_PRIVATE_KEY or PRIVATE_KEY is required for the EIP-712 signer");
const runtimeSignerAddress = new Wallet(runtimeSignerKey).address;
const name = process.env.EIP712_NAME || "AegisEngine";
const version = process.env.EIP712_VERSION || "1";
if (name !== "AegisEngine" || version !== "1") throw new Error("EIP712_NAME/EIP712_VERSION must be AegisEngine/1; the contract domain is immutable.");

const factory = await ethers.getContractFactory("AegisFlashLoanExecutor");
const contract = await factory.deploy(aave, balancer || ethers.ZeroAddress, deployerAddress);
const deploymentTx = contract.deploymentTransaction();
if (!deploymentTx) throw new Error("Deployment transaction was not created.");
await contract.waitForDeployment();
const executor = await contract.getAddress();
const receipt = await deploymentTx.wait();
if (!receipt) throw new Error("Deployment receipt was not mined.");
await (await contract.setRelayer(relayer, true)).wait();
await (await contract.setSigner(runtimeSignerAddress, true)).wait();
await (await contract.setTarget(aave, true)).wait();
if (balancer) await (await contract.setTarget(balancer, true)).wait();

// V3 route requires BOTH exact-input and exact-output selectors on the same router.
const defaultV3Router = chainId === 421614 ? SWAP_ROUTER_02_SEPOLIA : SWAP_ROUTER_02;
const v3Router = optionalAddress("UNISWAP_V3_ROUTER") || defaultV3Router;
const v3RouterLower = v3Router.toLowerCase();
let v3Interface: Interface;
if (v3RouterLower === SWAP_ROUTER_02.toLowerCase() || v3RouterLower === SWAP_ROUTER_02_SEPOLIA.toLowerCase()) v3Interface = new Interface(SWAP_ROUTER_02_ABI);
else if (v3RouterLower === LEGACY_V3_SWAP_ROUTER.toLowerCase()) v3Interface = new Interface(LEGACY_V3_ROUTER_ABI);
else throw new Error("UNISWAP_V3_ROUTER must match the canonical router deployment for the selected Arbitrum chain.");
await (await contract.setTarget(v3Router, true)).wait();
const v3Selectors = [
  v3Interface.getFunction("exactOutputSingle")!.selector.toLowerCase(),
  v3Interface.getFunction("exactInputSingle")!.selector.toLowerCase()
];
const configuredV3Selector = optionalSelector("UNISWAP_V3_SELECTOR");
if (configuredV3Selector && !v3Selectors.includes(configuredV3Selector)) {
  throw new Error("UNISWAP_V3_SELECTOR does not match either expected exact-input/exact-output method.");
}
for (const selector of v3Selectors) await (await contract.setSelector(v3Router, selector, true)).wait();

// Preserve optional V2 router configuration; it is separate from the V2 flash-pair whitelist.
const v2Router = optionalAddress("UNISWAP_V2_ROUTER");
const v2Selector = optionalSelector("UNISWAP_V2_SELECTOR");
if ((v2Router && !v2Selector) || (!v2Router && v2Selector)) throw new Error("UNISWAP_V2_ROUTER and UNISWAP_V2_SELECTOR must be supplied together.");
if (v2Router && v2Selector) {
  await (await contract.setTarget(v2Router, true)).wait();
  await (await contract.setSelector(v2Router, v2Selector, true)).wait();
}
const v2Pair = optionalAddress("UNISWAP_V2_PAIR");
if (v2Pair) await (await contract.setV2Pair(v2Pair, true)).wait();

const domainSeparator = await contract.DOMAIN_SEPARATOR();
if (!(await contract.authorizedRelayers(relayer))) throw new Error("Relayer authorization postcondition failed.");
if (!(await contract.authorizedSigners(runtimeSignerAddress))) throw new Error("Execution signer authorization postcondition failed.");
if ((await contract.AAVE_POOL()).toLowerCase() !== aave.toLowerCase()) throw new Error("Aave endpoint postcondition failed.");
if ((await contract.BALANCER_VAULT()).toLowerCase() !== (balancer || ethers.ZeroAddress).toLowerCase()) throw new Error("Balancer endpoint postcondition failed.");
if (!(await contract.targetWhitelist(v3Router))) throw new Error("Uniswap V3 router whitelist postcondition failed.");
for (const selector of v3Selectors) if (!(await contract.selectorWhitelist(v3Router, selector))) throw new Error(`Uniswap V3 selector whitelist postcondition failed: ${selector}`);
if (v2Pair && !(await contract.v2PairWhitelist(v2Pair))) throw new Error("Uniswap V2 flash pair whitelist postcondition failed.");

let bytecodeBytes: number | null = null;
try { const artifact = JSON.parse(await readFile(artifactPath, "utf8")); bytecodeBytes = artifact.deployedBytecode ? (artifact.deployedBytecode.length - 2) / 2 : null; } catch {}
const record = {
  network: chainId === 421614 ? "arbitrum-sepolia" : "arbitrum", chainId, contract: "AegisFlashLoanExecutor", address: executor,
  deployer: deployerAddress, relayer, executionSigner: runtimeSignerAddress, constructorArgs: [aave, balancer || ethers.ZeroAddress, deployerAddress],
  deploymentTransaction: deploymentTx.hash, blockNumber: receipt.blockNumber,
  eip712: { name: "AegisEngine", version: "1", domainSeparator },
  endpoints: { aave, balancer: balancer || null, uniswapV3Router: v3Router, uniswapV2Pair: v2Pair || null },
  selectors: { exactOutputSingle: v3Selectors[0], exactInputSingle: v3Selectors[1] },
  bytecodeBytes, deployedAt: new Date().toISOString()
};
await mkdir(resolve("deployments"), { recursive: true });
await writeFile(deploymentPath, JSON.stringify(record, null, 2) + "\n", "utf8");
console.log(JSON.stringify(record, null, 2));
