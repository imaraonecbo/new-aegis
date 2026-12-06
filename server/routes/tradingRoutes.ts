import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireRoles } from '../middleware/auth';

const router = Router();

const backtestSchema = z.object({
  strategy: z.string().default('COLLATERALIZED_DELTA_NEUTRAL_YIELD'),
  periodDays: z.number().min(7).max(365).default(180),
  initialCapital: z.number().positive().default(100000),
  maxLtv: z.number().min(0.1).max(0.9).default(0.70),
  slippageTolerance: z.number().min(0).max(1).default(0.002),
  assetPair: z.string().default('ETH / stETH / USDC'),
});

router.post('/backtest', (req: Request, res: Response) => {
  const parse = backtestSchema.safeParse(req.body);
  if (!parse.success) {
    return res.status(400).json({ error: 'VALIDATION_ERROR', details: parse.error.flatten().fieldErrors });
  }

  return res.status(503).json({
    error: 'BACKTEST_DATA_UNAVAILABLE',
    message: 'Historical market data and a validated backtest engine are not configured. No performance result was produced.'
  });
});

const pipelineSchema = z.object({
  strategyId: z.string().default('STRAT_ETH_STETH_ARBITRAGE'),
  protocol: z.string().default('Aave V3 + Uniswap V3'),
  amountUsd: z.number().positive().default(25000),
  tokenIn: z.string().default('WETH'),
  tokenOut: z.string().default('wstETH'),
  maxSlippageBps: z.number().min(0).max(10000).default(30),
});

router.post('/simulate-pipeline', requireRoles(['ADMIN', 'OPERATOR', 'RISK_MANAGER', 'VIEWER']), (req: Request, res: Response) => {
  const parse = pipelineSchema.safeParse(req.body);
  if (!parse.success) {
    return res.status(400).json({ error: 'VALIDATION_ERROR', details: parse.error.flatten().fieldErrors });
  }

  return res.status(503).json({
    error: 'SIMULATION_UNAVAILABLE',
    message: 'No live market data source or EVM fork is configured. No execution simulation or profit estimate was produced.'
  });
});

export default router;
