import React, { useState } from 'react';
import {
  Activity,
  AlertOctagon,
  BarChart3,
  Bot,
  Building2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  FileSpreadsheet,
  FileText,
  Headphones,
  LayoutDashboard,
  Lock,
  LockOpen,
  MapPinOff,
  Settings,
  ShieldCheck,
  TrendingUp,
  Wrench,
  X,
} from 'lucide-react';
import type { NavSection } from '../types/ops';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  isAdmin: boolean;
  adminEmail: string | null;
  onLockClick: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  allDbCount4M: number;
  nfcrCount4M: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  isAdmin,
  adminEmail,
  onLockClick,
  mobileOpen,
  onCloseMobile,
  allDbCount4M,
  nfcrCount4M,
}) => {
  const [omniaOpen, setOmniaOpen] = useState<boolean>(true);

  const workspaceItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = [
    { id: 'executive', label: 'Executive Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'ib_ops', label: 'IB Operations', icon: <Headphones className="h-4 w-4" /> },
    { id: 'ir_ops', label: 'IR Operations', icon: <Wrench className="h-4 w-4" /> },
    { id: 'hub_ops', label: 'Hub Operations', icon: <Building2 className="h-4 w-4" /> },
    { id: 'shift_reports', label: 'Shift Reports', icon: <Clock className="h-4 w-4" /> },
    { id: 'restricted_places', label: 'Restricted Places', icon: <MapPinOff className="h-4 w-4" /> },
  ];

  const omniaItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = [
    { id: 'omnia_analyst', label: 'Analyst', icon: <Bot className="h-4 w-4" /> },
    { id: 'omnia_executive', label: 'Executive Intelligence', icon: <BarChart3 className="h-4 w-4" /> },
    { id: 'omnia_predictive', label: 'Predictive', icon: <TrendingUp className="h-4 w-4" /> },
    { id: 'omnia_alerts', label: 'Smart Alerts', icon: <AlertOctagon className="h-4 w-4" /> },
    { id: 'omnia_reports', label: 'AI Reports', icon: <FileText className="h-4 w-4" /> },
  ];

  const dataItems: Array<{ id: NavSection; label: string; count: number; icon: React.ReactNode }> = [
    { id: 'db_all', label: 'All Database', count: allDbCount4M, icon: <Database className="h-4 w-4" /> },
    { id: 'db_nfcr', label: 'NFCR Database', count: nfcrCount4M, icon: <FileSpreadsheet className="h-4 w-4" /> },
  ];

  const systemItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = [
    { id: 'governance', label: 'Governance Console', icon: <ShieldCheck className="h-4 w-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
  ];

  const handleSelect = (id: NavSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  const navItemClass = (active: boolean, justifyBetween = false) =>
    `relative flex w-full items-center ${justifyBetween ? 'justify-between' : 'gap-2.5'} rounded-md px-3 py-2.5 text-[15px] transition-all whitespace-nowrap border ${
      active
        ? 'bg-[#ecfdf5] text-[#00b96b] border-[#00b96b]/35 dark:bg-[rgba(0,185,107,0.14)] dark:text-[#00b96b] dark:border-[#00b96b]/40 font-bold shadow-[0_0_12px_rgba(0,185,107,0.14)]'
        : 'text-[var(--text-sub)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)] border-transparent font-semibold'
    }`;

  const iconClass = (active: boolean) =>
    active ? 'text-[#00b96b] dark:text-[#00b96b]' : 'text-[var(--text-muted)]';

  const activeBar = (
    <span
      aria-hidden="true"
      className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-[#00b96b] shadow-[0_0_8px_rgba(0,185,107,0.7)]"
    />
  );

  const navContent = (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)] border-r border-[var(--border-main)]">
      {/* Brand Wordmark */}
      <div className="flex h-16 items-center justify-between border-b border-[var(--border-main)] px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#ecfdf5] border border-[#00b96b]/35 text-[#00b96b] dark:bg-[rgba(0,185,107,0.14)] dark:text-[#00b96b]">
            <Activity className="h-4 w-4" />
          </div>
          <span className="text-xl font-extrabold tracking-tight text-[var(--text-main)] whitespace-nowrap">
            TERMINAL
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)] lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        {/* WORKSPACE */}
        <div>
          <div className="mb-1.5 px-3 text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            WORKSPACE
          </div>
          <div className="space-y-0.5">
            {workspaceItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  className={navItemClass(active)}
                >
                  {active && activeBar}
                  <span className={iconClass(active)}>{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* OMNIA AI Collapsible Group */}
        <div>
          <button
            type="button"
            onClick={() => setOmniaOpen((v) => !v)}
            className="mb-1.5 flex w-full items-center justify-between px-3 text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 hover:text-[var(--text-main)]"
          >
            <span className="flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-[#00b96b] dark:text-[#00b96b]" />
              <span>OMNIA AI</span>
            </span>
            {omniaOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          {omniaOpen && (
            <div className="space-y-0.5">
              {omniaItems.map((item) => {
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    className={navItemClass(active)}
                  >
                    {active && activeBar}
                    <span className={iconClass(active)}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* DATABASES (4-MO) */}
        <div>
          <div className="mb-1.5 px-3 text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            DATABASES (4-MO)
          </div>
          <div className="space-y-0.5">
            {dataItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  className={navItemClass(active, true)}
                >
                  {active && activeBar}
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className={iconClass(active)}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[13px] font-bold text-[var(--text-muted)]">
                    {item.count.toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ADMINISTRATION (Admin / Supervisor ONLY) */}
        {isAdmin && (
          <div>
            <div className="mb-1.5 px-3 text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              ADMINISTRATION
            </div>
            <div className="space-y-0.5">
              {systemItems.map((item) => {
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    className={navItemClass(active)}
                  >
                    {active && activeBar}
                    <span className={iconClass(active)}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      {/* Sidebar Footer: Subtle Lock Icon ONLY */}
      <div className="mt-auto flex shrink-0 items-center justify-between border-t border-[var(--border-main)] px-3 py-3">
        {isAdmin && adminEmail ? (
          <div className="min-w-0 flex-1 pr-2">
            <div className="truncate text-[13px] font-bold text-[#00b96b] dark:text-[#00b96b]">
              {adminEmail.trim().toLowerCase() === 'afjal.steadfast@gmail.com'
                ? 'Primary Admin'
                : 'Authorized Supervisor'}
            </div>
            <div className="truncate text-xs font-semibold text-[var(--text-muted)]">{adminEmail}</div>
          </div>
        ) : (
          <span className="text-[13px] font-bold text-[var(--text-muted)]">Terminal Workspace</span>
        )}
        <button
          type="button"
          onClick={onLockClick}
          title={isAdmin ? 'Governance session & lock' : 'Restricted access'}
          aria-label={isAdmin ? 'Governance session' : 'Restricted access'}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500 ${
            isAdmin
              ? 'border-[#00b96b]/35 bg-[#ecfdf5] text-[#00b96b] dark:bg-[rgba(0,185,107,0.14)] dark:text-[#00b96b] hover:opacity-85'
              : 'border-transparent text-[var(--text-muted)] hover:border-[var(--border-main)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)]'
          }`}
        >
          {isAdmin ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sticky Full-Height Sidebar */}
      <aside className="hidden w-[268px] shrink-0 lg:sticky lg:top-0 lg:block lg:h-screen">
        {navContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/70" onClick={onCloseMobile} />
          <aside className="relative z-10 h-full w-[280px] max-w-[85vw]">{navContent}</aside>
        </div>
      )}
    </>
  );
};
