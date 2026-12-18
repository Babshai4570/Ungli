import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, Calendar, Check, ChevronDown, ChevronRight, Copy, Download, Search } from 'lucide-react';
import { downloadCsv } from '../services/csvExport';
import { mergeDailyCubesToPeriodSummary, type ShiftFilter } from '../utils/cubeAggregator';
import { formatLag } from '../utils/headerMapper';
import type { DatabaseKind, PeriodMode, RunningMonthSummary } from '../types/ops';
import { PeriodToggle } from './PeriodToggle';

export type ReportKind = 'ib_ops' | 'ir_ops' | 'hub_ops' | 'shift_reports';

interface OperationalReportsViewProps {
  kind: ReportKind;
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

export const OperationalReportsView: React.FC<OperationalReportsViewProps> = ({
  kind,
  summary,
  period,
  onChangePeriod,
  selectedMonthScope = 'latest',
  onSelectMonthScope,
  onSelectAgentIssues,
  onOpenResolverDrillDown,
}) => {
  const [copied, setCopied] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDateIso, setSelectedDateIso] = useState<string>('');
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>('All');
  const [expandedPerson, setExpandedPerson] = useState<string | null>(null);
  const [sortCol, setSortCol] = useState<string>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const recentMonths = summary.recentMonths ?? [];
  const supportsShiftFilter = kind === 'ib_ops' || kind === 'ir_ops';
  const effectiveShiftFilter: ShiftFilter = supportsShiftFilter ? shiftFilter : 'All';

  useEffect(() => {
    setSelectedDateIso('');
    setExpandedPerson(null);
  }, [summary.runningMonthKey]);

  useEffect(() => {
    setSearchQuery('');
    setExpandedPerson(null);
    if (kind === 'ib_ops') {
      setSortCol('totalCalls');
      setSortDir('desc');
    } else if (kind === 'ir_ops') {
      setSortCol('assigned');
      setSortDir('desc');
    } else if (kind === 'hub_ops') {
      setSortCol('pending');
      setSortDir('desc');
    } else {
      setSortCol('');
      setSortDir('desc');
    }
  }, [kind]);

  const monthCubes = useMemo(() => {
    const cubes = summary.dailyCubes ?? [];
    if (!summary.runningMonthKey) return cubes;
    return cubes.filter((c) => c.dateIso.startsWith(`${summary.runningMonthKey}-`));
  }, [summary.dailyCubes, summary.runningMonthKey]);

