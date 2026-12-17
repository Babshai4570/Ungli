import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  ExternalLink,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { downloadCsv } from '../services/csvExport';
import { serverGetResolverTickets } from '../services/serverSyncClient';
import { formatLag } from '../utils/headerMapper';
import type {
  NfcrRecord,
  ResolverTicketsResult,
  ResolverTicketStatusTab,
} from '../types/ops';

interface ResolverDrillDownModalProps {
  resolver: string | null;
  startDate: string;
  endDate: string;
  monthKey: string;
  periodLabel: string;
  dataVersion?: number;
  onClose: () => void;
  onOpenInFullNfcrDb: (
    resolver: string,
    startDate: string,
    endDate: string,
    monthKey: string
  ) => void;
  onSelectParcel?: (cid: string, rec?: NfcrRecord, list?: NfcrRecord[], index?: number) => void;
}

const PAGE_SIZE = 100;

export const ResolverDrillDownModal: React.FC<ResolverDrillDownModalProps> = ({
  resolver,
  startDate,
  endDate,
  monthKey,
  periodLabel,
  dataVersion = 0,
  onClose,
  onOpenInFullNfcrDb,
  onSelectParcel,
}) => {
  const [statusTab, setStatusTab] = useState<ResolverTicketStatusTab>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ResolverTicketsResult | null>(null);
  const [copiedCid, setCopiedCid] = useState<string | null>(null);

  // Reset modal controls when target resolver or date window changes
  useEffect(() => {
    if (!resolver) return;
    setStatusTab('all');
    setSearchInput('');
    setDebouncedQuery('');
    setPage(1);
    setError(null);
  }, [resolver, startDate, endDate, monthKey]);

  // Debounce quick search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 160);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Escape key close
  useEffect(() => {
    if (!resolver) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resolver, onClose]);

  const loadTickets = useCallback(async () => {
    if (!resolver) return;
    setLoading(true);
    setError(null);
    try {
      const res = await serverGetResolverTickets({
        resolver,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        monthKey: monthKey || undefined,
        statusTab,
        q: debouncedQuery || undefined,
        page,
        pageSize: PAGE_SIZE,
      });
      if (!res) {
        setError('Unable to load resolver tickets from server.');
      } else {
        setData(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch resolver tickets');
    } finally {
      setLoading(false);
    }
  }, [resolver, startDate, endDate, monthKey, statusTab, debouncedQuery, page]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets, dataVersion]);

  const dateWindowLabel = useMemo(() => {
    if (startDate && endDate) {
      return startDate === endDate ? startDate : `${startDate} → ${endDate}`;
    }
    return startDate || endDate || periodLabel || 'Active Window';
  }, [startDate, endDate, periodLabel]);

  const handleCopyCid = (e: React.MouseEvent, cid: string) => {
    e.stopPropagation();
    if (!cid || cid === '—') return;
    navigator.clipboard
      .writeText(cid)
      .then(() => {
        setCopiedCid(cid);
        setTimeout(() => {
          setCopiedCid((prev) => (prev === cid ? null : prev));
        }, 1400);
      })
      .catch(() => undefined);
  };

  const handleExportCsv = async () => {
    if (!resolver) return;
    let exportRows = data?.rows ?? [];
    // If more rows exist beyond current page, fetch up to 1000 matching rows for complete export
    if (data && data.totalFiltered > exportRows.length && data.totalPages > 1) {
      const allPagesRows: NfcrRecord[] = [];
      const maxPages = Math.min(data.totalPages, 15);
      for (let p = 1; p <= maxPages; p++) {
        const res = await serverGetResolverTickets({
          resolver,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          monthKey: monthKey || undefined,
          statusTab,
          q: debouncedQuery || undefined,
          page: p,
          pageSize: PAGE_SIZE,
        });
        if (!res || res.rows.length === 0) break;
        allPagesRows.push(...res.rows);
      }
      if (allPagesRows.length > 0) {
        exportRows = allPagesRows;
      }
    }

    const safeName = resolver.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const rangeTag = startDate && endDate ? `${startDate}_${endDate}` : monthKey || 'window';
    downloadCsv(
      `resolver_${safeName}_${statusTab}_${rangeTag}.csv`,
      [
        'CID',
        'Call Time',
        'Handoff / Assign Time',
        'Merchant ID',
        'Phone',
        'IB Agent',
        'Issue Resolver',
        'Complaint Category',
        'Status',
        '3-Day SLA',
        'Handoff Lag',
        'Work Lag',
        'Solve Time',
        'Hub',
      ],
      exportRows.map((row) => {
        const effStatus = row.effectiveStatus || row.currentStatus || 'Pending';
        const slaLabel =
          row.slaBucket === 'SOLVED'
            ? 'Solved (Within SLA)'
            : row.slaBucket === 'AT_RISK_48_72H'
              ? 'At Risk (48h-72h)'
              : row.slaCompliant
                ? 'Within 72h'
                : 'SLA Breached (>72h)';
        return [
          row.cid || '',
          row.callDateTime || row.dateIso || '',
          row.liveAssignTime || '',
          row.merchantId || '',
          row.callerNumber || '',
          row.ibAgent || '',
          row.issueResolver || resolver,
          row.complainType || row.category || '',
          effStatus,
          slaLabel,
          row.handoffLagLabel || '—',
          row.firstActionLagLabel || '—',
          row.solveTime || (effStatus === 'Solved' ? row.liveAssignTime || '' : ''),
          row.hub || '',
        ];
      })
    );
  };

  if (!resolver) return null;

  const summary = data?.summary ?? {
    assigned: 0,
    solved: 0,
    pending: 0,
    inProgress: 0,
    hold: 0,
    followUp: 0,
    atRisk: 0,
    slaMet: 0,
    slaBreached: 0,
    solvedRate: 0,
    slaRate: 100,
    avgHandoffLagMinutes: 0,
    avgFirstActionLagMinutes: 0,
  };

  const tabCounts = data?.tabCounts ?? {
    all: 0,
    solved: 0,
    pending: 0,
    inProgress: 0,
    hold: 0,
    followUp: 0,
    atRisk: 0,
    slaBreached: 0,
  };

  const tabs: Array<{ key: ResolverTicketStatusTab; label: string; count: number }> = [
    { key: 'all', label: 'All Assigned', count: tabCounts.all },
    { key: 'solved', label: 'Solved', count: tabCounts.solved },
    { key: 'pending', label: 'Pending', count: tabCounts.pending },
    { key: 'inProgress', label: 'In Progress', count: tabCounts.inProgress },
    { key: 'hold', label: 'Hold', count: tabCounts.hold ?? 0 },
    { key: 'followUp', label: 'Follow-up', count: tabCounts.followUp ?? 0 },
    { key: 'atRisk', label: 'SLA At Risk (48h–72h)', count: tabCounts.atRisk ?? 0 },
    { key: 'slaBreached', label: 'SLA Breached', count: tabCounts.slaBreached },
  ];

  const renderStatusBadge = (row: NfcrRecord & { slaBreached?: boolean }) => {
    const st = (row.effectiveStatus || row.currentStatus || 'Pending').trim();
    const stLow = st.toLowerCase();
    const isSolved = stLow === 'solved';
    const isHold = stLow === 'hold' || stLow.includes('on hold');
    const isFollowUp = stLow.includes('follow');
    const isProg = stLow.includes('progress');
    const isUnassigned = stLow.includes('unassign');
    const badgeClass = isSolved
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
      : isHold
        ? 'border-purple-500/45 bg-purple-500/15 text-purple-800 dark:text-purple-300'
        : isFollowUp
          ? 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300'
          : isProg
            ? 'border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300'
            : isUnassigned
              ? 'border-slate-500/40 bg-slate-500/15 text-slate-700 dark:text-slate-300'
              : 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300';

    const isAtRisk = !isSolved && row.slaBucket === 'AT_RISK_48_72H';
    const isBreached = !isSolved && (row.slaBreached || row.slaBucket === 'BREACHED_72H' || !row.slaCompliant);
    const isOverdueFollowUp =
      !isSolved && Boolean(row.followUpAt) && (row.followUpAt ?? 0) < Date.now();

    return (
      <div className="inline-flex flex-col items-start gap-1">
        <span className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-bold ${badgeClass}`}>
          {st}
        </span>
        {isOverdueFollowUp && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-800 dark:text-amber-300">
            Follow-up Overdue
          </span>
        )}
        {isAtRisk && !isBreached && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
            <Clock className="h-2.5 w-2.5" />
            At Risk 48–72h
          </span>
        )}
        {isBreached && (
          <span className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300">
            <AlertTriangle className="h-2.5 w-2.5" />
            SLA &gt;72h
          </span>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-5 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="resolver-modal-title"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--border-main)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-main)] bg-[var(--bg-subtle)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-500/40 bg-blue-500/15 text-blue-600 dark:text-blue-400">
                <UserCheck className="h-4 w-4" />
              </div>
              <h2
                id="resolver-modal-title"
                className="truncate text-xl font-extrabold tracking-tight text-[var(--text-main)]"
              >
                {resolver}
              </h2>
              <span className="rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-0.5 font-mono text-xs font-extrabold text-blue-700 dark:text-blue-300 tabular-nums">
                {dateWindowLabel}
              </span>
              {periodLabel && (
                <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-xs font-bold text-[var(--text-sub)]">
                  {periodLabel}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm font-bold text-[var(--text-muted)]">
              Issue Resolver NFCR Escalation Drill-Down · Strictly scoped to normalized resolver &amp; active date bounds
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenInFullNfcrDb(resolver, startDate, endDate, monthKey)}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[13px] font-extrabold text-[var(--text-main)] transition-colors hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400"
            >
              <Database className="h-3.5 w-3.5" />
              Open in Full NFCR DB
              <ExternalLink className="h-3 w-3 opacity-75" />
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={loading || (data?.rows.length ?? 0) === 0}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-[13px] font-extrabold text-white transition-colors hover:bg-blue-500 disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" />
              CSV Export
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-sub)] transition-colors hover:text-[var(--text-main)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Top Summary KPI Cards */}
        <div className="grid grid-cols-2 gap-2 border-b border-[var(--border-main)] bg-[var(--bg-surface)] px-5 py-3 sm:grid-cols-5">
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Total Assigned</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-[var(--text-main)] tabular-nums">
              {summary.assigned.toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Solved</div>
            <div className="mt-0.5 flex items-baseline gap-1 font-mono tabular-nums">
              <span className="text-xl font-extrabold text-emerald-700 dark:text-emerald-400">
                {summary.solved.toLocaleString()}
              </span>
              <span className="text-xs font-extrabold text-emerald-700/80 dark:text-emerald-400/80">
                ({summary.solvedRate.toFixed(0)}%)
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Pending</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-red-700 dark:text-red-400 tabular-nums">
              {summary.pending.toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">In Progress</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
              {summary.inProgress.toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Hold</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-purple-700 dark:text-purple-300 tabular-nums">
              {(summary.hold ?? 0).toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Follow-up</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
              {(summary.followUp ?? 0).toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">At Risk (48–72h)</div>
            <div className="mt-0.5 font-mono text-xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
              {(summary.atRisk ?? 0).toLocaleString()}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Handoff Lag</div>
            <div className="mt-0.5 flex items-center gap-1 font-mono text-xl font-extrabold text-[var(--text-main)] tabular-nums">
              <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              {formatLag(summary.avgHandoffLagMinutes)}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">Work Lag</div>
            <div className="mt-0.5 flex items-center gap-1 font-mono text-xl font-extrabold text-[var(--text-main)] tabular-nums">
              <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              {formatLag(summary.avgFirstActionLagMinutes ?? 0)}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]/70 px-3 py-2">
            <div className="text-xs font-extrabold text-[var(--text-muted)]">3-Day SLA Met</div>
            <div className="mt-0.5 flex items-baseline gap-1 font-mono tabular-nums">
              <span className="text-xl font-extrabold text-[#00b96b]">
                {summary.slaRate.toFixed(1)}%
              </span>
              <span className="text-[11px] font-bold text-[var(--text-muted)]">
                ({summary.slaMet}/{summary.assigned})
              </span>
            </div>
          </div>
        </div>

        {/* Status Filter Tabs + Quick Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-main)] bg-[var(--bg-subtle)]/50 px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map((t) => {
              const activeTab = statusTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setStatusTab(t.key);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs sm:text-[13px] font-extrabold transition-colors ${
                    activeTab
                      ? t.key === 'slaBreached'
                        ? 'border-red-600 bg-red-600 text-white'
                        : t.key === 'hold'
                          ? 'border-purple-600 bg-purple-600 text-white'
                          : t.key === 'atRisk' || t.key === 'followUp'
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-[#00b96b] bg-[#00b96b] text-white'
                      : 'border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-sub)] hover:text-[var(--text-main)]'
                  }`}
                >
                  <span>{t.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                      activeTab
                        ? 'bg-white/20 text-white'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-main)]'
                    }`}
                  >
                    {t.count.toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search CID, Phone, MID, Complaint..."
              className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] py-1.5 pl-8 pr-7 text-sm font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label="Clear modal search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Ticket Table */}
        <div className="flex-1 overflow-auto">
          {error ? (
            <div className="px-6 py-14 text-center text-[15px] font-bold text-red-600 dark:text-red-400">
              {error}
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-xs font-extrabold uppercase tracking-wide text-[var(--text-sub)]">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3">CID</th>
                  <th className="whitespace-nowrap px-3 py-3">Call / Handoff Time</th>
                  <th className="whitespace-nowrap px-3 py-3">Merchant ID &amp; Phone</th>
                  <th className="whitespace-nowrap px-3 py-3">Complaint Category / Driver</th>
                  <th className="whitespace-nowrap px-3 py-3">Status Badge</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Handoff Lag</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Work Lag</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right">Resolution / Solve Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {loading && !data ? (
                  Array.from({ length: 8 }).map((_, idx) => (
                    <tr key={idx}>
                      <td colSpan={8} className="px-4 py-3">
                        <div className="h-4 animate-pulse rounded bg-[var(--bg-subtle)]" />
                      </td>
                    </tr>
                  ))
                ) : !data || data.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-14 text-center text-sm font-semibold text-[var(--text-muted)]">
                      No tickets match {statusTab === 'all' ? 'this window' : `the "${statusTab}" filter`} for {resolver}.
                    </td>
                  </tr>
                ) : (
                  data.rows.map((row, rowIdx) => {
                    const isCopied = copiedCid === row.cid && Boolean(row.cid);
                    const effStatus = row.effectiveStatus || row.currentStatus;
                    const solveDisplay =
                      row.solveTime && row.solveTime.trim()
                        ? row.solveTime
                        : effStatus === 'Solved' && row.liveAssignTime
                          ? row.liveAssignTime
                          : '—';
                    return (
                      <tr
                        key={row.id}
                        className="transition-colors hover:bg-[var(--bg-subtle)]/65"
                      >
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => handleCopyCid(e, row.cid)}
                              title={row.cid ? `Click to copy CID ${row.cid}` : 'Missing CID'}
                              className="inline-flex items-center gap-1.5 rounded border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono text-xs cid-glow hover:border-sky-500 hover:bg-sky-500/20"
                            >
                              <span>{row.cid || '—'}</span>
                              {row.cid && (
                                isCopied ? (
                                  <Check className="h-3 w-3 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3 opacity-70" />
                                )
                              )}
                            </button>
                            {onSelectParcel && row.cid && (
                              <button
                                type="button"
                                onClick={() => onSelectParcel(row.cid, row, data.rows, rowIdx)}
                                title={`Inspect parcel ${row.cid}`}
                                className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] p-1 text-[var(--text-muted)] hover:border-[#00b96b]/60 hover:text-[#00b96b]"
                              >
                                <ArrowUpRight className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[13.5px] tabular-nums">
                          <div className="font-extrabold text-[var(--text-main)]">
                            {row.callDateTime || row.dateIso || '—'}
                          </div>
                          {row.liveAssignTime && (
                            <div className="text-xs font-semibold text-[var(--text-muted)]">
                              Handoff: {row.liveAssignTime}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[13.5px] tabular-nums">
                          <div className="mid-glow">
                            MID: {row.merchantId || '—'}
                          </div>
                          <div className="text-xs font-bold text-[var(--text-sub)]">
                            {row.callerNumber || '—'}
                          </div>
                        </td>
                        <td className="max-w-[260px] px-3 py-2.5 text-[14px]">
                          <div className="truncate font-extrabold text-[var(--text-main)]" title={row.complainType || 'Unspecified'}>
                            {row.complainType || 'Unspecified'}
                          </div>
                          {(row.category || row.hub) && (
                            <div className="truncate text-xs font-semibold text-[var(--text-muted)]">
                              {[row.category, row.hub].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          {renderStatusBadge(row)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13.5px] font-extrabold tabular-nums text-[var(--text-sub)]">
                          {row.handoffLagLabel || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13.5px] font-extrabold tabular-nums text-[var(--text-sub)]">
                          {row.firstActionLagLabel || '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[13.5px] font-bold tabular-nums text-[var(--text-sub)]">
                          {solveDisplay}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-main)] bg-[var(--bg-subtle)] px-5 py-3 text-sm font-extrabold text-[var(--text-sub)]">
          <div className="font-mono tabular-nums">
            Page {data?.page ?? 1} of {data?.totalPages ?? 1} · {(data?.totalFiltered ?? 0).toLocaleString()} matching ticket(s) (100/page)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-main)] hover:opacity-85 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
              Prev
            </button>
            <button
              type="button"
              disabled={!data || page >= data.totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-main)] hover:opacity-85 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
