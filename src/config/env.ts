import { z } from "zod";

const b = z.enum(["true", "false"]).transform(v => v === "true");
const hexKey = z.string().regex(/^0x[a-fA-F0-9]{64}$/);
const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  ENGINE_ENABLED: b.default(false),
  ENGINE_DRY_RUN: b.default(true),
  AEGIS_CONFIRM_LIVE_TRADING: b.default(false),
  CHAIN_ID: z.coerce.number().int().refine(v => v === 42161 || v === 421614, "Supported chains: Arbitrum One (42161) or Arbitrum Sepolia (421614)").default(421614),
  ARBITRUM_RPC_URL: z.string().url(),
  ARBITRUM_SEPOLIA_RPC_URL: z.preprocess(v => v === "" ? undefined : v, z.string().url().optional()),
  ARBITRUM_SIMULATION_RPC_URL: z.preprocess(v => v === "" ? undefined : v, z.string().url().optional()),
  ARBITRUM_PRIVATE_RPC_URL: z.preprocess(v => v === "" ? undefined : v, z.string().url().optional()),
  EXECUTOR_ADDRESS: address,
  EXECUTOR_PRIVATE_KEY: hexKey.optional(),
  EXECUTION_SIGNER_PRIVATE_KEY: hexKey.optional(),
  PRIVATE_KEY: hexKey.optional(),
  TARGET_BLOCK_OFFSET: z.coerce.number().int().min(1).max(1).default(1),
  PRIVATE_SUBMISSION_REQUIRED: b.default(true),
  SIMULATION_ENDPOINT_ATTESTED: b.default(false),
  PRIVATE_SUBMISSION_ATTESTED: b.default(false),
  PRIVATE_RPC_METHOD: z.string().default("eth_sendRawTransaction"),
  MIN_PROFIT_USD: z.coerce.number().positive().default(5),
  MIN_PROFIT_BPS: z.coerce.number().nonnegative().default(20),
  RELAYER_FEE_CAP_BPS: z.coerce.number().int().min(0).max(1000).default(5),
  SIMULATION_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  EXECUTION_CONFIRMATIONS: z.coerce.number().int().min(1).max(20).default(1),
  EXECUTION_RECEIPT_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
  MAX_TRADE_USD: z.coerce.number().positive().default(1000),
  UNISWAP_V3_ROUTER: z.preprocess(v => v === "" ? undefined : v, address.optional()),
  UNISWAP_V2_FACTORY: z.preprocess(v => v === "" ? undefined : v, address.default("0xf1D7CC64Fb4452F05c498126312eBE29f30Fbcf9")),
  BALANCER_MAX_FLASH_FEE_BPS: z.preprocess(v => v === "" ? undefined : v, z.coerce.number().int().min(0).max(1000).optional()),
  AA_ENABLED: b.default(false),
  ALCHEMY_API_KEY: z.string().min(1).optional(),
  ALCHEMY_POLICY_ID: z.string().min(1).optional(),
  AA_OWNER_PRIVATE_KEY: hexKey.optional(),
  AA_ACCOUNT_ADDRESS: z.preprocess(v => v === "" ? undefined : v, address.optional()),
  AA_GAS_TOKEN_ADDRESS: address.optional(),
  AA_MAX_GAS_TOKEN_AMOUNT: z.coerce.bigint().positive().optional(),
  AA_MAX_FEE_PER_GAS_WEI: z.coerce.bigint().positive().optional(),
  AEGIS_PANIC_FILE: z.string().default("runtime/aegis.panic"),
  AEGIS_EXECUTION_JOURNAL_FILE: z.string().default("runtime/aegis-executions.jsonl"),
  AEGIS_PENDING_EXECUTIONS_FILE: z.string().default("runtime/aegis-pending-executions.json"),
  SENTRY_DSN: z.string().url().optional(),
  ALERT_WEBHOOK_URL: z.string().url().optional(),
  MAX_QUOTE_AGE_MS: z.coerce.number().int().positive().default(10_000),
  MAX_PRICE_MOVE_BPS: z.coerce.number().nonnegative().default(25),
  MAX_SLIPPAGE_BPS: z.coerce.number().int().min(0).max(500).default(30),
  MAX_PRICE_IMPACT_BPS: z.coerce.number().nonnegative().default(50),
  GAS_RESERVE_MULTIPLIER: z.coerce.number().positive().default(1.5),
  MAX_CONSECUTIVE_FAILURES: z.coerce.number().int().positive().default(3),
  DAILY_LOSS_LIMIT_USD: z.coerce.number().positive().default(25),
  RISK_PANIC_ENABLED: b.default(true),
  AEGIS_RISK_STATE_FILE: z.string().default("runtime/aegis-risk-state.json")
}).superRefine((v, c) => {
  if (v.CHAIN_ID === 421614 && !v.ARBITRUM_SEPOLIA_RPC_URL) {
    c.addIssue({ code: "custom", path: ["ARBITRUM_SEPOLIA_RPC_URL"], message: "Arbitrum Sepolia RPC is required on testnet" });
  }
  if (v.ENGINE_ENABLED && v.ENGINE_DRY_RUN) {
    c.addIssue({ code: "custom", path: ["ENGINE_DRY_RUN"], message: "Live engine cannot be dry-run" });
  }
  if (v.ENGINE_ENABLED && !v.AEGIS_CONFIRM_LIVE_TRADING) {
    c.addIssue({ code: "custom", path: ["AEGIS_CONFIRM_LIVE_TRADING"], message: "Explicit live-trading confirmation is required to arm the engine" });
  }
  if (v.ENGINE_ENABLED && v.CHAIN_ID !== 42161) {
    c.addIssue({ code: "custom", path: ["CHAIN_ID"], message: "The live WETH/USDC arbitrage builder is Arbitrum One only; Sepolia is for testing" });
  }
  if (v.ENGINE_ENABLED && !v.ARBITRUM_SIMULATION_RPC_URL) {
    c.addIssue({ code: "custom", path: ["ARBITRUM_SIMULATION_RPC_URL"], message: "Dedicated simulation RPC URL is required for live execution" });
  }
  if (v.ENGINE_ENABLED && !v.ARBITRUM_PRIVATE_RPC_URL) {
    c.addIssue({ code: "custom", path: ["ARBITRUM_PRIVATE_RPC_URL"], message: "Private submission RPC URL is required for live execution" });
  }
  if (v.ENGINE_ENABLED && !v.SIMULATION_ENDPOINT_ATTESTED) {
    c.addIssue({ code: "custom", path: ["SIMULATION_ENDPOINT_ATTESTED"], message: "Dedicated private simulation endpoint must be attested" });
  }
  if (v.ENGINE_ENABLED && v.AA_ENABLED) {
    c.addIssue({ code: "custom", path: ["AA_ENABLED"], message: "AA execution is fail-closed until its execution receipt and realized P&L path is integrated" });
  } else if (v.ENGINE_ENABLED) {
    if (!v.EXECUTOR_PRIVATE_KEY && !v.PRIVATE_KEY) c.addIssue({ code: "custom", path: ["EXECUTOR_PRIVATE_KEY"], message: "Set EXECUTOR_PRIVATE_KEY or reuse the local PRIVATE_KEY for the relayer" });
    if (!v.EXECUTION_SIGNER_PRIVATE_KEY && !v.PRIVATE_KEY) c.addIssue({ code: "custom", path: ["EXECUTION_SIGNER_PRIVATE_KEY"], message: "Set EXECUTION_SIGNER_PRIVATE_KEY or reuse the local PRIVATE_KEY as the signer" });
    if (!v.PRIVATE_SUBMISSION_REQUIRED) c.addIssue({ code: "custom", path: ["PRIVATE_SUBMISSION_REQUIRED"], message: "Private submission is mandatory" });
    if (v.ARBITRUM_PRIVATE_RPC_URL && (v.ARBITRUM_PRIVATE_RPC_URL === v.ARBITRUM_RPC_URL || v.ARBITRUM_PRIVATE_RPC_URL === v.ARBITRUM_SIMULATION_RPC_URL)) {
      c.addIssue({ code: "custom", path: ["ARBITRUM_PRIVATE_RPC_URL"], message: "Private submission RPC must be dedicated and distinct" });
    }
    if (v.ARBITRUM_SIMULATION_RPC_URL && v.ARBITRUM_SIMULATION_RPC_URL === v.ARBITRUM_RPC_URL) {
      c.addIssue({ code: "custom", path: ["ARBITRUM_SIMULATION_RPC_URL"], message: "Simulation RPC must be distinct from read RPC" });
    }
    if (!v.PRIVATE_SUBMISSION_ATTESTED) c.addIssue({ code: "custom", path: ["PRIVATE_SUBMISSION_ATTESTED"], message: "Private submission endpoint must be attested" });
  }
});

export type Env = z.infer<typeof schema>;
export const env = schema.parse(process.env);