  const availableDates = useMemo(() => {
    return monthCubes
      .map((c) => c.dateIso)
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a));
  }, [monthCubes]);

  const active = useMemo(() => {
    if (selectedDateIso && monthCubes.length > 0) {
      const dateFiltered = monthCubes.filter((c) => c.dateIso === selectedDateIso);
      const res = mergeDailyCubesToPeriodSummary(
        dateFiltered,
        'daily',
        summary.runningMonthKey,
        selectedDateIso,
        effectiveShiftFilter
      );
      return {
        ...res,
        label:
          effectiveShiftFilter !== 'All'
            ? `Selected Date: ${selectedDateIso} · ${effectiveShiftFilter} Shift`
            : `Selected Date: ${selectedDateIso}`,
      };
    }
    return monthCubes.length > 0
      ? mergeDailyCubesToPeriodSummary(
          monthCubes,
          period,
          summary.runningMonthKey,
          summary.latestDateIso,
          effectiveShiftFilter
        )
      : summary.periods[period];
  }, [monthCubes, summary.runningMonthKey, summary.latestDateIso, summary.periods, period, selectedDateIso, effectiveShiftFilter]);

  const effectiveStartDate = selectedDateIso || active.startDateIso || '';
  const effectiveEndDate = selectedDateIso || active.endDateIso || '';

  const agentDailyBreakdownMap = useMemo(() => {
    const map = new Map<
      string,
      Array<{
        dateIso: string;
        calls: number;
        fcr: number;
        nfcr: number;
        nfcrSolved: number;
        nfcrPending: number;
        fcrRate: number;
      }>
    >();
    const cubes = monthCubes.slice().sort((a, b) => b.dateIso.localeCompare(a.dateIso));
    for (const c of cubes) {
      if (effectiveShiftFilter !== 'All') {
        const sb = c.byShift?.[effectiveShiftFilter];
        if (sb) {
          for (const [agNameRaw, src] of Object.entries(sb.agents ?? {})) {
            const agKey = (agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned').toLowerCase();
            let arr = map.get(agKey);
            if (!arr) {
              arr = [];
              map.set(agKey, arr);
            }
            const calls = src.fcr + src.nfcr;
            arr.push({
              dateIso: c.dateIso,
              calls,
              fcr: src.fcr,
              nfcr: src.nfcr,
              nfcrSolved: src.solved,
              nfcrPending: src.pending,
              fcrRate: calls > 0 ? Number(((src.fcr / calls) * 100).toFixed(1)) : 0,
            });
          }
          continue;
        }
        for (const [agNameRaw, src] of Object.entries(c.agents)) {
          const shiftCalls = src.shifts[effectiveShiftFilter] ?? 0;
          if (shiftCalls <= 0) continue;
          const agKey = (agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned').toLowerCase();
          let arr = map.get(agKey);
          if (!arr) {
            arr = [];
            map.set(agKey, arr);
          }
          const tot = Math.max(1, (src.fcr ?? Math.max(0, src.total - src.nfcr)) + src.nfcr);
          const nfcr = Math.min(shiftCalls, Math.round((src.nfcr / tot) * shiftCalls));
          const fcr = Math.max(0, shiftCalls - nfcr);
          arr.push({
            dateIso: c.dateIso,
            calls: shiftCalls,
            fcr,
            nfcr,
            nfcrSolved: 0,
            nfcrPending: 0,
            fcrRate: shiftCalls > 0 ? Number(((fcr / shiftCalls) * 100).toFixed(1)) : 0,
          });
        }
        continue;
      }

      for (const [agNameRaw, src] of Object.entries(c.agents)) {
        const agKey = (agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned').toLowerCase();
        let arr = map.get(agKey);
        if (!arr) {
          arr = [];
          map.set(agKey, arr);
        }
        const fcr = src.general ?? src.fcr ?? Math.max(0, src.total - src.nfcr);
        const nfcr = src.nfcr ?? 0;
        const calls = fcr + nfcr;
        arr.push({
          dateIso: c.dateIso,
          calls,
          fcr,
          nfcr,
          nfcrSolved: src.nfcrSolved ?? 0,
          nfcrPending: src.nfcrPending ?? Math.max(0, nfcr - (src.nfcrSolved ?? 0)),
          fcrRate: calls > 0 ? Number(((fcr / calls) * 100).toFixed(1)) : 0,
        });
      }
    }
    return map;
  }, [monthCubes, effectiveShiftFilter]);

  const resolverDailyBreakdownMap = useMemo(() => {
    const map = new Map<
      string,
      Array<{ dateIso: string; assigned: number; solved: number; pending: number; inProgress: number; hold: number; followUp: number; solvedRate: number; slaRate: number }>
    >();
    const cubes = monthCubes.slice().sort((a, b) => b.dateIso.localeCompare(a.dateIso));
    for (const c of cubes) {
      if (effectiveShiftFilter !== 'All') {
        const sb = c.byShift?.[effectiveShiftFilter];
        if (!sb) continue;
        for (const [irNameRaw, src] of Object.entries(sb.resolvers ?? {})) {
          const irKey = (irNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned').toLowerCase();
          let arr = map.get(irKey);
          if (!arr) {
            arr = [];
            map.set(irKey, arr);
          }
          arr.push({
            dateIso: c.dateIso,
            assigned: src.assigned,
            solved: src.solved,
            pending: src.pending,
            inProgress: src.inProgress ?? 0,
            hold: src.hold ?? 0,
            followUp: src.followUp ?? 0,
            solvedRate: src.assigned > 0 ? Number(((src.solved / src.assigned) * 100).toFixed(1)) : 0,
            slaRate: src.assigned > 0 ? Number(((src.slaMet / src.assigned) * 100).toFixed(1)) : 100,
          });
        }
        continue;
      }

      for (const [irNameRaw, src] of Object.entries(c.resolvers)) {
        const irKey = (irNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned').toLowerCase();
        let arr = map.get(irKey);
        if (!arr) {
          arr = [];
          map.set(irKey, arr);
        }
        arr.push({
          dateIso: c.dateIso,
          assigned: src.assigned,
          solved: src.solved,
          pending: src.pending,
          inProgress: src.inProgress ?? 0,
          hold: src.hold ?? 0,
          followUp: src.followUp ?? 0,
          solvedRate: src.assigned > 0 ? Number(((src.solved / src.assigned) * 100).toFixed(1)) : 0,
          slaRate: src.assigned > 0 ? Number(((src.slaMet / src.assigned) * 100).toFixed(1)) : 100,
        });
      }
    }
    return map;
  }, [monthCubes, effectiveShiftFilter]);

  const toggleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir(col === 'agent' || col === 'resolver' || col === 'hub' ? 'asc' : 'desc');
    }
  };

  const qLower = searchQuery.trim().toLowerCase();

  const sortedIbAgents = useMemo(() => {
    const filtered = qLower
      ? active.ibAgents.filter(
          (r) => r.agent.toLowerCase().includes(qLower) || r.topCallType.toLowerCase().includes(qLower)
        )
      : active.ibAgents.slice();
    const mul = sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      switch (sortCol) {
        case 'agent':
          return a.agent.localeCompare(b.agent) * mul;
        case 'generalQuery':
          return (a.generalQuery - b.generalQuery) * mul;
        case 'complains':
          return (a.complains - b.complains) * mul;
        case 'fcrCount':
          return ((a.fcrCount ?? a.totalCalls - a.nfcrEscalated) - (b.fcrCount ?? b.totalCalls - b.nfcrEscalated)) * mul;
        case 'nfcrEscalated':
          return (a.nfcrEscalated - b.nfcrEscalated) * mul;
        case 'fcrRate':
          return (a.fcrRate - b.fcrRate) * mul;
        default:
          return (a.totalCalls - b.totalCalls) * mul;
      }
    });
    return filtered;
  }, [active.ibAgents, qLower, sortCol, sortDir]);

  const sortedIrResolvers = useMemo(() => {
    const filtered = qLower
      ? active.irResolvers.filter((r) => r.resolver.toLowerCase().includes(qLower))
      : active.irResolvers.slice();
    const mul = sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      switch (sortCol) {
        case 'resolver':
          return a.resolver.localeCompare(b.resolver) * mul;
        case 'solved':
          return (a.solved - b.solved) * mul;
        case 'pending':
          return (a.pending - b.pending) * mul;
        case 'inProgress':
          return ((a.inProgress ?? 0) - (b.inProgress ?? 0)) * mul;
        case 'hold':
          return ((a.hold ?? 0) - (b.hold ?? 0)) * mul;
        case 'followUp':
          return ((a.followUp ?? 0) - (b.followUp ?? 0)) * mul;
        case 'atRisk':
          return ((a.atRisk ?? 0) - (b.atRisk ?? 0)) * mul;
        case 'avgHandoffLagMinutes':
          return (a.avgHandoffLagMinutes - b.avgHandoffLagMinutes) * mul;
        case 'avgFirstActionLagMinutes':
          return ((a.avgFirstActionLagMinutes ?? 0) - (b.avgFirstActionLagMinutes ?? 0)) * mul;
        case 'solvedRate': {
          const sa = a.solvedRate ?? (a.assigned > 0 ? (a.solved / a.assigned) * 100 : 0);
          const sb = b.solvedRate ?? (b.assigned > 0 ? (b.solved / b.assigned) * 100 : 0);
          return (sa - sb) * mul;
        }
        case 'slaMet':
          return (a.slaMet - b.slaMet) * mul;
        case 'slaRate':
          return (a.slaRate - b.slaRate) * mul;
        default:
          return (a.assigned - b.assigned) * mul;
      }
    });
    return filtered;
  }, [active.irResolvers, qLower, sortCol, sortDir]);

  const sortedHubs = useMemo(() => {
    const base = active.hubs.filter((h) => h.totalNfcr > 0);
    const filtered = qLower
      ? base.filter(
          (h) =>
            h.hub.toLowerCase().includes(qLower) ||
            h.division.toLowerCase().includes(qLower) ||
            (h.zone ?? '').toLowerCase().includes(qLower) ||
            h.topComplainType.toLowerCase().includes(qLower)
        )
      : base.slice();
    const mul = sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      const aSolvedPct = a.solvedRate ?? (a.totalNfcr > 0 ? (a.solved / a.totalNfcr) * 100 : 0);
      const bSolvedPct = b.solvedRate ?? (b.totalNfcr > 0 ? (b.solved / b.totalNfcr) * 100 : 0);
      switch (sortCol) {
        case 'hub':
          return a.hub.localeCompare(b.hub) * mul;
        case 'division':
          return a.division.localeCompare(b.division) * mul;
        case 'zone':
          return (a.zone ?? '').localeCompare(b.zone ?? '') * mul;
        case 'totalNfcr':
          return (a.totalNfcr - b.totalNfcr) * mul;
        case 'solved':
          return (a.solved - b.solved) * mul;
        case 'solvedRate':
          return (aSolvedPct - bSolvedPct) * mul;
        case 'slaRate':
          return (a.slaRate - b.slaRate) * mul;
        default:
          return (a.pending - b.pending) * mul;
      }
    });
    return filtered;
  }, [active.hubs, qLower, sortCol, sortDir]);

  const renderSortIcon = (col: string) => {
    if (sortCol !== col) return <ArrowUpDown className="h-3 w-3 opacity-45" />;
    return sortDir === 'asc' ? <ArrowUp className="h-3 w-3 text-blue-600 dark:text-blue-400" /> : <ArrowDown className="h-3 w-3 text-blue-600 dark:text-blue-400" />;
  };

  const titles: Record<ReportKind, { title: string; subtitle: string }> = {
    ib_ops: {
      title: 'IB Operations',
      subtitle: 'Inbound Agent productivity, query vs complaint mix, NFCR escalations, and FCR %',
    },
    ir_ops: {
      title: 'IR Operations',
      subtitle: 'Issue Resolver throughput, solved vs pending backlog, handoff lag, and 3-Day SLA %',
    },
    hub_ops: {
      title: 'Hub Operations',
      subtitle: 'Hub, Division, and Zone/Sector complaint load, resolution progress, and SLA compliance',
    },
    shift_reports: {
      title: 'Shift Reports',
      subtitle: 'Morning / Evening / Night and Date-wise Running Month operational summary',
    },
  };

  const handleExportCsv = () => {
    const prefix = `${kind}_${summary.runningMonthKey}_${period}`;
    if (kind === 'ib_ops') {
      downloadCsv(
        `${prefix}.csv`,
        ['IB Agent', 'Total Calls (FCR+NFCR)', 'FCR (All DB)', 'NFCR Escalated', 'NFCR Solved', 'NFCR Pending', 'FCR %', 'Top Call Type'],
        sortedIbAgents.map((r) => {
          const fcrCnt = r.fcrCount ?? Math.max(0, r.totalCalls - r.nfcrEscalated);
          const solved = r.nfcrSolved ?? 0;
          const pending = r.nfcrPending ?? Math.max(0, r.nfcrEscalated - solved);
          return [
            r.agent,
            fcrCnt + r.nfcrEscalated,
            fcrCnt,
            r.nfcrEscalated,
            solved,
            pending,
            `${r.fcrRate.toFixed(1)}%`,
            r.topCallType,
          ];
        })
      );
    } else if (kind === 'ir_ops') {
      downloadCsv(
        `${prefix}.csv`,
        ['Issue Resolver', 'Assigned', 'Solved', 'Pending', 'In Progress', 'Hold', 'Follow-up', 'At Risk (48-72h)', 'Avg Handoff Lag', 'Avg Work Lag', 'Solved %', 'Within 72h SLA', '3-Day SLA %'],
        sortedIrResolvers.map((r) => {
          const solvedPct = r.solvedRate ?? (r.assigned > 0 ? Number(((r.solved / r.assigned) * 100).toFixed(1)) : 0);
          return [
            r.resolver,
            r.assigned,
            r.solved,
            r.pending,
            r.inProgress ?? 0,
            r.hold ?? 0,
            r.followUp ?? 0,
            r.atRisk ?? 0,
            formatLag(r.avgHandoffLagMinutes),
            formatLag(r.avgFirstActionLagMinutes ?? 0),
            `${solvedPct.toFixed(1)}%`,
            r.slaMet,
            `${r.slaRate.toFixed(1)}%`,
          ];
        })
      );
    } else if (kind === 'hub_ops') {
      downloadCsv(
        `${prefix}.csv`,
        ['Hub', 'Division', 'Zone / Sector', 'Total NFCR', 'Solved', 'Pending', 'Solved %', '3-Day SLA %', 'Top Complain Type'],
        sortedHubs.map((r) => {
          const solvedPct = r.solvedRate ?? (r.totalNfcr > 0 ? Number(((r.solved / r.totalNfcr) * 100).toFixed(1)) : 0);
          return [
            r.hub,
            r.division,
            r.zone ?? '—',
            r.totalNfcr,
            r.solved,
            r.pending,
            `${solvedPct.toFixed(1)}%`,
            `${r.slaRate.toFixed(1)}%`,
            r.topComplainType,
          ];
        })
      );
    } else {
      downloadCsv(
        `${prefix}.csv`,
        ['Date', 'Day', 'Total Calls', 'Morning', 'Evening', 'Night', 'FCR %', 'NFCR', 'Solved', 'Pending', 'Solved %', '3-Day SLA %'],
        active.dates.map((d) => {
          const solvedPct = d.nfcrCount > 0 ? Number(((d.nfcrSolved / d.nfcrCount) * 100).toFixed(1)) : 0;
          return [
            d.dateIso,
            d.dayLabel,
            d.totalCalls,
            d.morningCalls,
            d.eveningCalls,
            d.nightCalls,
            `${d.fcrRate.toFixed(1)}%`,
            d.nfcrCount,
            d.nfcrSolved,
            d.nfcrPending,
            `${solvedPct.toFixed(1)}%`,
            `${d.slaRate.toFixed(1)}%`,
          ];
        })
      );
    }
  };

  const handleCopyReport = () => {
    const solvedTotalPct =
      active.kpi.solvedRate ??
      (active.kpi.nfcrEscalations > 0 ? Number(((active.kpi.nfcrSolved / active.kpi.nfcrEscalations) * 100).toFixed(1)) : 0);
    const header = `${titles[kind].title} — ${summary.runningMonthLabel} [${active.label}]`;
    const kpiLine =
      kind === 'hub_ops'
        ? `Total NFCR: ${active.kpi.nfcrEscalations} | Solved: ${active.kpi.nfcrSolved} (${solvedTotalPct}%) | Pending: ${active.kpi.nfcrPending} | 3-Day SLA: ${active.kpi.slaComplianceRate}% (${active.kpi.slaMetCount} within 72h)`
        : `Inbound: ${active.kpi.totalInboundCalls} | FCR: ${active.kpi.fcrRate}% | NFCR: ${active.kpi.nfcrEscalations} (${active.kpi.nfcrSolved} Solved, ${active.kpi.nfcrPending} Pending · ${solvedTotalPct}% Solved) | 3-Day SLA: ${active.kpi.slaComplianceRate}%`;

    const lines: string[] = [header, kpiLine, ''];

    if (kind === 'ib_ops') {
      lines.push('Agent | Total Calls | FCR (All DB) | NFCR (Solved/Pending) | FCR% | Top Type');
      for (const r of sortedIbAgents.slice(0, 30)) {
        const fcrCnt = r.fcrCount ?? Math.max(0, r.totalCalls - r.nfcrEscalated);
        const solved = r.nfcrSolved ?? 0;
        const pending = r.nfcrPending ?? Math.max(0, r.nfcrEscalated - solved);
        lines.push(
          `${r.agent} | ${fcrCnt + r.nfcrEscalated} | ${fcrCnt} | ${r.nfcrEscalated} (${solved}/${pending}) | ${r.fcrRate}% | ${r.topCallType}`
        );
      }
    } else if (kind === 'ir_ops') {
      lines.push('Resolver | Assigned | Solved | Pending | In Progress | Hold | Follow-up | At Risk | Avg Lag | Work Lag | Solved% | 3-Day SLA%');
      for (const r of sortedIrResolvers.slice(0, 30)) {
        const solvedPct = r.solvedRate ?? (r.assigned > 0 ? Number(((r.solved / r.assigned) * 100).toFixed(1)) : 0);
        lines.push(
          `${r.resolver} | ${r.assigned} | ${r.solved} | ${r.pending} | ${r.inProgress ?? 0} | ${r.hold ?? 0} | ${r.followUp ?? 0} | ${r.atRisk ?? 0} | ${formatLag(r.avgHandoffLagMinutes)} | ${formatLag(r.avgFirstActionLagMinutes ?? 0)} | ${solvedPct}% | ${r.slaRate}%`
        );
      }
    } else if (kind === 'hub_ops') {
      lines.push('Hub | Division | Zone/Sector | Total NFCR | Solved | Pending | Solved% | 3-Day SLA% | Top Complain');
      for (const r of sortedHubs.slice(0, 30)) {
        const solvedPct = r.solvedRate ?? (r.totalNfcr > 0 ? Number(((r.solved / r.totalNfcr) * 100).toFixed(1)) : 0);
        lines.push(
          `${r.hub} | ${r.division} | ${r.zone || '—'} | ${r.totalNfcr} | ${r.solved} | ${r.pending} | ${solvedPct}% | ${r.slaRate}% | ${r.topComplainType}`
        );
      }
    } else {
      lines.push('Shift | Total Calls | FCR | NFCR | FCR%');
      for (const s of active.shifts) {
        const fcrCalls = Math.max(0, s.totalCalls - s.nfcrEscalated);
        lines.push(`${s.shift} | ${s.totalCalls} | ${fcrCalls} | ${s.nfcrEscalated} | ${s.fcrRate}%`);
      }
      lines.push('', 'Date | Total | Morning | Evening | Night | FCR% | NFCR | Solved% | 3-Day SLA%');
      for (const d of active.dates) {
        const dSolvedPct = d.nfcrCount > 0 ? Number(((d.nfcrSolved / d.nfcrCount) * 100).toFixed(1)) : 0;
        lines.push(
          `${d.dateIso} | ${d.totalCalls} | ${d.morningCalls} | ${d.eveningCalls} | ${d.nightCalls} | ${d.fcrRate}% | ${d.nfcrCount} | ${dSolvedPct}% | ${d.slaRate}%`
        );
      }
    }

    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="space-y-5">
      {/* Header + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">{titles[kind].title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>{titles[kind].subtitle}</span>
            <span aria-hidden="true">·</span>
            <span className="font-extrabold text-[var(--text-main)]">{summary.runningMonthLabel}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
          <PeriodToggle
            period={period}
            onChange={(p) => {
              setSelectedDateIso('');
              onChangePeriod(p);
            }}
            periodLabel={active.label}
          />
          {supportsShiftFilter && (
            <div
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-1"
              role="group"
              aria-label="Filter by shift"
            >
              {(['All', 'Morning', 'Evening', 'Night'] as const).map((sh) => {
                const isSelected = shiftFilter === sh;
                return (
                  <button
                    key={sh}
                    type="button"
                    onClick={() => setShiftFilter(sh)}
                    className={`rounded px-2.5 py-1 text-xs sm:text-sm font-bold transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-[#00b96b] text-white'
                        : 'text-[var(--text-sub)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    {sh === 'All' ? 'All Shifts' : sh}
                  </button>
                );
              })}
            </div>
          )}
          {availableDates.length > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3 py-2">
              <Calendar className="h-4 w-4 text-[var(--text-muted)]" />
              <select
                value={selectedDateIso}
                onChange={(e) => setSelectedDateIso(e.target.value)}
                aria-label="Filter report by specific date"
                className="bg-transparent text-sm font-bold text-[var(--text-main)] focus:outline-none"
              >
                <option value="" className="bg-[var(--bg-surface)] text-[var(--text-main)]">
                  All {period.toUpperCase()} Dates
                </option>
                {availableDates.map((d) => (
                  <option key={d} value={d} className="bg-[var(--bg-surface)] text-[var(--text-main)]">
                    Date: {d}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="button"
            onClick={handleCopyReport}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
          >
            {copied ? (
              <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            {copied ? 'Copied' : 'Copy Report'}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-extrabold text-white hover:bg-blue-500 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            CSV Export
          </button>
        </div>
      </div>

      {/* Period Summary Strip */}
      {kind === 'hub_ops' ? (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">Total NFCR Escalations</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
              {active.kpi.nfcrEscalations.toLocaleString()}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">NFCR Solved</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {active.kpi.nfcrSolved.toLocaleString()}
              <span className="ml-1.5 text-[13px] font-bold text-[var(--text-muted)]">
                ({(active.kpi.solvedRate ?? (active.kpi.nfcrEscalations > 0 ? Number(((active.kpi.nfcrSolved / active.kpi.nfcrEscalations) * 100).toFixed(1)) : 0)).toFixed(1)}%)
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">NFCR Pending</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-red-700 dark:text-red-400 tabular-nums">
              {active.kpi.nfcrPending.toLocaleString()}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">3-Day SLA Compliance</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
              {active.kpi.slaComplianceRate.toFixed(1)}%
              <span className="ml-1.5 text-[13px] font-bold text-[var(--text-muted)]">
                ({active.kpi.slaMetCount.toLocaleString()} within 72h)
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className={`grid grid-cols-2 gap-3.5 ${kind === 'ir_ops' ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">Inbound Calls</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-[var(--text-main)] tabular-nums">
              {active.kpi.totalInboundCalls.toLocaleString()}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">FCR Rate</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {active.kpi.fcrRate.toFixed(1)}%
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">NFCR Solved / Pending</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-[var(--text-main)] tabular-nums">
              <span className="text-emerald-700 dark:text-emerald-400">{active.kpi.nfcrSolved}</span>
              <span className="text-[var(--text-muted)]"> / </span>
              <span className="text-red-700 dark:text-red-400">{active.kpi.nfcrPending}</span>
              <span className="ml-1.5 text-[13px] font-bold text-[var(--text-muted)]">
                ({(active.kpi.solvedRate ?? (active.kpi.nfcrEscalations > 0 ? Number(((active.kpi.nfcrSolved / active.kpi.nfcrEscalations) * 100).toFixed(1)) : 0)).toFixed(1)}% Solved)
              </span>
            </div>
          </div>
          {kind === 'ir_ops' && (
            <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
              <div className="text-sm font-extrabold text-[var(--text-sub)]">NFCR Hold</div>
              <div className="mt-1.5 font-mono text-3xl font-extrabold text-purple-700 dark:text-purple-300 tabular-nums">
                {(active.kpi.nfcrHold ?? 0).toLocaleString()}
              </div>
            </div>
          )}
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
            <div className="text-sm font-extrabold text-[var(--text-sub)]">3-Day SLA Compliance</div>
            <div className="mt-1.5 font-mono text-3xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
              {active.kpi.slaComplianceRate.toFixed(1)}%
              <span className="ml-1.5 text-[13px] font-bold text-[var(--text-muted)]">
                ({active.kpi.slaMetCount.toLocaleString()} within 72h)
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Primary Report Matrix */}
      <div className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-main)] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              {kind === 'ib_ops' && `Inbound Agent Productivity Matrix (${sortedIbAgents.length})`}
              {kind === 'ir_ops' && `Issue Resolver Performance & SLA Matrix (${sortedIrResolvers.length})`}
              {kind === 'hub_ops' && `Hub, Division & Zone/Sector Escalation Matrix (${sortedHubs.length})`}
              {kind === 'shift_reports' && 'Shift-Wise Breakdown (Morning / Evening / Night)'}
            </h2>
          </div>

          {kind !== 'shift_reports' && (
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  kind === 'ib_ops'
                    ? 'Search IB agent or call type...'
                    : kind === 'ir_ops'
                      ? 'Search Issue Resolver...'
                      : 'Search Hub or Division...'
                }
                className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-sm font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}
        </div>
        <div className="overflow-x-auto">
          {kind === 'ib_ops' && (
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('agent')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      IB Agent {renderSortIcon('agent')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('totalCalls')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Total Calls {renderSortIcon('totalCalls')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('fcrCount')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      FCR (All DB) {renderSortIcon('fcrCount')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('nfcrEscalated')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      NFCR Escalated {renderSortIcon('nfcrEscalated')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('fcrRate')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      FCR % {renderSortIcon('fcrRate')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5">Top Call Type</th>
                  {onSelectAgentIssues && <th className="px-4 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {sortedIbAgents.length === 0 ? (
                  <tr>
                    <td colSpan={onSelectAgentIssues ? 7 : 6} className="px-4 py-10 text-center text-[var(--text-muted)]">
                      No Inbound Agent records for {active.label}.
                    </td>
                  </tr>
                ) : (
                  sortedIbAgents.map((r) => {
                    const fcrCnt = r.fcrCount ?? Math.max(0, r.totalCalls - r.nfcrEscalated);
                    const totalCombined = fcrCnt + r.nfcrEscalated;
                    const solvedCnt = r.nfcrSolved ?? 0;
                    const pendingCnt = r.nfcrPending ?? Math.max(0, r.nfcrEscalated - solvedCnt);
                    const isExpanded = expandedPerson === `ib::${r.agent}`;
                    const dailyRows =
                      agentDailyBreakdownMap.get(r.agent.trim().replace(/\s+/g, ' ').toLowerCase()) ?? [];
                    return (
                      <React.Fragment key={r.agent}>
                        <tr className="hover:bg-[var(--bg-subtle)]/60">
                          <td className="px-4 py-3 font-extrabold text-[var(--text-main)]">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setExpandedPerson(isExpanded ? null : `ib::${r.agent}`)}
                                className="inline-flex items-center gap-1.5 text-left hover:text-blue-600 dark:hover:text-blue-400"
                                title="Toggle Date-Wise Breakdown for this IB Agent"
                              >
                                {isExpanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                                <span>{r.agent}</span>
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-main)]">
                            {totalCombined.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                            {fcrCnt.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            <div className="text-amber-700 dark:text-amber-300 font-extrabold">
                              {r.nfcrEscalated.toLocaleString()}
                            </div>
                            <div className="text-xs font-bold text-[var(--text-muted)]">
                              <span className="text-emerald-700 dark:text-emerald-400">{solvedCnt}S</span>
                              {' / '}
                              <span className="text-red-700 dark:text-red-400">{pendingCnt}P</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-emerald-700 dark:text-emerald-400">
                            {r.fcrRate.toFixed(1)}%
                          </td>
                          <td className="px-4 py-3 font-semibold text-[var(--text-sub)]">{r.topCallType}</td>
                          {onSelectAgentIssues && (
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSelectAgentIssues(
                                      r.agent,
                                      'all',
                                      effectiveStartDate || undefined,
                                      effectiveEndDate || undefined,
                                      false
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-extrabold text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                                  title="Inspect agent rows in All Database (FCR)"
                                >
                                  <ArrowUpRight className="h-3.5 w-3.5" />
                                  All DB
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSelectAgentIssues(
                                      r.agent,
                                      'nfcr',
                                      effectiveStartDate || undefined,
                                      effectiveEndDate || undefined,
                                      false
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 text-xs font-extrabold text-amber-800 dark:text-amber-300 transition-colors hover:bg-amber-500/25 whitespace-nowrap shrink-0"
                                  title="Inspect agent escalations in NFCR Database"
                                >
                                  <ArrowUpRight className="h-3.5 w-3.5" />
                                  NFCR
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                        {isExpanded && (
                          <tr className="bg-[var(--bg-subtle)]/50">
                            <td colSpan={onSelectAgentIssues ? 7 : 6} className="px-6 py-3.5">
                              <div className="mb-2 text-[13px] font-extrabold text-[var(--text-sub)]">
                                Date-Wise Breakdown for {r.agent} ({summary.runningMonthLabel})
                              </div>
                              {dailyRows.length === 0 ? (
                                <div className="text-[13px] font-bold text-[var(--text-muted)]">No daily cubes available.</div>
                              ) : (
                                <div className="overflow-x-auto rounded border border-[var(--border-main)] bg-[var(--bg-surface)]">
                                  <table className="w-full text-left text-[13.5px]">
                                    <thead>
                                      <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-xs font-extrabold text-[var(--text-sub)]">
                                        <th className="px-3 py-2">Date</th>
                                        <th className="px-3 py-2 text-right">Total Calls</th>
                                        <th className="px-3 py-2 text-right">FCR (All DB)</th>
                                        <th className="px-3 py-2 text-right">NFCR (S / P)</th>
                                        <th className="px-3 py-2 text-right">FCR %</th>
                                        {onSelectAgentIssues && <th className="px-3 py-2 text-right">Inspect Day</th>}
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--border-main)] font-bold">
                                      {dailyRows.map((d) => (
                                        <tr key={d.dateIso}>
                                          <td className="px-3 py-2 font-mono font-extrabold text-[var(--text-main)]">{d.dateIso}</td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums">{d.calls.toLocaleString()}</td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                            {d.fcr.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                                            {d.nfcr.toLocaleString()}
                                            <span className="ml-1 text-xs font-bold text-[var(--text-muted)]">
                                              ({d.nfcrSolved}S/{d.nfcrPending}P)
                                            </span>
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums font-extrabold text-emerald-700 dark:text-emerald-400">
                                            {d.fcrRate.toFixed(1)}%
                                          </td>
                                          {onSelectAgentIssues && (
                                            <td className="px-3 py-2 text-right whitespace-nowrap">
                                              <div className="inline-flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    onSelectAgentIssues(r.agent, 'all', d.dateIso, d.dateIso, false)
                                                  }
                                                  className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-blue-500"
                                                >
                                                  All DB
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    onSelectAgentIssues(r.agent, 'nfcr', d.dateIso, d.dateIso, false)
                                                  }
                                                  className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-xs font-extrabold text-amber-800 dark:text-amber-300 hover:bg-amber-500/25"
                                                >
                                                  NFCR
                                                </button>
                                              </div>
                                            </td>
                                          )}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {kind === 'ir_ops' && (
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('resolver')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Issue Resolver {renderSortIcon('resolver')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('assigned')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Assigned {renderSortIcon('assigned')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('solved')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Solved {renderSortIcon('solved')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('pending')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Pending {renderSortIcon('pending')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('inProgress')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      In Progress {renderSortIcon('inProgress')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('hold')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Hold {renderSortIcon('hold')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('followUp')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Follow-up {renderSortIcon('followUp')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('atRisk')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      At Risk {renderSortIcon('atRisk')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('avgHandoffLagMinutes')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Avg Handoff Lag {renderSortIcon('avgHandoffLagMinutes')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('avgFirstActionLagMinutes')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Avg Work Lag {renderSortIcon('avgFirstActionLagMinutes')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('solvedRate')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Solved % {renderSortIcon('solvedRate')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('slaMet')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Within 72h {renderSortIcon('slaMet')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('slaRate')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      3-Day SLA % {renderSortIcon('slaRate')}
                    </button>
                  </th>
                  {(onOpenResolverDrillDown || onSelectAgentIssues) && (
                    <th className="px-4 py-2.5 text-right">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {sortedIrResolvers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={onOpenResolverDrillDown || onSelectAgentIssues ? 14 : 13}
                      className="px-4 py-10 text-center text-[var(--text-muted)]"
                    >
                      No Issue Resolver records for {active.label}.
                    </td>
                  </tr>
                ) : (
                  sortedIrResolvers.map((r) => {
                    const isExpanded = expandedPerson === `ir::${r.resolver}`;
                    const dailyRows =
                      resolverDailyBreakdownMap.get(r.resolver.trim().replace(/\s+/g, ' ').toLowerCase()) ?? [];
                    const solvedPct = r.solvedRate ?? (r.assigned > 0 ? Number(((r.solved / r.assigned) * 100).toFixed(1)) : 0);
                    const hasAction = Boolean(onOpenResolverDrillDown || onSelectAgentIssues);
                    return (
                      <React.Fragment key={r.resolver}>
                        <tr className="hover:bg-[var(--bg-subtle)]/60">
                          <td className="px-4 py-3 font-extrabold text-[var(--text-main)]">
                            <button
                              type="button"
                              onClick={() => setExpandedPerson(isExpanded ? null : `ir::${r.resolver}`)}
                              className="inline-flex items-center gap-1.5 text-left hover:text-blue-600 dark:hover:text-blue-400"
                              title="Toggle Date-Wise Breakdown for this Issue Resolver"
                            >
                              {isExpanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                              <span>{r.resolver}</span>
                            </button>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-main)]">
                            {r.assigned.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                            {r.solved.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-red-700 dark:text-red-400 font-extrabold">
                            {r.pending.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 font-extrabold">
                            {(r.inProgress ?? 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-purple-700 dark:text-purple-300 font-extrabold">
                            {(r.hold ?? 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                            {(r.followUp ?? 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                            {(r.atRisk ?? 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-sub)]">
                            {formatLag(r.avgHandoffLagMinutes)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-sub)]">
                            {formatLag(r.avgFirstActionLagMinutes ?? 0)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-[var(--text-sub)]">
                            {solvedPct.toFixed(1)}%
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-sub)]">
                            {r.slaMet.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-blue-700 dark:text-blue-400">
                            {r.slaRate.toFixed(1)}%
                          </td>
                          {hasAction && (
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (onOpenResolverDrillDown) {
                                    onOpenResolverDrillDown(r.resolver, effectiveStartDate, effectiveEndDate);
                                  } else if (onSelectAgentIssues) {
                                    onSelectAgentIssues(
                                      r.resolver,
                                      'nfcr',
                                      effectiveStartDate || undefined,
                                      effectiveEndDate || undefined,
                                      true
                                    );
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-extrabold text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                                title={`Inspect ${r.resolver} assigned tickets (${effectiveStartDate || active.label})`}
                              >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                                View
                              </button>
                            </td>
                          )}
                        </tr>
                        {isExpanded && (
                          <tr className="bg-[var(--bg-subtle)]/50">
                            <td colSpan={hasAction ? 14 : 13} className="px-6 py-3.5">
                              <div className="mb-2 text-[13px] font-extrabold text-[var(--text-sub)]">
                                Date-Wise Breakdown for {r.resolver} ({summary.runningMonthLabel}{effectiveShiftFilter !== 'All' ? ` · ${effectiveShiftFilter} Shift` : ''})
                              </div>
                              {dailyRows.length === 0 ? (
                                <div className="text-[13px] font-bold text-[var(--text-muted)]">No daily cubes available.</div>
                              ) : (
                                <div className="overflow-x-auto rounded border border-[var(--border-main)] bg-[var(--bg-surface)]">
                                  <table className="w-full text-left text-[13.5px]">
                                    <thead>
                                      <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-xs font-extrabold text-[var(--text-sub)]">
                                        <th className="px-3 py-2">Date</th>
                                        <th className="px-3 py-2 text-right">Assigned</th>
                                        <th className="px-3 py-2 text-right">Solved</th>
                                        <th className="px-3 py-2 text-right">Pending</th>
                                        <th className="px-3 py-2 text-right">In Progress</th>
                                        <th className="px-3 py-2 text-right">Hold</th>
                                        <th className="px-3 py-2 text-right">Follow-up</th>
                                        <th className="px-3 py-2 text-right">Solved %</th>
                                        <th className="px-3 py-2 text-right">3-Day SLA %</th>
                                        {hasAction && <th className="px-3 py-2 text-right">Inspect Day</th>}
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--border-main)] font-bold">
                                      {dailyRows.map((d) => (
                                        <tr key={d.dateIso}>
                                          <td className="px-3 py-2 font-mono font-extrabold text-[var(--text-main)]">{d.dateIso}</td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums">{d.assigned.toLocaleString()}</td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                                            {d.solved.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-red-700 dark:text-red-400 font-extrabold">
                                            {d.pending.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 font-extrabold">
                                            {d.inProgress.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-purple-700 dark:text-purple-300 font-extrabold">
                                            {d.hold.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                                            {d.followUp.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums font-extrabold text-[var(--text-sub)]">
                                            {d.solvedRate.toFixed(1)}%
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono tabular-nums font-extrabold text-blue-700 dark:text-blue-400">
                                            {d.slaRate.toFixed(1)}%
                                          </td>
                                          {hasAction && (
                                            <td className="px-3 py-2 text-right">
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  if (onOpenResolverDrillDown) {
                                                    onOpenResolverDrillDown(r.resolver, d.dateIso, d.dateIso);
                                                  } else if (onSelectAgentIssues) {
                                                    onSelectAgentIssues(r.resolver, 'nfcr', d.dateIso, d.dateIso, true);
                                                  }
                                                }}
                                                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-blue-500"
                                              >
                                                Open Rows
                                              </button>
                                            </td>
                                          )}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {kind === 'hub_ops' && (
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('hub')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Hub {renderSortIcon('hub')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('division')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Division {renderSortIcon('division')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('zone')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Zone / Sector {renderSortIcon('zone')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('totalNfcr')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Total NFCR {renderSortIcon('totalNfcr')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('solved')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Solved {renderSortIcon('solved')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('pending')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Pending {renderSortIcon('pending')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('solvedRate')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      Solved % {renderSortIcon('solvedRate')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => toggleSort('slaRate')} className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-main)]">
                      3-Day SLA % {renderSortIcon('slaRate')}
                    </button>
                  </th>
                  <th className="px-4 py-2.5">Top Complain Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {sortedHubs.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-[var(--text-muted)]">
                      No Hub NFCR operations records for {active.label}.
                    </td>
                  </tr>
                ) : (
                  sortedHubs.map((h) => {
                    const solvedPct = h.solvedRate ?? (h.totalNfcr > 0 ? Number(((h.solved / h.totalNfcr) * 100).toFixed(1)) : 0);
                    return (
                      <tr key={`${h.hub}-${h.division}-${h.zone ?? ''}`} className="hover:bg-[var(--bg-subtle)]/60">
                        <td className="px-4 py-3 font-extrabold text-[var(--text-main)]">{h.hub}</td>
                        <td className="px-4 py-3 font-semibold text-[var(--text-sub)]">{h.division}</td>
                        <td className="px-4 py-3 font-semibold text-[var(--text-sub)]">{h.zone || '—'}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                          {h.totalNfcr.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                          {h.solved.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-red-700 dark:text-red-400 font-extrabold">
                          {h.pending.toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-[var(--text-sub)]">
                          {solvedPct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-blue-700 dark:text-blue-400">
                          {h.slaRate.toFixed(1)}%
                        </td>
                        <td className="px-4 py-3 font-semibold text-[var(--text-sub)]">{h.topComplainType}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {kind === 'shift_reports' && (
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-4 py-2.5">Shift (GMT+6 Dhaka)</th>
                  <th className="px-4 py-2.5 text-right">Inbound (FCR+NFCR)</th>
                  <th className="px-4 py-2.5 text-right">FCR Calls</th>
                  <th className="px-4 py-2.5 text-right">NFCR Escalated</th>
                  <th className="px-4 py-2.5 text-right">FCR %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {active.shifts.map((s) => {
                  const fcrCalls = Math.max(0, s.totalCalls - s.nfcrEscalated);
                  const band =
                    s.shift === 'Morning'
                      ? '7:00 AM – 2:59 PM'
                      : s.shift === 'Evening'
                        ? '3:00 PM – 10:59 PM'
                        : s.shift === 'Night'
                          ? '11:00 PM – 6:59 AM'
                          : '';
                  return (
                    <tr key={s.shift} className="hover:bg-[var(--bg-subtle)]/60">
                      <td className="px-4 py-3 font-extrabold text-[var(--text-main)]">
                        <span>{s.shift}</span>
                        {band && (
                          <span className="ml-2 text-xs font-bold text-[var(--text-muted)]">{band}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--text-main)]">
                        {s.totalCalls.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fcrCalls.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                        {s.nfcrEscalated.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-extrabold text-emerald-700 dark:text-emerald-400">
                        {s.fcrRate.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Shared Shift-Wise & Date-Wise Summary Sections across ALL 4 Reports */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        {kind !== 'shift_reports' && (
          <div className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)]">
            <div className="border-b border-[var(--border-main)] px-4 py-3">
              <h3 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
                Shift-Wise Summary
              </h3>
            </div>
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-3 py-2.5">Shift</th>
                  <th className="px-3 py-2.5 text-right">Calls</th>
                  <th className="px-3 py-2.5 text-right">NFCR</th>
                  <th className="px-3 py-2.5 text-right">FCR %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {active.shifts.map((s) => {
                  const band =
                    s.shift === 'Morning' ? '7–3' : s.shift === 'Evening' ? '3–11' : s.shift === 'Night' ? '11–7' : '';
                  return (
                    <tr key={s.shift}>
                      <td className="px-3 py-2.5 font-extrabold text-[var(--text-main)]">
                        {s.shift}
                        {band && <span className="ml-1 text-xs font-bold text-[var(--text-muted)]">({band})</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)]">
                        {s.totalCalls.toLocaleString()}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                        {s.nfcrEscalated.toLocaleString()}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                        {s.fcrRate.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div
          className={`overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] ${
            kind === 'shift_reports' ? 'xl:col-span-3' : 'xl:col-span-2'
          }`}
        >
          <div className="border-b border-[var(--border-main)] px-4 py-3">
            <h3 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Date-Wise Summary ({summary.runningMonthLabel})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[15px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-3 py-2.5">Date</th>
                  <th className="px-3 py-2.5 text-right">Total</th>
                  <th className="px-3 py-2.5 text-right">Morning</th>
                  <th className="px-3 py-2.5 text-right">Evening</th>
                  <th className="px-3 py-2.5 text-right">Night</th>
                  <th className="px-3 py-2.5 text-right">FCR %</th>
                  <th className="px-3 py-2.5 text-right">NFCR</th>
                  <th className="px-3 py-2.5 text-right">Solved / Pend</th>
                  <th className="px-3 py-2.5 text-right">Solved %</th>
                  <th className="px-3 py-2.5 text-right">3-Day SLA %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {active.dates.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      No date-wise activity in this period.
                    </td>
                  </tr>
                ) : (
                  active.dates.map((d) => {
                    const dSolvedPct = d.nfcrCount > 0 ? Number(((d.nfcrSolved / d.nfcrCount) * 100).toFixed(1)) : 0;
                    return (
                      <tr key={d.dateIso} className="hover:bg-[var(--bg-subtle)]/60">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-extrabold text-[var(--text-main)] tabular-nums">
                          {d.dateIso} <span className="text-[var(--text-muted)]">({d.dayLabel})</span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-main)]">
                          {d.totalCalls.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)]">
                          {d.morningCalls.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)]">
                          {d.eveningCalls.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)]">
                          {d.nightCalls.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-extrabold">
                          {d.fcrRate.toFixed(1)}%
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300 font-extrabold">
                          {d.nfcrCount.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)]">
                          {d.nfcrSolved} / {d.nfcrPending}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-sub)] font-extrabold">
                          {dSolvedPct.toFixed(1)}%
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-700 dark:text-blue-400 font-extrabold">
                          {d.slaRate.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
