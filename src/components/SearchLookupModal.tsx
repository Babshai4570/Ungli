import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  FileSpreadsheet,
  History,
  Search,
  X,
} from 'lucide-react';
import { serverSearchParcels } from '../services/serverSyncClient';
import type {
  AllDbRecord,
  DatabaseKind,
  NfcrRecord,
  ParcelSearchCard,
  SearchMode,
  SearchResultPayload,
  SearchSources,
} from '../types/ops';

interface SearchLookupModalProps {
  open: boolean;
  initialQuery?: string;
  initialMode?: SearchMode;
  onClose: () => void;
  onSelectParcel: (cid: string, fallbackRecord?: AllDbRecord | NfcrRecord) => void;
  onOpenInDb?: (dbKind: DatabaseKind, query: string) => void;
}

type ResultTab = 'consignments' | 'fcr' | 'nfcr' | 'hold';

const RECENT_KEY = 'terminal_recent_searches_v1';

const MODE_OPTIONS: Array<{ id: SearchMode; label: string }> = [
  { id: 'universal', label: 'All Fields' },
  { id: 'cid', label: 'CID' },
  { id: 'phone', label: 'Phone' },
  { id: 'merchant', label: 'Merchant ID' },
  { id: 'hub', label: 'Hub' },
  { id: 'agent', label: 'Agent / IR' },
];

function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as string[]).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(q: string): string[] {
  const clean = q.trim();
  if (!clean) return loadRecentSearches();
  const prev = loadRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase());
  const next = [clean, ...prev].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const firstTok = query
    .trim()
    .split(/[\s,;\n]+/)
    .find(Boolean);
  if (!firstTok || !text) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(firstTok.toLowerCase());
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-[#00b96b]/25 px-0.5 font-semibold text-emerald-900 dark:text-emerald-200">
        {text.slice(idx, idx + firstTok.length)}
      </mark>
      {text.slice(idx + firstTok.length)}
    </>
  );
}

function priorityStyle(status: ParcelSearchCard['priorityStatus'] | string): string {
  switch (status) {
    case 'Pending':
    case 'Escalated':
      return 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300';
    case 'In Progress':
      return 'border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300';
    case 'Hold':
      return 'border-purple-500/45 bg-purple-500/15 text-purple-800 dark:text-purple-300';
    case 'Follow Up':
    case 'Follow-up':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300';
    case 'Unassigned':
      return 'border-slate-500/40 bg-slate-500/15 text-slate-700 dark:text-slate-300';
    case 'Solved':
      return 'border-[#00b96b]/40 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]';
    default:
      return 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)]';
  }
}

function isValidCid(cid?: string): boolean {
  const v = String(cid ?? '').trim().toUpperCase();
  return Boolean(
    v &&
      v !== 'N/A' &&
      v !== 'NA' &&
      v !== '-' &&
      v !== '—' &&
      v !== 'NONE' &&
      v !== 'NULL' &&
      !v.startsWith('NO-CID')
  );
}

