import React, { useState } from 'react';
import { 
  Code2, 
  Send, 
  CheckCircle2, 
  Terminal, 
  Layers, 
  Database,
  Lock,
  Key,
  Shield,
  UserCheck,
  Copy,
  Check,
  FileText
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const ApiExplorer: React.FC = () => {
  const { user, token } = useAuth();
  const [selectedEndpoint, setSelectedEndpoint] = useState<string>('/api/health');
  const [requestMethod, setRequestMethod] = useState<'GET' | 'POST'>('GET');
  const [requestBody, setRequestBody] = useState<string>('{}');
  const [responseOutput, setResponseOutput] = useState<string>('');
  const [responseStatus, setResponseStatus] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 2000);
  };


  const endpoints = [
    {
      path: '/api/health',
      method: 'GET',
      summary: 'Preview readiness state and configured integrations.',
      defaultBody: ''
    },
    {
      path: '/api/treasury/summary',
      method: 'GET',
      summary: 'Institutional multi-reserve treasury bucket balances and reconciled valuation.',
      defaultBody: ''
    },
    {
      path: '/api/risk/positions',
      method: 'GET',
      summary: 'Active collateralized debt positions, real-time LTV ratios, and liquidation thresholds.',
      defaultBody: ''
    },
    {
      path: '/api/risk/evaluate',
      method: 'POST',
      summary: 'Quantitative solvency, LTV ceiling, and liquidation health factor evaluator.',
      defaultBody: JSON.stringify({
        collateralValue: 100000,
        debt: 55000,
        liquidationThreshold: 0.85,
        expectedGrossReturn: 0.12,
        borrowingCost: 0.035,
        tradingFees: 0.003,
        gasCost: 0.001,
        slippage: 0.002,
        protocolFees: 0.001,
        volatility: 0.45
      }, null, 2)
    },
    {
      path: '/api/trading/simulate-pipeline',
      method: 'POST',
      summary: 'Idempotent 11-step trade simulation trace against EVM state.',
      defaultBody: JSON.stringify({
        strategyId: 'STRAT_ETH_STETH_ARBITRAGE',
        protocol: 'Aave V3 + Uniswap V3',
        amountUsd: 25000,
        tokenIn: 'WETH',
        tokenOut: 'wstETH',
        maxSlippageBps: 30
      }, null, 2)
    },
    {
      path: '/api/treasury/calculate-allocation',
      method: 'POST',
      summary: 'Mathematical profit routing breakdown across 4 treasury reserve buckets.',
      defaultBody: JSON.stringify({
        realizedProfitUsd: 10000,
        operatingReservePct: 40,
        riskReservePct: 30,
        treasuryPct: 20,
        reinvestmentPct: 10
      }, null, 2)
    },
    {
      path: '/api/audit/logs',
      method: 'GET',
      summary: 'HMAC-SHA256 chained audit entries with cryptographic parent verification hashes.',
      defaultBody: ''
    }
  ];

  const handleSelectEndpoint = (ep: any) => {
    setSelectedEndpoint(ep.path);
    setRequestMethod(ep.method as any);
    setRequestBody(ep.defaultBody || '{}');
    setResponseOutput('');
    setResponseStatus(null);
  };

  const handleExecuteRequest = async () => {
    setIsLoading(true);
    setResponseStatus(null);
    setResponseOutput('Executing request against backend server...');
    try {
      const options: RequestInit = {
        method: requestMethod,
        headers: { 
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'Idempotency-Key': `idem_${Date.now()}`
        }
      };
      if (requestMethod === 'POST' && requestBody) {
        options.body = requestBody;
      }
      const res = await fetch(selectedEndpoint, options);
      setResponseStatus(res.status);
      const data = await res.json();
      setResponseOutput(JSON.stringify(data, null, 2));
    } catch (e: any) {
      setResponseOutput(`Error executing API request: ${e.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* SECTION 1: AUTHENTICATION STATUS */}
      <div className="p-6 rounded-xl bg-slate-900 border border-slate-800 space-y-4 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="font-bold text-base text-white">API authentication</h2>
            <p className="text-xs text-slate-400">Credentials and authenticator secrets are provisioned out of band. This preview embeds no passwords or TOTP secrets.</p>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 text-xs font-mono">
            Role: {user?.role ?? 'SIGNED_OUT'}
          </div>
        </div>
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
          <div>
            <span className="text-slate-400 block mb-1">Authorization</span>
            <code className="text-cyan-300 text-[11px] break-all bg-slate-900 p-1.5 rounded block border border-slate-800">Authorization: Bearer &lt;session-token&gt;</code>
          </div>
          <div>
            <span className="text-slate-400 block mb-1">Two-factor verification</span>
            <code className="text-amber-300 text-[11px] break-all bg-slate-900 p-1.5 rounded block border border-slate-800">X-2FA-Code: &lt;authenticator-code&gt;</code>
          </div>
          <div>
            <span className="text-slate-400 block mb-1">Idempotency</span>
            <code className="text-emerald-300 text-[11px] break-all bg-slate-900 p-1.5 rounded block border border-slate-800">Idempotency-Key: &lt;unique-request-id&gt;</code>
          </div>
        </div>
      </div>

      {/* SECTION 2: OPENAPI 3.0 INTERACTIVE REST CONSOLE */}
      <div className="space-y-6">
        <div className="p-6 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Code2 className="w-5 h-5 text-cyan-400" />
              <h2 className="font-bold text-lg text-white">OpenAPI 3.0 Interactive REST & WebSocket Console</h2>
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              Preview API console for configured backend endpoints. Missing integrations report unavailable instead of returning simulated production results.
            </p>
          </div>

          <button
            onClick={handleExecuteRequest}
            disabled={isLoading}
            className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold flex items-center gap-2 transition-all shadow-md"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isLoading ? 'Sending Request...' : 'Send API Request'}</span>
          </button>
        </div>

        {/* Endpoint Selector Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-none">
          {endpoints.map((ep) => (
            <button
              key={ep.path}
              onClick={() => handleSelectEndpoint(ep)}
              className={`px-3 py-2 rounded-lg text-xs font-mono font-medium whitespace-nowrap transition-all flex items-center gap-2 ${
                selectedEndpoint === ep.path
                  ? 'bg-cyan-600 text-white shadow-md'
                  : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                ep.method === 'GET' ? 'bg-emerald-800 text-emerald-200' : 'bg-indigo-800 text-indigo-200'
              }`}>
                {ep.method}
              </span>
              <span>{ep.path}</span>
            </button>
          ))}
        </div>

        {/* Request & Response Splitter */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Request Payload */}
          <div className="lg:col-span-6 p-6 rounded-xl bg-slate-900 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="font-bold text-white text-xs font-mono">Request Payload (JSON)</span>
              <span className="text-[11px] text-slate-400">Content-Type: application/json</span>
            </div>

            {requestMethod === 'POST' ? (
              <textarea
                rows={12}
                value={requestBody}
                onChange={(e) => setRequestBody(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs font-mono text-cyan-300 focus:outline-none focus:border-cyan-500 scrollbar-thin"
              />
            ) : (
              <div className="p-8 text-center text-xs text-slate-500 font-mono bg-slate-950 rounded-lg border border-slate-800">
                GET requests have no request body payload. Click "Send API Request" to execute.
              </div>
            )}
          </div>

          {/* Right: Response Output */}
          <div className="lg:col-span-6 p-6 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="font-bold text-white text-xs font-mono">Response Payload (JSON)</span>
              <span className={`text-[11px] font-mono ${responseStatus === null ? 'text-slate-500' : responseStatus < 400 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {responseStatus === null ? 'No response' : `HTTP ${responseStatus}`}
              </span>
            </div>

            <pre className="text-xs font-mono text-slate-300 p-2 overflow-x-auto max-h-[300px] scrollbar-thin leading-relaxed">
              <code>{responseOutput || '// Click "Send API Request" above to test endpoint'}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
