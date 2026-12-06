import React, { lazy, Suspense, useState } from 'react';
import { AuthProvider } from './context/AuthContext';
import { TwoFactorModal } from './context/../components/TwoFactorModal';
import { Navbar } from './components/Navbar';

const OverviewDashboard = lazy(() => import('./components/OverviewDashboard').then((module) => ({ default: module.OverviewDashboard })));
const CollateralLoanEngine = lazy(() => import('./components/CollateralLoanEngine').then((module) => ({ default: module.CollateralLoanEngine })));
const StrategyBacktester = lazy(() => import('./components/StrategyBacktester').then((module) => ({ default: module.StrategyBacktester })));
const ExecutionPipelineView = lazy(() => import('./components/ExecutionPipelineView').then((module) => ({ default: module.ExecutionPipelineView })));
const TreasuryManager = lazy(() => import('./components/TreasuryManager').then((module) => ({ default: module.TreasuryManager })));
const SmartContractsView = lazy(() => import('./components/SmartContractsView').then((module) => ({ default: module.SmartContractsView })));
const DatabaseSchemaView = lazy(() => import('./components/DatabaseSchemaView').then((module) => ({ default: module.DatabaseSchemaView })));
const SecurityCircuitBreakers = lazy(() => import('./components/SecurityCircuitBreakers').then((module) => ({ default: module.SecurityCircuitBreakers })));
const AuditTrailView = lazy(() => import('./components/AuditTrailView').then((module) => ({ default: module.AuditTrailView })));
const DeploymentGatesView = lazy(() => import('./components/DeploymentGatesView').then((module) => ({ default: module.DeploymentGatesView })));
const ApiExplorer = lazy(() => import('./components/ApiExplorer').then((module) => ({ default: module.ApiExplorer })));

export default function App() {
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [isEmergencyPaused, setIsEmergencyPaused] = useState<boolean>(false);

  return (
    <AuthProvider>
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-cyan-500/30 selection:text-cyan-200">
        {/* 2FA Modal for High-Assurance Actions */}
        <TwoFactorModal />

        <div role="status" className="border-b border-amber-700/50 bg-amber-950/50 px-4 py-2 text-center text-xs text-amber-100">
          PREVIEW ONLY — balances and ledger data are synthetic. Production storage, market feeds, and RPC are not connected. Live orders, signing, deposits, and withdrawals are disabled.
        </div>

        {/* Top Institutional Navigation Bar */}
        <Navbar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          isEmergencyPaused={isEmergencyPaused}
        />

        {/* Main Content Area */}
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
          <Suspense fallback={<div className="rounded-xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400">Loading preview page...</div>}>
          {activeTab === 'overview' && (
            <OverviewDashboard
              onNavigateTab={setActiveTab}
              isEmergencyPaused={isEmergencyPaused}
            />
          )}

          {activeTab === 'treasury' && (
            <TreasuryManager />
          )}

          {activeTab === 'collateral' && (
            <CollateralLoanEngine />
          )}

          {(activeTab === 'backtest' || activeTab === 'quant') && (
            <StrategyBacktester />
          )}

          {activeTab === 'execution' && (
            <ExecutionPipelineView />
          )}

          {activeTab === 'security' && (
            <SecurityCircuitBreakers
              isEmergencyPaused={isEmergencyPaused}
              setIsEmergencyPaused={setIsEmergencyPaused}
            />
          )}

          {activeTab === 'audit' && (
            <AuditTrailView />
          )}

          {activeTab === 'contracts' && (
            <SmartContractsView />
          )}

          {activeTab === 'database' && (
            <DatabaseSchemaView />
          )}

          {(activeTab === 'docs' || activeTab === 'api') && (
            <ApiExplorer />
          )}

          {activeTab === 'gates' && (
            <DeploymentGatesView />
          )}
          </Suspense>
        </main>

        {/* Footer */}
        <footer className="border-t border-slate-900 bg-slate-950/80 py-6 px-4 sm:px-8 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-400">AegisQuant Preview</span>
            <span>•</span>
            <span>In-memory demonstration data</span>
            <span>•</span>
            <span>Production readiness blocked</span>
          </div>

          <div className="font-mono text-[11px] text-slate-400">
            No production database, live market feed, or transaction provider configured
          </div>
        </footer>
      </div>
    </AuthProvider>
  );
}
