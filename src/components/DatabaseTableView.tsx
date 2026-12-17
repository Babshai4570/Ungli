import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Database, Filter, RotateCcw, Search } from 'lucide-react';
import { serverGetDbPage } from '../services/serverSyncClient';
import { formatMonthLabel } from '../utils/datePeriod';
import type { AllDbRecord, DatabaseKind, DatabasePageResult, NfcrRecord } from '../types/ops';

interface DatabaseTableViewProps {
  db: DatabaseKind;
  availableMonths: string[];
  availableHubs: string[];
  dataVersion: number;
  prefillFilter?: {
    query: string;
    agent?: string;
    resolver?: string;
    monthKey?: string;
    dateIso?: string;
    startDate?: string;
    endDate?: string;
    nonce: number;
  } | null;
  onSelectParcel: (
    cid: string,
    fallbackRecord?: AllDbRecord | NfcrRecord,
    rowsList?: Array<AllDbRecord | NfcrRecord>,
    index?: number
  ) => void;
}

export const DatabaseTableView: React.FC<DatabaseTableViewProps> = ({
  db,
  availableMonths,
  availableHubs,
  dataVersion,
  prefillFilter,
  onSelectParcel,
}) => {
  const [page, setPage] = useState(1);
  const [monthKey, setMonthKey] = useState('');
  const [hub, setHub] = useState('');
  const [status, setStatus] = useState('');
  const [dateIso, setDateIso] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [resolverFilter, setResolverFilter] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DatabasePageResult<AllDbRecord | NfcrRecord>>({
    rows: [],
    totalFiltered: 0,
    page: 1,
    pageSize: 50,
    totalPages: 1,
  });

  useEffect(() => {
    setPage(1);
    setStatus('');
  }, [db]);

  useEffect(() => {
    if (!prefillFilter) return;
    setAgentFilter(prefillFilter.agent ?? '');
    setResolverFilter(prefillFilter.resolver ?? '');
    setSearchFilter(prefillFilter.agent || prefillFilter.resolver ? '' : prefillFilter.query);
    if (prefillFilter.monthKey !== undefined) {
      setMonthKey(prefillFilter.monthKey);
    }
    setHub('');
    setStatus('');
    const nextStart = prefillFilter.startDate ?? prefillFilter.dateIso ?? '';
    const nextEnd = prefillFilter.endDate ?? prefillFilter.dateIso ?? '';
    setDateIso('');
    setStartDate(nextStart);
    setEndDate(nextEnd);
    setPage(1);
  }, [prefillFilter]);

  const fetchPage = useCallback(async () => {
    setLoading(true);
    const reqPayload = {
      db,
      page,
      pageSize: 50,
      monthKey: monthKey || undefined,
      hub: hub || undefined,
      status: status || undefined,
      dateIso: dateIso || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      agent: agentFilter || undefined,
      resolver: resolverFilter || undefined,
      searchFilter: searchFilter || undefined,
    };
    try {
      const remote = await serverGetDbPage(reqPayload);
      if (remote) {
        setResult(remote);
      }
    } catch (err) {
      console.error('Database pagination error:', err);
    } finally {
      setLoading(false);
    }
  }, [db, page, monthKey, hub, status, dateIso, startDate, endDate, agentFilter, resolverFilter, searchFilter]);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchPage();
    }, 60);
    return () => clearTimeout(t);
  }, [fetchPage, dataVersion]);

  const resetFilters = () => {
    setMonthKey('');
    setHub('');
    setStatus('');
    setDateIso('');
    setStartDate('');
    setEndDate('');
    setAgentFilter('');
    setResolverFilter('');
    setSearchFilter('');
    setPage(1);
  };

  const title = db === 'all' ? 'All Database' : 'NFCR Database';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">{title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>4-Month Rolling Server PostgreSQL Database</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums font-extrabold text-[var(--text-main)]">
              {result.totalFiltered.toLocaleString()} Matching Rows
            </span>
            {agentFilter && (
              <>
                <span aria-hidden="true">·</span>
                <span className="rounded border border-blue-500/40 bg-blue-500/15 px-2.5 py-0.5 text-xs font-extrabold text-blue-700 dark:text-blue-300">
                  Agent: {agentFilter}
                </span>
              </>
            )}
            {resolverFilter && (
              <>
                <span aria-hidden="true">·</span>
                <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
                  Resolver: {resolverFilter}
                </span>
              </>
            )}
            {(startDate || endDate || dateIso) && (
              <>
                <span aria-hidden="true">·</span>
                <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-xs font-extrabold text-emerald-700 dark:text-emerald-300">
                  Date: {dateIso || (startDate && endDate ? (startDate === endDate ? startDate : `${startDate} → ${endDate}`) : startDate || endDate)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>50 rows/page server pagination</span>
          </div>
        </div>
      </div>

      {/* Quick Filters */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-3.5">
        <div className="flex items-center gap-1.5 text-[15px] font-extrabold text-[var(--text-sub)] pr-1">
          <Filter className="h-4 w-4" />
          <span>Filters</span>
        </div>

        <select
          value={monthKey}
          onChange={(e) => {
            setMonthKey(e.target.value);
            setPage(1);
          }}
          className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-1.5 text-sm font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
        >
          <option value="">All 4 Months</option>
          {availableMonths.map((m) => (
            <option key={m} value={m}>
              {formatMonthLabel(m)}
            </option>
          ))}
        </select>

        <select
          value={hub}
          onChange={(e) => {
            setHub(e.target.value);
            setPage(1);
          }}
          className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-1.5 text-sm font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
        >
          <option value="">All Hubs</option>
          {availableHubs.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>

        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-1.5 text-sm font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
        >
          <option value="">All Statuses</option>
          {db === 'all' ? (
            <>
              <option value="FCR">FCR (No Escalation)</option>
              <option value="Escalated">NFCR Escalated</option>
            </>
          ) : (
            <>
              <option value="Unassigned">Unassigned</option>
              <option value="Pending">Pending</option>
              <option value="In Progress">In Progress</option>
              <option value="Hold">Hold</option>
              <option value="Follow-up">Follow-up</option>
              <option value="Escalated">Escalated</option>
              <option value="AT_RISK_48_72H">SLA At Risk (48h–72h)</option>
              <option value="Solved">Solved</option>
            </>
          )}
        </select>

        {db === 'nfcr' && (
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setStatus((prev) => (prev === 'Hold' ? '' : 'Hold'));
                setPage(1);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-extrabold transition-colors whitespace-nowrap ${
                status === 'Hold'
                  ? 'border-purple-600 bg-purple-600 text-white'
                  : 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)] hover:border-purple-500/60 hover:text-[var(--text-main)]'
              }`}
            >
              Hold
            </button>
            <button
              type="button"
              onClick={() => {
                setStatus((prev) => (prev === 'Follow-up' ? '' : 'Follow-up'));
                setPage(1);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-extrabold transition-colors whitespace-nowrap ${
                status === 'Follow-up'
                  ? 'border-amber-600 bg-amber-600 text-white'
                  : 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)] hover:border-amber-500/60 hover:text-[var(--text-main)]'
              }`}
            >
              Follow-up
            </button>
            <button
              type="button"
              onClick={() => {
                setStatus((prev) => (prev === 'AT_RISK_48_72H' ? '' : 'AT_RISK_48_72H'));
                setPage(1);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-extrabold transition-colors whitespace-nowrap ${
                status === 'AT_RISK_48_72H'
                  ? 'border-amber-600 bg-amber-600 text-white'
                  : 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)] hover:border-amber-500/60 hover:text-[var(--text-main)]'
              }`}
            >
              SLA At Risk (48h–72h)
            </button>
          </div>
        )}

        <div className="inline-flex items-center gap-1.5">
          <input
            type="date"
            aria-label="Start Date"
            title="From Date (GMT+6)"
            value={startDate || dateIso}
            onChange={(e) => {
              setDateIso('');
              setStartDate(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs sm:text-sm font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
          />
          <span className="text-xs font-bold text-[var(--text-muted)]">→</span>
          <input
            type="date"
            aria-label="End Date"
            title="To Date (GMT+6)"
            value={endDate || dateIso}
            onChange={(e) => {
              setDateIso('');
              setEndDate(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs sm:text-sm font-bold text-[var(--text-main)] focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchFilter}
            onChange={(e) => {
              setSearchFilter(e.target.value);
              setPage(1);
            }}
            placeholder="Filter CID, Phone, MID, Agent..."
            className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] py-1.5 pl-9 pr-3 text-sm font-semibold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
          />
        </div>

        {(monthKey || hub || status || dateIso || startDate || endDate || agentFilter || resolverFilter || searchFilter) && (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 py-1.5 text-sm font-bold text-[var(--text-main)] hover:opacity-85"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        )}
      </div>

      {/* Data Grid */}
      <div className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          {db === 'all' ? (
            <table className="w-full border-collapse text-left text-[14.5px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="whitespace-nowrap px-3 py-3">Date / Time</th>
                  <th className="whitespace-nowrap px-3 py-3">CID</th>
                  <th className="whitespace-nowrap px-3 py-3">Merchant ID</th>
                  <th className="whitespace-nowrap px-3 py-3">Caller Number</th>
                  <th className="whitespace-nowrap px-3 py-3">IB Agent</th>
                  <th className="whitespace-nowrap px-3 py-3">Query / Call Type</th>
                  <th className="whitespace-nowrap px-3 py-3">Complain Type</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {loading && result.rows.length === 0 ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={8} className="px-3 py-3">
                        <div className="h-4 animate-pulse rounded bg-[var(--bg-subtle)]" />
                      </td>
                    </tr>
                  ))
                ) : result.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-14 text-center">
                      <Database className="mx-auto mb-2 h-6 w-6 text-[var(--text-muted)]" />
                      <div className="text-lg font-extrabold text-[var(--text-main)]">No records in All Database</div>
                      <div className="mt-1 text-sm font-bold text-[var(--text-muted)]">
                        {monthKey || hub || status || dateIso || startDate || endDate || agentFilter || resolverFilter || searchFilter
                          ? 'Try adjusting or resetting your active filters.'
                          : 'Waiting for Admin/Supervisor Google Sheet sync or local backup import.'}
                      </div>
                    </td>
                  </tr>
                ) : (
                  (result.rows as AllDbRecord[]).map((r, idx) => (
                    <tr
                      key={r.id}
                      onClick={() => onSelectParcel(r.cid || '', r, result.rows, idx)}
                      className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]/70"
                    >
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[var(--text-sub)] tabular-nums">
                        {r.dateTime || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono cid-glow">
                        {r.cid || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono mid-glow">
                        {r.merchantId || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[var(--text-sub)]">
                        {r.callerNumber || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-extrabold text-[var(--text-main)]">{r.ibAgent}</td>
                      <td className="whitespace-nowrap px-3 py-3 font-semibold text-[var(--text-sub)]">
                        {r.queryType && r.queryType !== '—' ? r.queryType : r.callType || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        {r.complainType || (r.nfcrEscalated ? (
                          <span className="inline-block rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
                            Escalated
                          </span>
                        ) : (
                          '—'
                        ))}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        <button
                          type="button"
                          title="Open Full Details"
                          aria-label={`Open Details ${r.cid || r.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectParcel(r.cid || '', r, result.rows, idx);
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                        >
                          <ArrowUpRight className="h-3.5 w-3.5" />
                          View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full border-collapse text-left text-[14.5px]">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="whitespace-nowrap px-3 py-3">Date / Time</th>
                  <th className="whitespace-nowrap px-3 py-3">CID</th>
                  <th className="whitespace-nowrap px-3 py-3">Merchant ID</th>
                  <th className="whitespace-nowrap px-3 py-3">Caller Number</th>
                  <th className="whitespace-nowrap px-3 py-3">IB Agent</th>
                  <th className="whitespace-nowrap px-3 py-3">Complain Type</th>
                  <th className="whitespace-nowrap px-3 py-3">Issue Taken By</th>
                  <th className="whitespace-nowrap px-3 py-3">Status / SLA</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {loading && result.rows.length === 0 ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={9} className="px-3 py-3">
                        <div className="h-4 animate-pulse rounded bg-[var(--bg-subtle)]" />
                      </td>
                    </tr>
                  ))
                ) : result.rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-6 py-14 text-center">
                      <Database className="mx-auto mb-2 h-6 w-6 text-[var(--text-muted)]" />
                      <div className="text-lg font-extrabold text-[var(--text-main)]">No records in NFCR Database</div>
                      <div className="mt-1 text-sm font-bold text-[var(--text-muted)]">
                        {monthKey || hub || status || dateIso || startDate || endDate || agentFilter || resolverFilter || searchFilter
                          ? 'Try adjusting or resetting your active filters.'
                          : 'Waiting for Admin/Supervisor Google Sheet sync or local backup import.'}
                      </div>
                    </td>
                  </tr>
                ) : (
                  (result.rows as NfcrRecord[]).map((n, idx) => {
                    const effStatus = n.effectiveStatus || n.currentStatus || 'Pending';
                    const low = effStatus.toLowerCase();
                    const isSolved = low === 'solved';
                    const isHold = low === 'hold' || low.includes('on hold');
                    const isFollowUp = low.includes('follow');
                    const isProg = low.includes('progress');
                    const isUnassigned = low.includes('unassign');
                    const badgeClass = isSolved
                      ? 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15'
                      : isHold
                        ? 'border-purple-500/45 bg-purple-500/15 text-purple-800 dark:text-purple-300'
                        : isFollowUp
                          ? 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : isProg
                            ? 'border-blue-500/45 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                            : isUnassigned
                              ? 'border-slate-500/45 bg-slate-500/15 text-slate-700 dark:text-slate-300'
                              : 'border-red-500/45 bg-red-500/15 text-red-700 dark:text-red-300';
                    const isAtRisk = !isSolved && n.slaBucket === 'AT_RISK_48_72H';
                    const isBreached = !isSolved && (n.slaBucket === 'BREACHED_72H' || !n.slaCompliant);
                    const isOverdueFollowUp =
                      !isSolved && Boolean(n.followUpAt) && (n.followUpAt ?? 0) < Date.now();
                    return (
                      <tr
                        key={n.id}
                        onClick={() => onSelectParcel(n.cid || '', n, result.rows, idx)}
                        className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]/70"
                      >
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[var(--text-sub)] tabular-nums">
                          {n.callDateTime || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono cid-glow">
                          {n.cid || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono mid-glow">
                          {n.merchantId || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[var(--text-sub)]">
                          {n.callerNumber || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-extrabold text-[var(--text-main)]">
                          {n.ibAgent}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-semibold text-[var(--text-sub)]">
                          {n.complainType || 'Unspecified'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-extrabold text-[var(--text-main)]">
                          {n.issueResolver}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <div className="inline-flex flex-wrap items-center gap-1">
                            <span className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-extrabold ${badgeClass}`}>
                              {effStatus}
                            </span>
                            {isOverdueFollowUp && (
                              <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] font-extrabold text-amber-800 dark:text-amber-300">
                                Overdue
                              </span>
                            )}
                            {isAtRisk && !isBreached && (
                              <span className="rounded border border-amber-500/45 bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] font-bold text-amber-800 dark:text-amber-300">
                                48–72h
                              </span>
                            )}
                            {isBreached && (
                              <span className="rounded border border-red-500/45 bg-red-500/12 px-1.5 py-0.5 text-[10.5px] font-bold text-red-700 dark:text-red-300">
                                &gt;72h
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right">
                          <button
                            type="button"
                            title="Open Full Details"
                            aria-label={`Open Details ${n.cid || n.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectParcel(n.cid || '', n, result.rows, idx);
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                            View
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-3 text-sm font-extrabold text-[var(--text-sub)]">
          <div className="font-mono tabular-nums">
            Page {result.page} of {result.totalPages} ({result.totalFiltered.toLocaleString()} records)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-main)] hover:opacity-85 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
              Prev
            </button>
            <button
              type="button"
              disabled={page >= result.totalPages || loading}
              onClick={() => setPage((p) => Math.min(result.totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-main)] hover:opacity-85 disabled:opacity-40"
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
