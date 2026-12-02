import { decodeFunctionResult, encodeFunctionData, type Address } from 'viem';
import { getPublicClient } from '../chain/client';

// Official Camelot Algebra V1.9 Quoter on Arbitrum One (chainId 42161).
// This module performs eth_call only and has no signer.
// Source: https://docs.camelot.exchange/contracts/arbitrum/one-mainnet/
const CAMELOT_V3_QUOTER = '0x0Fc73040b26E9bC8514fA028D998E73A254Fa76E' as const;

const CAMELOT_QUOTER_ABI = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'tokenIn', type: 'address' },
      { name: 'tokenOut', type: 'address' },
      { name: 'amountIn', type: 'uint256' },
      { name: 'limitSqrtPrice', type: 'uint160' },
    ],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'fee', type: 'uint16' },
    ],
  },
] as const;

export interface CamelotQuote {
  venue: 'Camelot';
  amountOut: bigint;
  fee?: number;
  error?: string;
}

export async function getCamelotQuote(
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
) {
  try {
    if (!amountIn) {
      throw new Error('Input amount must be positive');
    }
    const client = getPublicClient();
    const data = encodeFunctionData({
      abi: CAMELOT_QUOTER_ABI,
      functionName: 'quoteExactInputSingle',
      args: [tokenIn, tokenOut, amountIn, 0n],
    });
    const response = await client.call({ to: CAMELOT_V3_QUOTER, data });
    if (!response.data) {
      throw new Error('Camelot Quoter returned empty call data');
    }
    const decoded = decodeFunctionResult({
      abi: CAMELOT_QUOTER_ABI,
      functionName: 'quoteExactInputSingle',
      data: response.data,
    });
    const amountOut = decoded[0];
    const fee = Number(decoded[1]);
    if (!amountOut) {
      throw new Error('Camelot returned zero output; pair may have no usable liquidity');
    }
    return { venue: 'Camelot', amountOut, fee };
  } catch (error: any) {
    return {
      venue: 'Camelot',
      amountOut: 0n,
      error: error?.shortMessage || error?.message || 'Camelot quote unavailable',
    };
  }
}
