import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Check, Copy, MessageCircle } from 'lucide-react';
import type { DatabaseKind, PeriodMode, PeriodSummary, RunningMonthSummary, WeeklyTrendPoint } from '../types/ops';
import { mergeDailyCubesToPeriodSummary } from '../utils/cubeAggregator';
import { PeriodToggle } from './PeriodToggle';

interface ExecutiveDashboardProps {
  summary: RunningMonthSummary;
  period: PeriodMode;
  onChangePeriod: (p: PeriodMode) => void;
  selectedMonthScope?: string;
  onSelectMonthScope?: (scope: string) => void;
  onSelectAgentIssues?: (
    agentName: string,
    dbKind: DatabaseKind,
    startDate?: string,
    endDate?: string,
    isResolver?: boolean
  ) => void;
  onOpenResolverDrillDown?: (
    resolverName: string,
    startDate: string,
    endDate: string
  ) => void;
}

function DayWiseBarChart({ points }: { points: WeeklyTrendPoint[] }) {
  const [hoveredIso, setHoveredIso] = useState<string | null>(null);

  const maxCount = useMemo(() => {
    let m = 0;
    for (const p of points) {
      if (p.fcrCount > m) m = p.fcrCount;
      if (p.nfcrCount > m) m = p.nfcrCount;
      if (p.totalCalls > m) m = p.totalCalls;
    }
    return Math.max(10, m);
  }, [points]);

  const hoveredPoint = useMemo(
    () => (hoveredIso ? points.find((p) => p.dateIso === hoveredIso) ?? null : null),
    [points, hoveredIso]
  );

  return (
    <div className="relative">
      {/* Hover metric strip */}
      <div className="mb-2 flex min-h-[28px] flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-1 text-xs font-semibold">
        {hoveredPoint ? (
          hoveredPoint.totalCalls > 0 ? (
            <div className="flex flex-wrap items-center gap-3 text-[var(--text-main)]">
              <span className="font-mono font-bold">
                {hoveredPoint.dayName} ({hoveredPoint.dateIso})
              </span>
              <span>
                Total: <strong className="font-mono">{hoveredPoint.totalCalls.toLocaleString()}</strong>
              </span>
              <span className="text-emerald-700 dark:text-emerald-400">
                FCR: <strong className="font-mono">{hoveredPoint.fcrCount.toLocaleString()}</strong> ({hoveredPoint.fcrPct}%)
              </span>
              <span className="text-amber-700 dark:text-amber-300">
                NFCR: <strong className="font-mono">{hoveredPoint.nfcrCount.toLocaleString()}</strong> ({hoveredPoint.nfcrPct}%)
              </span>
              <span className="text-red-700 dark:text-red-400">
                Pending: <strong className="font-mono">{(hoveredPoint.nfcrPending ?? 0).toLocaleString()}</strong>
              </span>
              <span className="text-purple-700 dark:text-purple-300">
                Hold: <strong className="font-mono">{(hoveredPoint.nfcrHold ?? 0).toLocaleString()}</strong>
              </span>
              <span className="text-blue-700 dark:text-blue-400">
                SLA: <strong className="font-mono">{(hoveredPoint.slaRate ?? 100).toFixed(1)}%</strong>
              </span>
            </div>
          ) : (
            <span className="text-[var(--text-muted)]">
              {hoveredPoint.dayName} ({hoveredPoint.dateIso}) — No synced records for this date yet.
            </span>
          )
        ) : (
          <span className="text-[var(--text-muted)]">
            Hover any day bar to inspect Total Calls, FCR, NFCR, Pending and Hold backlog, and SLA %.
          </span>
        )}
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="grid min-w-[540px] grid-cols-7 gap-3 pt-2">
          {points.map((pt) => {
            const hasRows = pt.totalCalls > 0;
            const fcrH = hasRows ? Math.max(8, Math.round((pt.fcrCount / maxCount) * 145)) : 0;
            const nfcrH = hasRows ? Math.max(pt.nfcrCount > 0 ? 8 : 2, Math.round((pt.nfcrCount / maxCount) * 145)) : 0;
            const isHovered = hoveredIso === pt.dateIso;

            return (
              <div
                key={pt.dateIso}
                onMouseEnter={() => setHoveredIso(pt.dateIso)}
                onMouseLeave={() => setHoveredIso(null)}
                className={`flex flex-col items-center rounded-md border px-2 py-2.5 transition-colors ${
                  isHovered
                    ? 'border-blue-500/60 bg-blue-500/5'
                    : 'border-transparent hover:border-[var(--border-main)]'
                } ${pt.inMonth ? '' : 'opacity-40'}`}
              >
                {/* Exact count summary above bars */}
                <div className="mb-1.5 text-center font-mono text-xs font-extrabold leading-tight tabular-nums">
                  {hasRows ? (
                    <>
                      <div className="text-emerald-700 dark:text-emerald-400">{pt.fcrCount.toLocaleString()}</div>
                      <div className="text-amber-700 dark:text-amber-300">{pt.nfcrCount.toLocaleString()}</div>
                    </>
                  ) : (
                    <div className="text-[var(--text-muted)]">—</div>
                  )}
                </div>

                {/* Bar Plot Area */}
                <div className="flex h-[155px] w-full items-end justify-center gap-1.5 border-b border-[var(--border-main)] pb-1">
                  {hasRows ? (
                    <>
                      <div
                        className="w-5 rounded-t bg-emerald-500 transition-all duration-300"
                        style={{ height: `${fcrH}px` }}
                        title={`FCR: ${pt.fcrCount.toLocaleString()} (${pt.fcrPct}%)`}
                      />
                      <div
                        className="w-5 rounded-t bg-amber-500 transition-all duration-300"
                        style={{ height: `${nfcrH}px` }}
                        title={`NFCR: ${pt.nfcrCount.toLocaleString()} (${pt.nfcrPct}%)`}
                      />
                    </>
                  ) : (
                    <div
                      className="flex h-20 w-11 items-center justify-center rounded-t border border-dashed border-slate-400/50 dark:border-slate-700 text-xs font-extrabold text-[var(--text-muted)]"
                      title="No data for this day"
                    >
                      0
                    </div>
                  )}
                </div>

                {/* Ratio badge & X-axis Day label */}
                <div className="mt-1.5 text-center">
                  <div className="font-mono text-[13px] font-extrabold text-[var(--text-main)]">
                    {pt.dayName} {pt.dateIso.slice(8)}
                  </div>
                  {hasRows ? (
                    <div className="font-mono text-[11px] font-bold tabular-nums text-[var(--text-muted)]">
                      {pt.fcrPct}% / {pt.nfcrPct}%
                    </div>
                  ) : (
                    <div className="font-mono text-[11px] font-bold text-[var(--text-muted)]">No data</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export const ExecutiveDashboard: React.FC<ExecutiveDashboardProps> = ({
  summary,
  period,
  onChangePeriod,
  selectedMonthScope = 'latest',
  onSelectMonthScope,
  onSelectAgentIssues,
  onOpenResolverDrillDown,
}) => {
  const [copiedWa, setCopiedWa] = useState(false);
  const [selectedDateIso, setSelectedDateIso] = useState<string>('');

  useEffect(() => {
    setSelectedDateIso('');
  }, [summary.runningMonthKey]);

  const monthCubes = useMemo(
    () =>
      (summary.dailyCubes ?? []).filter((c) =>
        summary.runningMonthKey ? c.dateIso.startsWith(`${summary.runningMonthKey}-`) : true
      ),
    [summary.dailyCubes, summary.runningMonthKey]
  );

  const availableDates = useMemo(
    () =>
      monthCubes
        .map((c) => c.dateIso)
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a)),
    [monthCubes]
  );

  const periodSnapshots = useMemo(() => {
    const hasCubes = monthCubes.length > 0;
    const keepExactMerchants = (merged: PeriodSummary, preset: PeriodSummary): PeriodSummary =>
      merged.kpi.uniqueMerchants === 0 && preset.kpi.uniqueMerchants > 0
        ? { ...merged, kpi: { ...merged.kpi, uniqueMerchants: preset.kpi.uniqueMerchants } }
        : merged;

    return {
      daily: hasCubes
        ? keepExactMerchants(
            mergeDailyCubesToPeriodSummary(monthCubes, 'daily', summary.runningMonthKey, summary.latestDateIso),
            summary.periods.daily
          )
        : summary.periods.daily,
      weekly: hasCubes
        ? keepExactMerchants(
            mergeDailyCubesToPeriodSummary(monthCubes, 'weekly', summary.runningMonthKey, summary.latestDateIso),
            summary.periods.weekly
          )
        : summary.periods.weekly,
      monthly: hasCubes
        ? keepExactMerchants(
            mergeDailyCubesToPeriodSummary(monthCubes, 'monthly', summary.runningMonthKey, summary.latestDateIso),
            summary.periods.monthly
          )
        : summary.periods.monthly,
    };
  }, [monthCubes, summary.runningMonthKey, summary.latestDateIso, summary.periods]);

  const recentMonths = summary.recentMonths ?? [];

  const active = useMemo(() => {
    if (selectedDateIso && monthCubes.length > 0) {
      const dateFiltered = monthCubes.filter((c) => c.dateIso === selectedDateIso);
      const res = mergeDailyCubesToPeriodSummary(
        dateFiltered,
        'daily',
        summary.runningMonthKey,
        selectedDateIso
      );
      return { ...res, label: `Date: ${selectedDateIso}` };
    }
    return periodSnapshots[period];
  }, [selectedDateIso, monthCubes, summary.runningMonthKey, periodSnapshots, period]);

  const kpi = active.kpi;
  const effectivePeriodHeading = selectedDateIso ? selectedDateIso : period.toUpperCase();
  const hasData = summary.globalCounts.allDbRunning > 0 || summary.globalCounts.nfcrRunning > 0;

  const getSolvedRate = (solved: number, total: number, preset?: number) =>
    preset !== undefined ? preset : total > 0 ? Number(((solved / total) * 100).toFixed(1)) : 0;

  const whatsappSummaryText = useMemo(() => {
    const formatShifts = (shifts: typeof periodSnapshots.daily.shifts) =>
      shifts
        .map((s) => `${s.shift} ${s.totalCalls.toLocaleString()} (NFCR ${s.nfcrEscalated.toLocaleString()}, FCR ${s.fcrRate.toFixed(1)}%)`)
        .join(' | ');

    const d = periodSnapshots.daily;
    const w = periodSnapshots.weekly;
    const m = periodSnapshots.monthly;
    const dSolvedPct = getSolvedRate(d.kpi.nfcrSolved, d.kpi.nfcrEscalations, d.kpi.solvedRate);
    const wSolvedPct = getSolvedRate(w.kpi.nfcrSolved, w.kpi.nfcrEscalations, w.kpi.solvedRate);
    const mSolvedPct = getSolvedRate(m.kpi.nfcrSolved, m.kpi.nfcrEscalations, m.kpi.solvedRate);

    return [
      `*TERMINAL Operations Summary — ${summary.runningMonthLabel}*`,
      `Latest Date: ${summary.latestDateIso || '—'}`,
      ``,
      `*Daily (${d.startDateIso}):*`,
      `• Inbound: ${d.kpi.totalInboundCalls.toLocaleString()} | Merchants: ${d.kpi.uniqueMerchants.toLocaleString()}`,
      `• FCR: ${d.kpi.fcrRate}% | NFCR: ${d.kpi.nfcrEscalations.toLocaleString()} (${d.kpi.nfcrSolved} Solved / ${d.kpi.nfcrPending} Pending · ${dSolvedPct}% Solved) | 3-Day SLA: ${d.kpi.slaComplianceRate}%`,
      `• Shifts: ${formatShifts(d.shifts)}`,
      ``,
      `*Weekly (${w.label}):*`,
      `• Inbound: ${w.kpi.totalInboundCalls.toLocaleString()} | FCR: ${w.kpi.fcrRate}% | NFCR: ${w.kpi.nfcrEscalations.toLocaleString()} (${w.kpi.nfcrSolved} Solved / ${w.kpi.nfcrPending} Pending · ${wSolvedPct}% Solved) | 3-Day SLA: ${w.kpi.slaComplianceRate}%`,
      `• Shifts: ${formatShifts(w.shifts)}`,
      ``,
      `*Monthly (${summary.runningMonthLabel}):*`,
      `• Inbound: ${m.kpi.totalInboundCalls.toLocaleString()} | Merchants: ${m.kpi.uniqueMerchants.toLocaleString()}`,
      `• FCR: ${m.kpi.fcrRate}% | NFCR: ${m.kpi.nfcrEscalations.toLocaleString()} (${m.kpi.nfcrSolved} Solved / ${m.kpi.nfcrPending} Pending · ${mSolvedPct}% Solved)`,
      `• 3-Day SLA Compliance: ${m.kpi.slaComplianceRate}%`,
      `• Shifts: ${formatShifts(m.shifts)}`,
    ].join('\n');
  }, [periodSnapshots, summary.runningMonthLabel, summary.latestDateIso]);

  const handleCopySummary = () => {
    navigator.clipboard.writeText(whatsappSummaryText).then(() => {
      setCopiedWa(true);
      setTimeout(() => setCopiedWa(false), 1800);
    });
  };

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(whatsappSummaryText)}`;

  return (
    <div className="space-y-6">
      {/* Page Header & Shared Running Month Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">Executive Dashboard</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>
              Active Scope:{' '}
              <span className="font-extrabold text-[var(--text-main)]">{summary.runningMonthLabel}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums font-extrabold text-[var(--text-sub)]">
              {periodSnapshots.monthly.kpi.totalInboundCalls.toLocaleString()} Inbound /{' '}
              {periodSnapshots.monthly.kpi.nfcrEscalations.toLocaleString()} NFCR
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {recentMonths.length >= 2 && onSelectMonthScope && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-1 sm:hidden">
              {recentMonths.map((rm, idx) => {
                const isSelected =
                  selectedMonthScope === rm.monthKey ||
                  (selectedMonthScope === 'latest' && idx === 0);
                return (
                  <button
                    key={rm.monthKey}
                    type="button"
                    onClick={() => onSelectMonthScope(rm.monthKey)}
                    className={`rounded-md px-3 py-1 text-sm font-bold transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-[#00b96b] text-white'
                        : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    {rm.monthLabel}
                  </button>
                );
              })}
            </div>
          )}
          {availableDates.length > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <Calendar className="h-4 w-4 text-[var(--text-muted)]" />
              <select
                value={selectedDateIso}
                onChange={(e) => setSelectedDateIso(e.target.value)}
                aria-label="Filter single date"
                className="bg-transparent font-mono text-xs sm:text-sm font-bold text-[var(--text-main)] focus:outline-none"
              >
                <option value="">Period View ({period.toUpperCase()})</option>
                {availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
          <PeriodToggle
            period={period}
            onChange={(nextP) => {
              setSelectedDateIso('');
              onChangePeriod(nextP);
            }}
            periodLabel={active.label}
          />
        </div>
      </div>

      {/* Top 2-Month Data Overview Strip (Current + Previous Month) */}
      {recentMonths.length >= 2 && (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {recentMonths.map((rm, idx) => {
            const mk = rm.periods.monthly.kpi;
            const solvedPct = getSolvedRate(mk.nfcrSolved, mk.nfcrEscalations, mk.solvedRate);
            const isSelected =
              selectedMonthScope === rm.monthKey ||
              (selectedMonthScope === 'latest' && idx === 0);
            return (
              <button
                key={rm.monthKey}
                type="button"
                onClick={() => onSelectMonthScope?.(rm.monthKey)}
                className={`text-left rounded-lg border p-4 transition-colors ${
                  isSelected
                    ? 'border-[#00b96b]/60 bg-[#00b96b]/5 dark:bg-[#00b96b]/10'
                    : 'border-[var(--border-main)] bg-[var(--bg-surface)] hover:border-[#00b96b]/40'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-extrabold text-[var(--text-main)]">{rm.monthLabel}</span>
                    <span className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-xs font-extrabold text-[var(--text-sub)]">
                      {idx === 0 ? 'Current Month' : 'Previous Month'}
                    </span>
                  </div>
                  <span className="font-mono text-xs sm:text-sm font-bold text-[var(--text-muted)] tabular-nums">
                    Latest: {rm.latestDateIso || '—'}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-sm">
                  <div>
                    <div className="text-[13px] font-bold text-[var(--text-muted)]">Inbound</div>
                    <div className="font-mono text-base font-extrabold text-[var(--text-main)] tabular-nums">
                      {mk.totalInboundCalls.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold text-[var(--text-muted)]">FCR %</div>
                    <div className="font-mono text-base font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {mk.fcrRate.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold text-[var(--text-muted)]">NFCR (Solved)</div>
                    <div className="font-mono text-base font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
                      {mk.nfcrEscalations.toLocaleString()} ({solvedPct.toFixed(0)}%)
                    </div>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold text-[var(--text-muted)]">3-Day SLA</div>
                    <div className="font-mono text-base font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                      {mk.slaComplianceRate.toFixed(1)}%
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Operations Overview 5-KPI Grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
          <div className="text-[15px] font-extrabold text-[var(--text-sub)]">Total Inbound Calls</div>
          <div className="mt-2 font-mono text-3xl sm:text-4xl font-extrabold text-[var(--text-main)] tabular-nums">
            {kpi.totalInboundCalls.toLocaleString()}
          </div>
          <div className="mt-1.5 text-[13px] font-bold text-[var(--text-muted)] tabular-nums">
            {kpi.fcrCount.toLocaleString()} resolved on first contact
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
          <div className="text-[15px] font-extrabold text-[var(--text-sub)]">Unique Merchants</div>
          <div className="mt-2 font-mono text-3xl sm:text-4xl font-extrabold text-[var(--text-main)] tabular-nums">
            {kpi.uniqueMerchants.toLocaleString()}
          </div>
          <div className="mt-1.5 text-[13px] font-bold text-[var(--text-muted)]">Distinct MIDs contacted</div>
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
          <div className="text-[15px] font-extrabold text-[var(--text-sub)]">FCR Rate</div>
          <div className="mt-2 font-mono text-3xl sm:text-4xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {kpi.fcrRate.toFixed(1)}%
          </div>
          <div className="mt-1.5 text-[13px] font-bold text-[var(--text-muted)] tabular-nums">
            {kpi.fcrCount.toLocaleString()} / {kpi.totalInboundCalls.toLocaleString()} calls
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
          <div className="text-[15px] font-extrabold text-[var(--text-sub)]">NFCR Escalations</div>
          <div className="mt-2 font-mono text-3xl sm:text-4xl font-extrabold text-amber-700 dark:text-amber-400 tabular-nums">
            {kpi.nfcrEscalations.toLocaleString()}
          </div>
          <div className="mt-1.5 text-[13px] font-bold text-[var(--text-muted)] tabular-nums">
            {kpi.nfcrSolved.toLocaleString()} solved ({getSolvedRate(kpi.nfcrSolved, kpi.nfcrEscalations, kpi.solvedRate).toFixed(1)}%) · {kpi.nfcrPending.toLocaleString()} pending
            {(kpi.nfcrInProgress ?? 0) > 0 ? ` · ${(kpi.nfcrInProgress ?? 0).toLocaleString()} in progress` : ''}
            {(kpi.nfcrHold ?? 0) > 0 ? ` · ${(kpi.nfcrHold ?? 0).toLocaleString()} hold` : ''}
            {(kpi.nfcrFollowUp ?? 0) > 0 ? ` · ${(kpi.nfcrFollowUp ?? 0).toLocaleString()} follow-up` : ''}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
          <div className="text-[15px] font-extrabold text-[var(--text-sub)]">3-Day SLA Compliance</div>
          <div className="mt-2 font-mono text-3xl sm:text-4xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
            {kpi.slaComplianceRate.toFixed(1)}%
          </div>
          <div className="mt-1.5 text-[13px] font-bold text-[var(--text-muted)] tabular-nums">
            {kpi.slaMetCount.toLocaleString()} / {kpi.nfcrEscalations.toLocaleString()} within 72h
            {(kpi.nfcrAtRisk ?? 0) > 0 ? ` · ${(kpi.nfcrAtRisk ?? 0).toLocaleString()} at risk` : ''}
          </div>
        </div>
      </div>

      {/* Main Chart + Operational Summary */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        {/* Day-Wise FCR vs NFCR Bar Chart (Sat-Fri) */}
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 xl:col-span-2">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
                Day-Wise FCR vs NFCR Bar Chart (Sat–Fri)
              </h2>
              <p className="text-sm font-bold text-[var(--text-muted)]">
                Daily call counts & ratios clamped inside {summary.runningMonthLabel}
              </p>
            </div>
            <div className="flex items-center gap-4 text-sm font-extrabold">
              <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                <span className="inline-block h-3 w-3 rounded-xs bg-emerald-500" />
                FCR
              </span>
              <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                <span className="inline-block h-3 w-3 rounded-xs bg-amber-500" />
                NFCR
              </span>
            </div>
          </div>

          {hasData ? (
            <DayWiseBarChart points={summary.weeklyTrend} />
          ) : (
            <div className="flex h-[250px] items-center justify-center rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] text-center">
              <div className="max-w-sm px-4">
                <div className="text-lg font-extrabold text-[var(--text-main)]">No Running Month Data Synced</div>
                <div className="mt-1 text-sm font-bold text-[var(--text-muted)]">
                  Unlock Governance Console (Lock icon in sidebar footer) to sync Google Sheets or import a local CSV/JSON backup.
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Operational Summary + Share via WhatsApp */}
        <div className="flex flex-col justify-between rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">Operational Summary</h2>
            <p className="mt-0.5 text-sm font-bold text-[var(--text-muted)]">
              Daily, Weekly (Sat–Fri), and Monthly snapshot for {summary.runningMonthLabel}
            </p>

            <div className="mt-4 divide-y divide-[var(--border-main)] text-[15px]">
              {(['daily', 'weekly', 'monthly'] as const).map((m) => {
                const p = periodSnapshots[m];
                const solvedPct = getSolvedRate(p.kpi.nfcrSolved, p.kpi.nfcrEscalations, p.kpi.solvedRate);
                return (
                  <div key={m} className="flex items-center justify-between py-3">
                    <div>
                      <div className="font-extrabold capitalize text-[var(--text-main)]">{m}</div>
                      <div className="font-mono text-[13px] font-bold text-[var(--text-muted)] tabular-nums">
                        {p.kpi.totalInboundCalls.toLocaleString()} calls · {p.kpi.nfcrEscalations.toLocaleString()} NFCR
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-emerald-700 dark:text-emerald-400 font-extrabold">{p.kpi.fcrRate}% FCR</div>
                      <div className="text-[13px] font-bold">
                        <span className="text-[var(--text-sub)]">{solvedPct}% Solved</span>
                        <span className="text-[var(--text-muted)]"> · </span>
                        <span className="text-blue-700 dark:text-blue-400">{p.kpi.slaComplianceRate}% SLA</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--border-main)]">
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-emerald-600 px-3 py-2 text-sm font-bold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap"
            >
              <MessageCircle className="h-4 w-4" />
              Share via WhatsApp
            </a>
            <button
              type="button"
              onClick={handleCopySummary}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3.5 py-2 text-sm font-bold text-[var(--text-main)] hover:opacity-85 whitespace-nowrap"
            >
              {copiedWa ? (
                <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {copiedWa ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Breakdown: Top NFCR Complaint Drivers, Top FCR Query Drivers & Shift Performance */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Top NFCR Complaint Drivers ({effectivePeriodHeading})
            </h2>
            <span className="font-mono text-[13px] font-extrabold text-[var(--text-sub)] tabular-nums shrink-0">
              Total: {kpi.nfcrEscalations.toLocaleString()} NFCR
            </span>
          </div>
          {active.topComplainTypes.length === 0 ? (
            <p className="mt-4 text-[15px] font-bold text-[var(--text-muted)]">
              No NFCR complaints logged in this period.
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {(() => {
                const maxVal = Math.max(1, ...active.topComplainTypes.map((x) => x.count));
                return active.topComplainTypes.map((c) => {
                  const pct = Math.round((c.count / maxVal) * 100);
                  const isOthers = c.name === 'Others';
                  return (
                    <div key={c.name} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[15px] font-bold">
                        <span className={`truncate ${isOthers ? 'text-[var(--text-sub)]' : 'text-[var(--text-main)]'}`}>
                          {c.name}
                        </span>
                        <span className="font-mono tabular-nums font-extrabold text-[var(--text-sub)] shrink-0">
                          {c.count.toLocaleString()}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                        <div
                          className={`h-full rounded-full ${isOthers ? 'bg-slate-400 dark:bg-slate-500' : 'bg-amber-500'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Top FCR Query / Call Drivers ({effectivePeriodHeading})
            </h2>
            <span className="font-mono text-[13px] font-extrabold text-[var(--text-sub)] tabular-nums shrink-0">
              Total: {kpi.fcrCount.toLocaleString()} FCR
            </span>
          </div>
          {active.topCallTypes.length === 0 ? (
            <p className="mt-4 text-[15px] font-bold text-[var(--text-muted)]">
              No FCR query calls logged in this period.
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {(() => {
                const maxVal = Math.max(1, ...active.topCallTypes.map((x) => x.count));
                return active.topCallTypes.slice(0, 7).map((ct) => {
                  const pct = Math.round((ct.count / maxVal) * 100);
                  const isOthers = ct.name === 'Others';
                  return (
                    <div key={ct.name} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[15px] font-bold">
                        <span className={`truncate ${isOthers ? 'text-[var(--text-sub)]' : 'text-[var(--text-main)]'}`}>
                          {ct.name}
                        </span>
                        <span className="font-mono tabular-nums font-extrabold text-[var(--text-sub)] shrink-0">
                          {ct.count.toLocaleString()}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                        <div
                          className={`h-full rounded-full ${isOthers ? 'bg-slate-400 dark:bg-slate-500' : 'bg-[#00b96b]'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Shift Performance ({effectivePeriodHeading})
            </h2>
            <span className="text-xs font-bold text-[var(--text-muted)]">GMT+6 Dhaka</span>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="py-2.5 pr-3">Shift</th>
                  <th className="py-2.5 px-3 text-right">Inbound</th>
                  <th className="py-2.5 px-3 text-right">NFCR</th>
                  <th className="py-2.5 pl-3 text-right">FCR %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {active.shifts.map((s) => {
                  const band =
                    s.shift === 'Morning' ? '7–3' : s.shift === 'Evening' ? '3–11' : s.shift === 'Night' ? '11–7' : '';
                  return (
                    <tr key={s.shift}>
                      <td className="py-3 pr-3 font-extrabold text-[var(--text-main)]">
                        {s.shift}
                        {band && (
                          <span className="ml-1.5 text-xs font-bold text-[var(--text-muted)]">({band})</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-[var(--text-sub)]">
                        {s.totalCalls.toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                        {s.nfcrEscalated.toLocaleString()}
                      </td>
                      <td className="py-3 pl-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                        {s.fcrRate.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* IB Agent-Wise & Issue Resolver-Wise Overview */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              IB Agent Productivity ({effectivePeriodHeading})
            </h2>
            <span className="font-mono text-[13px] font-extrabold text-[var(--text-muted)]">
              {active.ibAgents.length} Agents
            </span>
          </div>
          {active.ibAgents.length === 0 ? (
            <p className="mt-4 text-[15px] font-bold text-[var(--text-muted)]">
              No Inbound Agent activity in this period.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-[15px]">
                <thead>
                  <tr className="border-b border-[var(--border-main)] text-[13px] font-extrabold text-[var(--text-sub)]">
                    <th className="py-2.5 pr-3">IB Agent</th>
                    <th className="py-2.5 px-2 text-right">Calls</th>
                    <th className="py-2.5 px-2 text-right">FCR</th>
                    <th className="py-2.5 px-2 text-right">NFCR</th>
                    <th className="py-2.5 pl-2 text-right">FCR %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-main)] font-bold">
                  {active.ibAgents.slice(0, 10).map((ag) => (
                    <tr key={ag.agent} className="hover:bg-[var(--bg-subtle)]/50">
                      <td className="py-2.5 pr-3 font-extrabold text-[var(--text-main)] truncate max-w-[175px]">
                        {onSelectAgentIssues ? (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectAgentIssues(ag.agent, 'all', active.startDateIso, active.endDateIso, false)
                            }
                            className="text-left hover:text-blue-600 dark:hover:text-blue-400 hover:underline truncate max-w-full"
                          >
                            {ag.agent}
                          </button>
                        ) : (
                          ag.agent
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[var(--text-main)]">
                        {ag.totalCalls.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {(ag.fcrCount ?? ag.totalCalls - ag.nfcrEscalated).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                        {ag.nfcrEscalated.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                        {ag.fcrRate.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Issue Resolver Performance ({effectivePeriodHeading})
            </h2>
            <span className="font-mono text-[13px] font-extrabold text-[var(--text-muted)]">
              {active.irResolvers.length} Resolvers
            </span>
          </div>
          {active.irResolvers.length === 0 ? (
            <p className="mt-4 text-[15px] font-bold text-[var(--text-muted)]">
              No Issue Resolver activity in this period.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-[15px]">
                <thead>
                  <tr className="border-b border-[var(--border-main)] text-[13px] font-extrabold text-[var(--text-sub)]">
                    <th className="py-2.5 pr-3">Issue Resolver</th>
                    <th className="py-2.5 px-2 text-right">Assigned</th>
                    <th className="py-2.5 px-2 text-right">Solved</th>
                    <th className="py-2.5 px-2 text-right">Pending</th>
                    <th className="py-2.5 px-2 text-right">In Progress</th>
                    <th className="py-2.5 px-2 text-right">Hold</th>
                    <th className="py-2.5 px-2 text-right">Follow-up</th>
                    <th className="py-2.5 px-2 text-right">Solved %</th>
                    <th className="py-2.5 pl-2 text-right">3-Day SLA %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-main)] font-bold">
                  {active.irResolvers.slice(0, 10).map((ir) => {
                    const solvedPct = getSolvedRate(ir.solved, ir.assigned, ir.solvedRate);
                    return (
                      <tr key={ir.resolver} className="hover:bg-[var(--bg-subtle)]/50">
                        <td className="py-2.5 pr-3 font-extrabold text-[var(--text-main)] truncate max-w-[175px]">
                          {onOpenResolverDrillDown || onSelectAgentIssues ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (onOpenResolverDrillDown) {
                                  onOpenResolverDrillDown(ir.resolver, active.startDateIso, active.endDateIso);
                                } else if (onSelectAgentIssues) {
                                  onSelectAgentIssues(ir.resolver, 'nfcr', active.startDateIso, active.endDateIso, true);
                                }
                              }}
                              className="text-left hover:text-blue-600 dark:hover:text-blue-400 hover:underline truncate max-w-full"
                            >
                              {ir.resolver}
                            </button>
                          ) : (
                            ir.resolver
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[var(--text-main)]">
                          {ir.assigned.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                          {ir.solved.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-red-700 dark:text-red-400 font-extrabold">
                          {ir.pending.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 font-extrabold">
                          {(ir.inProgress ?? 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-purple-700 dark:text-purple-300 font-extrabold">
                          {(ir.hold ?? 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                          {(ir.followUp ?? 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[var(--text-sub)] font-extrabold">
                          {solvedPct.toFixed(1)}%
                        </td>
                        <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 font-extrabold">
                          {ir.slaRate.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
