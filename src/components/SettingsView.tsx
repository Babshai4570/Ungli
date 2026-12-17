import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Settings } from 'lucide-react';
import type { RunningMonthSummary, SyncConfig } from '../types/ops';

interface SettingsViewProps {
  summary: RunningMonthSummary;
  syncConfig: SyncConfig;
  onUpdateSyncConfig: (cfg: SyncConfig) => void;
  adminEmail: string | null;
  hasToken: boolean;
  onReconnectOAuth: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  summary,
  syncConfig,
  onUpdateSyncConfig,
  adminEmail,
  hasToken,
  onReconnectOAuth,
}) => {
  const [aiServerReady, setAiServerReady] = useState<boolean | null>(null);
  const [storageEngine, setStorageEngine] = useState<string>('postgres');
  const [storageFallbackReason, setStorageFallbackReason] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        setAiServerReady(Boolean(d?.hasGeminiKey));
        if (typeof d?.storageEngine === 'string') setStorageEngine(d.storageEngine);
        setStorageFallbackReason(typeof d?.storageFallbackReason === 'string' ? d.storageFallbackReason : null);
      })
      .catch(() => setAiServerReady(false));
  }, []);

  const engineLabel =
    storageEngine === 'postgres'
      ? 'PostgreSQL'
      : storageEngine === 'node:sqlite'
        ? 'SQLite Fallback'
        : 'Local Cache';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">Settings</h1>
        <p className="mt-0.5 text-[15px] font-bold text-[var(--text-muted)]">
          Local workspace sync preferences and OMNIA AI runtime status
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Sync &amp; Storage Engine
            </h2>
          </div>

          <div className="space-y-3 text-[15px] font-bold">
            <div className="flex items-center justify-between border-b border-[var(--border-main)] pb-2.5">
              <span className="text-[var(--text-muted)]">Active Running Month</span>
              <span className="font-mono font-extrabold text-[var(--text-main)]">{summary.runningMonthLabel}</span>
            </div>
            <div className="flex items-center justify-between border-b border-[var(--border-main)] pb-2.5">
              <span className="text-[var(--text-muted)]">Retention Window</span>
              <span className="font-mono font-extrabold text-[var(--text-main)]">4-Month Rolling Window ({engineLabel})</span>
            </div>
            {storageFallbackReason && storageEngine !== 'postgres' && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[13px] font-bold text-amber-800 dark:text-amber-300">
                External PostgreSQL unavailable ({storageFallbackReason}). Running on local {engineLabel}; update <code className="font-mono">DATABASE_URL</code> in Secrets if Supabase PostgreSQL persistence is needed.
              </div>
            )}
            <div className="flex items-center justify-between border-b border-[var(--border-main)] pb-2.5">
              <span className="text-[var(--text-muted)]">Delta Sync Cadence</span>
              <div className="flex items-center gap-1.5">
                {([60, 30] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onUpdateSyncConfig({ ...syncConfig, autoSyncIntervalSec: sec })}
                    className={`rounded border px-3 py-1 font-mono text-[13px] font-extrabold ${
                      syncConfig.autoSyncIntervalSec === sec
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-[var(--border-main)] bg-[var(--bg-input)] text-[var(--text-sub)]'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-muted)]">Google Sheets OAuth</span>
              <div className="flex items-center gap-2">
                <span className={hasToken ? 'text-emerald-700 dark:text-emerald-400 font-extrabold' : 'text-amber-700 dark:text-amber-300 font-extrabold'}>
                  {hasToken ? `Connected (${adminEmail})` : 'Reconnect required'}
                </span>
                <button
                  type="button"
                  onClick={onReconnectOAuth}
                  className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 py-1 text-[13px] font-extrabold text-[var(--text-main)] hover:opacity-85"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
          <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
            OMNIA AI Intelligence Mode
          </h2>
          <div className="rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 text-[15px] text-[var(--text-main)] space-y-2">
            <div className="flex items-center gap-2 font-extrabold">
              <CheckCircle2
                className={`h-4 w-4 ${aiServerReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-blue-600 dark:text-blue-400'}`}
              />
              <span>
                {aiServerReady === null
                  ? 'Checking server intelligence route...'
                  : aiServerReady
                    ? 'Gemini Server Route Active (Summary-Scoped)'
                    : 'Local Deterministic Intelligence Active (Rule-Based Fallback)'}
              </span>
            </div>
            <p className="font-semibold text-[var(--text-muted)] leading-relaxed">
              OMNIA AI inspects strictly the pre-aggregated Running Month summary JSON—raw database rows stay on the server.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