export const SearchLookupModal: React.FC<SearchLookupModalProps> = ({
  open,
  initialQuery = '',
  initialMode = 'universal',
  onClose,
  onSelectParcel,
  onOpenInDb,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [mode, setMode] = useState<SearchMode>(initialMode);
  const [sources, setSources] = useState<SearchSources>({ allDb: true, nfcr: true });
  const [activeTab, setActiveTab] = useState<ResultTab>('consignments');
  const [results, setResults] = useState<SearchResultPayload | null>(null);
  const [searching, setSearching] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecentSearches);
  const [expandedCids, setExpandedCids] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20);
      if (initialQuery) setQuery(initialQuery);
      if (initialMode) setMode(initialMode);
    }
  }, [open, initialQuery, initialMode]);

  useEffect(() => {
    if (!open) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  // 200ms debounced Server PostgreSQL indexed search with request-ID cancellation
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed || (!sources.allDb && !sources.nfcr)) {
      setResults(null);
      setSearching(false);
      return;
    }

    const reqId = ++requestIdRef.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const serverRes = await serverSearchParcels({
          query: trimmed,
          mode,
          sources,
          requestId: reqId,
        });
        if (reqId !== requestIdRef.current) return;
        if (serverRes) {
          setResults(serverRes);
        }
      } catch (err) {
        if (reqId === requestIdRef.current) {
          console.error('Search failed:', err);
        }
      } finally {
        if (reqId === requestIdRef.current) {
          setSearching(false);
        }
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [query, mode, sources, open]);

  if (!open) return null;

  const handleCopy = async (key: string, value: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!value || value === '—') return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      // Clipboard fallback ignored safely
    }
  };

  const handleOpenParcel = (cid: string, fallbackRecord?: AllDbRecord | NfcrRecord) => {
    const valid = isValidCid(cid);
    const searchLabel = query || (valid ? cid : fallbackRecord?.callerNumber || fallbackRecord?.merchantId || '');
    if (searchLabel) setRecent(saveRecentSearch(searchLabel));
    onSelectParcel(valid ? cid : 'N/A', fallbackRecord);
  };

  const handleOpenCard = (p: ParcelSearchCard) => {
    const matchedNfcr = nfcrHits.find((n) => p.rowId && n.id === p.rowId) ?? (p.hasValidCid !== false && isValidCid(p.cid) ? nfcrHits.find((n) => n.cid.toUpperCase() === p.cid.toUpperCase()) : undefined);
    const matchedAll = allHits.find((a) => p.rowId && a.id === p.rowId) ?? (p.hasValidCid !== false && isValidCid(p.cid) ? allHits.find((a) => a.cid.toUpperCase() === p.cid.toUpperCase()) : undefined);
    const matched = matchedNfcr ?? matchedAll;
    if (matched) {
      handleOpenParcel(p.cid, matched);
      return;
    }
    if (p.hasValidCid === false || !isValidCid(p.cid)) {
      const ev = p.previewEvents?.[0];
      const synthId = p.rowId || ev?.id || `search_${p.latestTimestamp}`;
      if (p.classification === 'NFCR' || p.nfcrCount > 0) {
        const fbNfcr: NfcrRecord = {
          id: synthId,
          monthKey: '',
          rowIndex: 0,
          rowHash: synthId,
          dateIso: '',
          callDateTime: ev?.dateTime || p.latestDateTime || '—',
          timestamp: p.latestTimestamp,
          cid: 'N/A',
          merchantId: p.merchantId || '—',
          callerNumber: p.callerNumber || '—',
          ibAgent: p.ibAgent || ev?.ibAgent || 'Unassigned',
          issueResolver: ev?.issueResolver || 'Unassigned',
          complainType: ev?.complainType || ev?.complainOrCallType || 'Complaint',
          hub: p.hub || '—',
          division: ev?.division || '—',
          currentStatus: p.priorityStatus,
          effectiveStatus: ev?.effectiveStatus ?? (p.priorityStatus === 'FCR' ? 'Pending' : p.priorityStatus),
          feedbackCallStatus: ev?.feedbackCallStatus || '—',
          liveAssignTime: ev?.liveAssignTime || '—',
          assignTimestamp: null,
          handoffLagMinutes: null,
          handoffLagLabel: ev?.handoffLagLabel || '—',
          slaStatus: (ev?.slaStatus as NfcrRecord['slaStatus']) || 'In Progress',
          slaCompliant: true,
          irRemarks: ev?.irRemarks || '',
          ibComments: ev?.ibComments || '',
          shift: ev?.shift || 'Morning',
        };
        handleOpenParcel('N/A', fbNfcr);
        return;
      }
      const fbAll: AllDbRecord = {
        id: synthId,
        monthKey: '',
        rowIndex: 0,
        rowHash: synthId,
        dateIso: '',
        dateTime: ev?.dateTime || p.latestDateTime || '—',
        timestamp: p.latestTimestamp,
        cid: 'N/A',
        merchantId: p.merchantId || '—',
        callerNumber: p.callerNumber || '—',
        ibAgent: p.ibAgent || ev?.ibAgent || 'Unassigned',
        callType: ev?.complainOrCallType || 'General Query',
        queryType: ev?.queryType || 'FCR',
        complainType: ev?.complainType || '',
        hub: p.hub || '—',
        nfcrEscalated: false,
        nfcrEscalatedRaw: '',
        irRemarks: '',
        ibComments: ev?.ibComments || '',
        shift: ev?.shift || 'Morning',
      };
      handleOpenParcel('N/A', fbAll);
      return;
    }
    handleOpenParcel(p.cid);
  };

  const handleClearRecent = () => {
    localStorage.removeItem(RECENT_KEY);
    setRecent([]);
  };

  const toggleSource = (key: keyof SearchSources) => {
    setSources((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.allDb && !next.nfcr) {
        return prev;
      }
      return next;
    });
  };

  const togglePreview = (key: string) => {
    setExpandedCids((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allHits: AllDbRecord[] = results?.allHits ?? [];
  const nfcrHits: NfcrRecord[] = results?.nfcrHits ?? [];
  const holdHits = nfcrHits.filter((record) => {
    const st = (record.effectiveStatus || record.currentStatus).trim().toLowerCase();
    return st === 'hold' || st.includes('on hold');
  });
  const visibleNfcrHits = activeTab === 'hold' ? holdHits : nfcrHits;
  const parcels: ParcelSearchCard[] = results?.parcels ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 p-4 pt-8 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[var(--border-main)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-3 border-b border-[var(--border-main)] px-4 py-3.5">
          <Search className="h-5 w-5 shrink-0 text-[#00b96b] dark:text-[#00b96b]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && parcels.length > 0 && activeTab === 'consignments') {
                handleOpenCard(parcels[0]);
              }
            }}
            placeholder="Search CID, Phone, Merchant ID, Hub, Agent / IR (comma or space separated across 4M)..."
            className="w-full bg-transparent text-lg font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-main)]"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <span className="hidden sm:inline-block rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-xs font-bold text-[var(--text-sub)]">
            ESC
          </span>
        </div>

        {/* Mode Selector & Database Source Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-main)] bg-[var(--bg-subtle)]/60 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMode(opt.id)}
                className={`whitespace-nowrap shrink-0 rounded-md border px-3 py-1 text-[13px] font-bold transition-colors ${
                  mode === opt.id
                    ? 'border-[#00b96b] bg-[#00b96b] text-white dark:bg-[#00b96b] dark:text-[#0a0c0b]'
                    : 'border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => toggleSource('allDb')}
              className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-[13px] font-bold transition-colors ${
                sources.allDb
                  ? 'border-[#00b96b]/50 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]'
                  : 'border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
              }`}
            >
              <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded border border-current">
                {sources.allDb && <Check className="h-2.5 w-2.5" />}
              </span>
              All Database
            </button>

            <button
              type="button"
              onClick={() => toggleSource('nfcr')}
              className={`whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-[13px] font-bold transition-colors ${
                sources.nfcr
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                  : 'border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
              }`}
            >
              <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded border border-current">
                {sources.nfcr && <Check className="h-2.5 w-2.5" />}
              </span>
              NFCR Database
            </button>
          </div>
        </div>

        {/* Status / Split Result Tabs + Direct DB Drill-down */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-2 text-[13px] font-bold text-[var(--text-sub)]">
          <div className="flex flex-wrap items-center gap-2">
            {results ? (
              <>
                <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('consignments')}
                    className={`whitespace-nowrap shrink-0 rounded px-3 py-1 text-[13px] font-extrabold transition-colors tabular-nums ${
                      activeTab === 'consignments'
                        ? 'bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    Consignments ({results.totalMatchedParcels})
                  </button>
                  {sources.allDb && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('fcr')}
                      className={`whitespace-nowrap shrink-0 rounded px-3 py-1 text-[13px] font-extrabold transition-colors tabular-nums ${
                        activeTab === 'fcr'
                          ? 'bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      FCR Calls ({allHits.length})
                    </button>
                  )}
                  {sources.nfcr && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('nfcr')}
                      className={`whitespace-nowrap shrink-0 rounded px-3 py-1 text-[13px] font-extrabold transition-colors tabular-nums ${
                        activeTab === 'nfcr'
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      NFCR Escalations ({nfcrHits.length})
                    </button>
                  )}
                  {sources.nfcr && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('hold')}
                      className={`whitespace-nowrap shrink-0 rounded px-3 py-1 text-[13px] font-extrabold transition-colors tabular-nums ${
                        activeTab === 'hold'
                          ? 'bg-purple-500/15 text-purple-800 dark:text-purple-300'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      Hold ({holdHits.length})
                    </button>
                  )}
                </div>
                <span className="text-[var(--text-muted)] tabular-nums">
                  {results.totalMatchedRecords} Records · Field: {results.detectedType}
                </span>
              </>
            ) : (
              <span>4-Month Server PostgreSQL Index · Instant lookup across CID, Phone, MID, Hub &amp; Agent</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {onOpenInDb && query.trim() && (
              <div className="flex items-center gap-1.5">
                {sources.allDb && (
                  <button
                    type="button"
                    onClick={() => onOpenInDb('all', query.trim())}
                    className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-main)] hover:border-[#00b96b]"
                  >
                    <Database className="h-3.5 w-3.5 text-[#00b96b] dark:text-[#00b96b]" />
                    Open in All DB
                  </button>
                )}
                {sources.nfcr && (
                  <button
                    type="button"
                    onClick={() => onOpenInDb('nfcr', query.trim())}
                    className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-main)] hover:border-amber-500"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    Open in NFCR DB
                  </button>
                )}
              </div>
            )}
            <div className="font-mono tabular-nums text-[13px] font-bold text-[var(--text-muted)]">
              {searching ? 'Querying...' : results ? `${results.elapsedMs}ms` : 'Ctrl+F'}
            </div>
          </div>
        </div>

        {/* Results Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {!query.trim() ? (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[15px] font-bold text-[var(--text-sub)]">
                  <History className="h-4 w-4" />
                  Recent Searches
                </span>
                {recent.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearRecent}
                    className="text-xs font-bold text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  >
                    Clear
                  </button>
                )}
              </div>
              {recent.length === 0 ? (
                <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-6 text-center text-[15px] font-semibold text-[var(--text-muted)]">
                  Enter a Consignment ID, Phone number, Merchant ID, Hub, or Agent / IR name to search across the 4-month rolling window.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {recent.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setQuery(item)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-[15px] font-bold text-[var(--text-main)] hover:border-[#00b96b]/60"
                    >
                      <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {item}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : results && parcels.length === 0 && allHits.length === 0 && nfcrHits.length === 0 && !searching ? (
            <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-8 text-center">
              <p className="text-lg font-bold text-[var(--text-main)]">
                No matching records found in selected sources
              </p>
              <p className="mt-1 text-[15px] font-semibold text-[var(--text-muted)]">
                Try switching the field filter, toggling All/NFCR sources, or checking synced tabs in Governance Console.
              </p>
            </div>
          ) : activeTab === 'fcr' ? (
            <div className="space-y-2">
              {allHits.length === 0 ? (
                <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-6 text-center text-[15px] font-bold text-[var(--text-muted)]">
                  No FCR Call rows matched in All Database.
                </div>
              ) : (
                allHits.map((r) => {
                  const validCid = isValidCid(r.cid);
                  return (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {validCid ? (
                          <span className="font-mono text-[15px] cid-glow">
                            #<HighlightText text={r.cid} query={query} />
                          </span>
                        ) : (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-xs font-extrabold text-[var(--text-muted)]">
                            CID: N/A
                          </span>
                        )}
                        <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-extrabold text-[var(--text-main)]">
                          IB: <HighlightText text={r.ibAgent || 'Unassigned'} query={query} />
                        </span>
                        <span className="rounded border border-[#00b96b]/40 bg-[#ecfdf5] px-2 py-0.5 text-xs font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]">
                          FCR
                        </span>
                        <span className="text-[13px] font-bold text-[var(--text-sub)]">
                          {r.callType} · {r.queryType}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[13px] font-bold text-[var(--text-sub)]">
                        <span className="font-mono">
                          MID: <span className="mid-glow"><HighlightText text={r.merchantId || '—'} query={query} /></span>
                        </span>
                        <span>·</span>
                        <span className="font-mono">
                          Phone: <HighlightText text={r.callerNumber || '—'} query={query} />
                        </span>
                        <span>·</span>
                        <span className="font-mono text-[var(--text-muted)] tabular-nums">{r.dateTime}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {validCid && (
                        <button
                          type="button"
                          onClick={(e) => handleCopy(`fcr_cid_${r.id}`, r.cid, e)}
                          className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                        >
                          {copiedKey === `fcr_cid_${r.id}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                          CID
                        </button>
                      )}
                      {r.callerNumber && r.callerNumber !== '—' && (
                        <button
                          type="button"
                          onClick={(e) => handleCopy(`fcr_ph_${r.id}`, r.callerNumber, e)}
                          className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                        >
                          {copiedKey === `fcr_ph_${r.id}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                          Phone
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenParcel(validCid ? r.cid : 'N/A', r)}
                        className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded bg-[#00b96b] px-3 py-1 text-xs font-extrabold text-white hover:bg-[#00b96b]"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                        Inspect
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          ) : activeTab === 'nfcr' || activeTab === 'hold' ? (
            <div className="space-y-2">
              {visibleNfcrHits.length === 0 ? (
                <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-6 text-center text-[15px] font-bold text-[var(--text-muted)]">
                  {activeTab === 'hold' ? 'No Hold rows matched in NFCR Database.' : 'No NFCR Escalation rows matched in NFCR Database.'}
                </div>
              ) : (
                visibleNfcrHits.map((n) => {
                  const validCid = isValidCid(n.cid);
                  return (
                  <div
                    key={n.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {validCid ? (
                          <span className="font-mono text-[15px] cid-glow">
                            #<HighlightText text={n.cid} query={query} />
                          </span>
                        ) : (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-xs font-extrabold text-[var(--text-muted)]">
                            CID: N/A
                          </span>
                        )}
                        <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-extrabold text-[var(--text-main)]">
                          IB: <HighlightText text={n.ibAgent || 'Unassigned'} query={query} />
                        </span>
                        <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
                          NFCR
                        </span>
                        <span className={`rounded border px-2 py-0.5 text-xs font-extrabold ${priorityStyle(n.effectiveStatus ?? n.currentStatus)}`}>
                          {n.effectiveStatus ?? n.currentStatus}
                        </span>
                        <span className="text-[13px] font-bold text-[var(--text-main)]">{n.complainType}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[13px] font-bold text-[var(--text-sub)]">
                        <span>
                          IR:{' '}
                          <strong className="font-extrabold text-[var(--text-main)]">
                            <HighlightText text={n.issueResolver} query={query} />
                          </strong>
                        </span>
                        <span>·</span>
                        <span className="font-mono">
                          MID: <span className="mid-glow"><HighlightText text={n.merchantId || '—'} query={query} /></span>
                        </span>
                        <span>·</span>
                        <span className="font-mono">
                          Phone: <HighlightText text={n.callerNumber || '—'} query={query} />
                        </span>
                        <span>·</span>
                        <span className="font-mono text-[var(--text-muted)] tabular-nums">{n.callDateTime}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {validCid && (
                        <button
                          type="button"
                          onClick={(e) => handleCopy(`nfcr_cid_${n.id}`, n.cid, e)}
                          className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                        >
                          {copiedKey === `nfcr_cid_${n.id}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                          CID
                        </button>
                      )}
                      {n.callerNumber && n.callerNumber !== '—' && (
                        <button
                          type="button"
                          onClick={(e) => handleCopy(`nfcr_ph_${n.id}`, n.callerNumber, e)}
                          className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                        >
                          {copiedKey === `nfcr_ph_${n.id}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                          Phone
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenParcel(validCid ? n.cid : 'N/A', n)}
                        className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded bg-[#00b96b] px-3 py-1 text-xs font-extrabold text-white hover:bg-[#00b96b]"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                        Inspect
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {parcels.map((p, idx) => {
                const cardKey = p.rowId || `${p.cid}_${idx}`;
                const validCid = p.hasValidCid !== false && isValidCid(p.cid);
                const isExpanded = expandedCids.has(cardKey);
                const previews = p.previewEvents ?? [];
                const ibAgentDisplay = p.ibAgent || previews[0]?.ibAgent || 'Unassigned';
                return (
                  <div
                    key={cardKey}
                    className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] transition-colors hover:border-[#00b96b]/50"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleOpenCard(p)}
                        className="min-w-0 flex-1 space-y-1 text-left focus:outline-none"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {validCid ? (
                            <span className="font-mono text-lg cid-glow">
                              #<HighlightText text={p.cid} query={query} />
                            </span>
                          ) : (
                            <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-0.5 font-mono text-xs font-extrabold text-[var(--text-muted)]">
                              CID: N/A
                            </span>
                          )}
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-xs font-extrabold text-[var(--text-main)]">
                            IB: <HighlightText text={ibAgentDisplay} query={query} />
                          </span>
                          {(p.classification === 'NFCR' || p.nfcrCount > 0 || p.priorityStatus !== 'FCR') ? (
                            <>
                              <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
                                NFCR
                              </span>
                              <span
                                className={`rounded border px-2.5 py-0.5 text-xs font-extrabold whitespace-nowrap ${priorityStyle(
                                  p.priorityStatus
                                )}`}
                              >
                                {p.priorityStatus}
                              </span>
                            </>
                          ) : (
                            <span className="rounded border border-[#00b96b]/40 bg-[#ecfdf5] px-2.5 py-0.5 text-xs font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b] whitespace-nowrap">
                              FCR
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[14.5px] font-bold text-[var(--text-sub)]">
                          <span>
                            MID: <span className="font-mono mid-glow"><HighlightText text={p.merchantId} query={query} /></span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Phone: <span className="font-mono"><HighlightText text={p.callerNumber} query={query} /></span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[var(--text-muted)] tabular-nums">{p.latestDateTime || '—'}</span>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {validCid && (
                          <button
                            type="button"
                            title="Copy CID"
                            onClick={(e) => handleCopy(`p_cid_${cardKey}`, p.cid, e)}
                            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                          >
                            {copiedKey === `p_cid_${cardKey}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                            CID
                          </button>
                        )}
                        {p.callerNumber && p.callerNumber !== '—' && (
                          <button
                            type="button"
                            title="Copy Phone"
                            onClick={(e) => handleCopy(`p_ph_${cardKey}`, p.callerNumber, e)}
                            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                          >
                            {copiedKey === `p_ph_${cardKey}` ? <Check className="h-3.5 w-3.5 text-[#00b96b]" /> : <Copy className="h-3.5 w-3.5" />}
                            Phone
                          </button>
                        )}
                        {previews.length > 0 && (
                          <button
                            type="button"
                            onClick={() => togglePreview(cardKey)}
                            title={isExpanded ? 'Hide quick preview' : 'Quick preview activity'}
                            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            Preview
                          </button>
                        )}
                        <button
                          type="button"
                          title="Open Consignment"
                          onClick={() => handleOpenCard(p)}
                          className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md bg-[#00b96b] px-3 py-1.5 text-xs font-extrabold text-white transition-colors hover:bg-[#00b96b]"
                        >
                          <ArrowUpRight className="h-3.5 w-3.5" />
                          Open
                        </button>
                      </div>
                    </div>

                    {/* Inline Quick-Preview Expand */}
                    {isExpanded && previews.length > 0 && (
                      <div className="divide-y divide-[var(--border-main)] border-t border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-2">
                        {previews.map((ev) => (
                          <div
                            key={ev.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px] font-bold"
                          >
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span
                                className={`rounded border px-1.5 py-0.5 font-mono text-xs font-extrabold ${
                                  ev.source === 'NFCR' || ev.nfcrEscalated
                                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'border-[#00b96b]/35 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]'
                                }`}
                              >
                                {ev.source === 'NFCR' || ev.nfcrEscalated ? 'NFCR' : 'FCR'}
                              </span>
                              <span className="font-mono font-bold text-[var(--text-main)] tabular-nums">
                                {ev.dateTime || '—'}
                              </span>
                              <span className="text-[var(--text-main)] font-extrabold truncate">
                                <HighlightText text={ev.complainOrCallType} query={query} />
                              </span>
                              <span className="text-[var(--text-muted)] font-semibold">
                                IB: <HighlightText text={ev.ibAgent} query={query} />
                                {ev.issueResolver && ev.issueResolver !== '—' ? (
                                  <>
                                    {' → IR: '}
                                    <HighlightText text={ev.issueResolver} query={query} />
                                  </>
                                ) : null}
                              </span>
                            </div>
                            <span className="font-extrabold text-[var(--text-sub)]">{ev.status}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
