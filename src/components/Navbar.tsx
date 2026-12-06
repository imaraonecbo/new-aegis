import React from 'react';
import { 
  ShieldCheck, 
  Layers, 
  TrendingUp, 
  Sliders, 
  FileText, 
  Code2, 
  Database, 
  Lock,
  User,
  Zap,
  FileCheck2
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface NavbarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  isEmergencyPaused: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  setActiveTab,
  isEmergencyPaused
}) => {
  const { user, role, isAuthenticated } = useAuth();

  const navItems = [
    { id: 'overview', label: 'Treasury & Risk Overview', icon: Layers },
    { id: 'treasury', label: 'Profit Routing & Ledger', icon: Lock },
    { id: 'collateral', label: 'Collateral & Loan Optimizer', icon: Sliders },
    { id: 'backtest', label: 'Strategy Lab & Backtest', icon: TrendingUp },
    { id: 'execution', label: 'Execution Pipeline', icon: Zap },
    { id: 'security', label: 'Cybersecurity & Breakers', icon: ShieldCheck },
    { id: 'audit', label: 'Audit Trail & Compliance', icon: FileCheck2 },
    { id: 'contracts', label: 'Smart Contracts Spec', icon: Code2 },
    { id: 'database', label: 'PostgreSQL Schema', icon: Database },
    { id: 'docs', label: 'Security Architecture', icon: FileText },
  ];


  return (
    <header className="bg-slate-950 border-b border-slate-800/80 sticky top-0 z-40">
      {/* Top Bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo & Brand */}
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-cyan-600 to-blue-600 flex items-center justify-center shadow-lg shadow-cyan-500/20 text-white font-bold text-base">
              A
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-base tracking-tight text-white font-mono">
                  AEGIS<span className="text-cyan-400">QUANT</span>
                </span>
                <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-bold">
                  PREVIEW
                </span>
              </div>
              <p className="text-[10px] text-slate-400 font-mono">Institutional DeFi Treasury & Algorithmic Risk Engine</p>
            </div>
          </div>

          {/* Session status */}
          <div className="flex items-center gap-3">
            <div className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-semibold ${
              isEmergencyPaused
                ? 'bg-rose-500/10 text-rose-300 border border-rose-500/30 animate-pulse'
                : 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
            }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isEmergencyPaused ? 'bg-rose-400' : 'bg-amber-400'}`} />
              <span>{isEmergencyPaused ? 'EMERGENCY PAUSED' : 'LIVE TRADING DISABLED'}</span>
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200">
              <User className="w-3.5 h-3.5 text-cyan-400" />
              <div>
                <div className="font-mono font-bold text-cyan-300">{isAuthenticated ? role : 'SIGNED OUT'}</div>
                <div className="text-[10px] text-slate-400">{user?.email ?? 'No active session'}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Navigation Sub-bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 overflow-x-auto no-scrollbar">
        <nav className="flex space-x-1 py-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                  isActive
                    ? 'bg-slate-800 text-cyan-300 border border-slate-700 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-cyan-400' : 'text-slate-500'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
};
