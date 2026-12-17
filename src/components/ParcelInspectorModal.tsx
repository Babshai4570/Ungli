import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Database,
  Filter,
  History,
  MessageCircle,
  Phone,
  PhoneCall,
  RefreshCw,
  Repeat,
  Save,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { saveIssueAction, serverGetParcelInspector } from '../services/serverSyncClient';
import type {
  AllDbRecord,
  CanonicalLifecycleStatus,
  DatabaseKind,
  IssueActionTag,
  NfcrRecord,
  ParcelInspectorData,
  ParcelInspectorEvent,
  RestrictedZone,
  SlaBucket,
  SlaState,
} from '../types/ops';

interface ParcelInspectorModalProps {
  cid: string | null;
  fallbackRecord?: AllDbRecord | NfcrRecord | null;
  isAdmin?: boolean;
  adminEmail?: string | null;
  restrictedZones?: RestrictedZone[];
  availableResolvers?: string[];
  canGoPrev?: boolean;
  canGoNext?: boolean;
  onPrevParcel?: () => void;
  onNextParcel?: () => void;
  navPositionLabel?: string;
  onClose: () => void;
  onFilterByAgent?: (agentName: string, dbKind: DatabaseKind) => void;
  onIssueUpdated?: () => void;
  onSelectCid?: (cid: string) => void;
}

type InspectorTab = 'overview' | 'action' | 'raw' | 'history';

const DHAKA_OFFSET_MS = 6 * 3600 * 1000;

function toDhakaDatetimeLocal(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '';
  return new Date(ms + DHAKA_OFFSET_MS).toISOString().slice(0, 16);
}

function fromDhakaDatetimeLocal(val: string): number | null {
  const clean = val.trim();
  if (!clean) return null;
  const withSeconds = clean.length === 16 ? `${clean}:00` : clean;
  const parsed = Date.parse(`${withSeconds}+06:00`);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDhakaTimestamp(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const iso = new Date(ms + DHAKA_OFFSET_MS).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} (GMT+6)`;
}

function formatDurationMinutes(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return '—';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hrs < 24) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

function isAllDbRecord(rec: AllDbRecord | NfcrRecord): rec is AllDbRecord {
  return 'dateTime' in rec;
}

function isRowComplaintOrNfcr(rec: AllDbRecord): boolean {
  if (rec.nfcrEscalated) return true;
  const qt = (rec.queryType || '').toLowerCase();
  const ct = (rec.callType || '').toLowerCase();
  const cmp = (rec.complainType || '').trim().toLowerCase();
  if (qt.includes('complain') || ct.includes('complain') || qt.includes('nfcr') || ct.includes('nfcr')) {
    return true;
  }
  return Boolean(cmp && cmp !== '—' && cmp !== 'n/a' && cmp !== 'none' && cmp !== 'general query');
}

function synthesizeFallbackData(rec: AllDbRecord | NfcrRecord): ParcelInspectorData {
  if (isAllDbRecord(rec)) {
    const isNfcr = isRowComplaintOrNfcr(rec);
    const ev: ParcelInspectorEvent = {
      id: rec.id,
      source: isNfcr ? 'NFCR' : 'All DB',
      timestamp: rec.timestamp,
      dateTime: rec.dateTime || rec.dateIso || '—',
      complainOrCallType: rec.complainType || rec.callType || '—',
      queryType: rec.queryType || '—',
      status: isNfcr ? 'Pending' : 'FCR',
      ibAgent: rec.ibAgent || 'Unassigned',
      issueResolver: isNfcr ? 'Unassigned' : '—',
      callerNumber: rec.callerNumber || '—',
      ibComments: rec.ibComments || '',
      irRemarks: rec.irRemarks || '',
      feedbackCallStatus: '—',
      hub: rec.hub || '—',
      division: '—',
      shift: rec.shift || 'Morning',
      liveAssignTime: '—',
      handoffLagLabel: '—',
      firstActionLagLabel: '—',
      resolutionDurationLabel: '—',
      solveTime: '',
      slaStatus: isNfcr ? 'Awaiting Assignment' : 'FCR',
      nfcrEscalated: isNfcr,
      emailAddress: rec.emailAddress,
      generalQuery: rec.generalQuery,
      merchantTicketId: rec.merchantTicketId,
      complainType: rec.complainType,
    };
    return {
      cid: rec.cid || '',
      selectedRowId: rec.id,
      merchantId: rec.merchantId || '—',
      classification: isNfcr ? 'NFCR' : 'FCR',
      callerPhone: rec.callerNumber || '—',
      hub: rec.hub || '—',
      division: '—',
      effectiveStatus: isNfcr ? 'Pending' : 'FCR',
      totalRecords: 1,
      allDbCount: isNfcr ? 0 : 1,
      nfcrCount: isNfcr ? 1 : 0,
      events: [ev],
      rawRecords: {
        allDb: [rec],
        nfcr: [],
      },
    };
  }

  const firstActionLagLabel = formatDurationMinutes(rec.firstActionLagMinutes);
  const resolutionDurationLabel = formatDurationMinutes(rec.resolutionMinutes);

  const ev: ParcelInspectorEvent = {
    id: rec.id,
    source: 'NFCR',
    timestamp: rec.timestamp,
    dateTime: rec.callDateTime || rec.dateIso || '—',
    complainOrCallType: rec.complainType || rec.callType || 'Unspecified',
    queryType: rec.queryType || 'NFCR Escalation',
    status: rec.effectiveStatus || rec.currentStatus || 'Pending',
    effectiveStatus: rec.effectiveStatus,
    sheetStatus: rec.sheetStatus || rec.currentStatus,
    ibAgent: rec.ibAgent || 'Unassigned',
    issueResolver: rec.issueResolver || 'Unassigned',
    callerNumber: rec.callerNumber || '—',
    ibComments: rec.ibComments || '',
    irRemarks: rec.irRemarks || '',
    feedbackCallStatus: rec.feedbackCallStatus || '—',
    hub: rec.hub || '—',
    division: rec.division || '—',
    shift: rec.shift || 'Morning',
    liveAssignTime: rec.liveAssignTime || '—',
    handoffLagLabel: rec.handoffLagLabel || '—',
    firstActionAt: rec.firstActionAt ?? null,
    firstActionLagMinutes: rec.firstActionLagMinutes ?? null,
    firstActionLagLabel,
    resolutionMinutes: rec.resolutionMinutes ?? null,
    resolutionDurationLabel,
    solveTime: rec.solveTime || '',
    slaStatus: rec.slaStatus,
    slaBucket: rec.slaBucket,
    elapsedHours: rec.elapsedHours,
    nfcrEscalated: true,
    zone: rec.zone,
    category: rec.category,
    hour: rec.hour,
    emailAddress: rec.emailAddress,
    generalQuery: rec.generalQuery,
    complainType: rec.complainType,
    followUpAt: rec.followUpAt ?? null,
  };
  return {
    cid: rec.cid || '',
    selectedRowId: rec.id,
    merchantId: rec.merchantId || '—',
    classification: 'NFCR',
    callerPhone: rec.callerNumber || '—',
    hub: rec.hub || '—',
    division: rec.division || '—',
    zone: rec.zone || '',
    sheetStatus: rec.sheetStatus || rec.currentStatus,
    effectiveStatus: rec.effectiveStatus || 'Pending',
    effectiveResolver: rec.issueResolver || 'Unassigned',
    followUpAt: rec.followUpAt ?? null,
    firstActionAt: rec.firstActionAt ?? null,
    firstActionLagMinutes: rec.firstActionLagMinutes ?? null,
    firstActionLagLabel,
    resolutionMinutes: rec.resolutionMinutes ?? null,
    resolutionDurationLabel,
    slaBucket: rec.slaBucket,
    elapsedHours: rec.elapsedHours,
    totalRecords: 1,
    allDbCount: 0,
    nfcrCount: 1,
    events: [ev],
    rawRecords: {
      allDb: [],
      nfcr: [rec],
    },
  };
}

function stripEventPrefix(id: string | null | undefined): string {
  return String(id ?? '')
    .trim()
    .replace(/^(?:nfcr_|all_|flagged_)/, '');
}

function CopyButton({
  value,
  label,
  compact = false,
}: {
  value: string;
  label?: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!value || value === '—') return;
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!value || value === '—'}
      className={`inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] font-semibold text-[var(--text-main)] transition-colors hover:border-[#00b96b]/60 disabled:opacity-40 ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      }`}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-[#00b96b]" />
      ) : (
        <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
      )}
      <span>{copied ? 'Copied' : label || 'Copy'}</span>
    </button>
  );
}

function statusBadgeTone(status: string): string {
  const s = status.toLowerCase();
  if (s === 'solved' || s === 'fcr' || s.includes('met') || s.includes('verif')) {
    return 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]';
  }
  if (s === 'hold' || s === 'on hold' || s.includes('hold')) {
    return 'border-purple-500/45 bg-purple-500/15 text-purple-800 dark:text-purple-300';
  }
  if (s.includes('follow')) {
    return 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-300';
  }
  if (s.includes('prog') || s.includes('contact')) {
    return 'border-blue-500/45 bg-blue-500/15 text-blue-700 dark:text-blue-300';
  }
  if (s.includes('unassign')) {
    return 'border-slate-500/45 bg-slate-500/15 text-slate-700 dark:text-slate-300';
  }
  if (s.includes('pend') || s.includes('escal') || s.includes('await') || s.includes('breach')) {
    return 'border-red-500/45 bg-red-500/15 text-red-700 dark:text-red-300';
  }
  return 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)]';
}

function deriveEventSlaState(activeEvent: ParcelInspectorEvent | undefined, isNfcr: boolean): SlaState {
  if (!isNfcr) return 'SLA Met';
  if (!activeEvent) return 'In Progress';
  const eff = (activeEvent.effectiveStatus || activeEvent.status || '').toLowerCase();
  if (eff === 'solved' || activeEvent.slaStatus === 'SLA Met') return 'SLA Met';
  if (activeEvent.slaStatus === 'Awaiting Assignment' || activeEvent.issueResolver === 'Unassigned') {
    return 'Awaiting Assignment';
  }
  return 'In Progress';
}

function formatConsignmentTitle(cidRaw: string, fallbackId?: string): string {
  const clean = cidRaw.trim().toUpperCase();
  if (!clean) {
    return fallbackId ? `RECORD #${fallbackId}` : 'CONSIGNMENT DETAIL';
  }
  if (clean.startsWith('CID-') || clean.startsWith('CID')) {
    return `CONSIGNMENT #${clean}`;
  }
  return `CONSIGNMENT #CID-${clean}`;
}

function formatShiftBand(shiftRaw: string): string {
  const s = (shiftRaw || '').toLowerCase();
  if (s.includes('morning')) return 'Morning (7–3)';
  if (s.includes('evening')) return 'Evening (3–11)';
  if (s.includes('night')) return 'Night (11–7)';
  return 'Morning (7–3)';
}

function matchesRestrictedZone(zone: RestrictedZone, candidates: string[]): boolean {
  if (zone.status !== 'Active' && zone.status !== 'Reopened') return false;
  const area = zone.areaName.trim().toLowerCase();
  const dist = zone.district.trim().toLowerCase();
  const areaTokens = area.split(/[\s,/()-]+/).filter((t) => t.length >= 3);
  for (const raw of candidates) {
    const c = raw.trim().toLowerCase();
    if (!c || c === '—' || c === 'unassigned') continue;
    if (area && (c.includes(area) || area.includes(c))) return true;
    if (dist && (c.includes(dist) || dist.includes(c))) return true;
    if (areaTokens.some((tok) => c.includes(tok))) return true;
  }
  return false;
}

function formatSlaCountdownBadge(
  isNfcr: boolean,
  effectiveStatus: string,
  slaBucket?: SlaBucket,
  elapsedHours?: number,
  remainingHours?: number
): { label: string; toneClass: string } {
  if (!isNfcr) {
    return {
      label: 'FCR · First Contact Resolved',
      toneClass: 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]',
    };
  }
  const solved = effectiveStatus.toLowerCase() === 'solved' || slaBucket === 'SOLVED';
  const elapsed = typeof elapsedHours === 'number' && Number.isFinite(elapsedHours) ? elapsedHours : 0;
  const remaining =
    typeof remainingHours === 'number' && Number.isFinite(remainingHours)
      ? remainingHours
      : Math.max(0, 72 - elapsed);

  if (solved) {
    return {
      label: elapsed > 0 ? `SLA Met · Solved in ${Math.round(elapsed)}h` : '3-Day SLA Met · Solved',
      toneClass: 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]',
    };
  }
  if (slaBucket === 'BREACHED_72H' || elapsed >= 72) {
    return {
      label: `BREACHED · ${Math.round(elapsed)}h`,
      toneClass: 'border-red-500/50 bg-red-500/15 text-red-700 dark:text-red-300',
    };
  }
  if (slaBucket === 'AT_RISK_48_72H' || elapsed >= 48) {
    return {
      label: `${Math.floor(elapsed)}h elapsed · ${Math.max(0, Math.ceil(remaining))}h left`,
      toneClass: 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300',
    };
  }
  return {
    label: `${Math.floor(elapsed)}h elapsed · ${Math.max(0, Math.ceil(remaining))}h left`,
    toneClass: 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]',
  };
}

function formatPillDateLabel(ev: ParcelInspectorEvent): string {
  const dt = (ev.dateTime || '').trim();
  if (!dt || dt === '—') {
    return ev.timestamp > 0 ? new Date(ev.timestamp + DHAKA_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : 'Record';
  }
  return dt.length > 22 ? dt.slice(0, 22) : dt;
}

export const ParcelInspectorModal: React.FC<ParcelInspectorModalProps> = ({
  cid,
  fallbackRecord = null,
  isAdmin = false,
  adminEmail = null,
  restrictedZones = [],
  availableResolvers = [],
  canGoPrev = false,
  canGoNext = false,
  onPrevParcel,
  onNextParcel,
  navPositionLabel,
  onClose,
  onFilterByAgent,
  onIssueUpdated,
  onSelectCid,
}) => {
  const [data, setData] = useState<ParcelInspectorData | null>(() =>
    fallbackRecord ? synthesizeFallbackData(fallbackRecord) : null
  );
  const [selectedEventId, setSelectedEventId] = useState<string | null>(() => fallbackRecord?.id ?? null);
  const [loading, setLoading] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<InspectorTab>('overview');
  const [repeatDrawerOpen, setRepeatDrawerOpen] = useState(false);
  const userPickedEventRef = useRef(false);
  const requestSeqRef = useRef(0);

  // Quick Action form state
  const [statusOverride, setStatusOverride] = useState<CanonicalLifecycleStatus | ''>('');
  const [assignedIrOverride, setAssignedIrOverride] = useState('');
  const [followUpLocal, setFollowUpLocal] = useState('');
  const [actionTag, setActionTag] = useState<IssueActionTag | ''>('');
  const [actionNote, setActionNote] = useState('');
  const [savingAction, setSavingAction] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const hydrateFormFromData = useCallback((parcelData: ParcelInspectorData | null) => {
    const act = parcelData?.issueAction;
    setStatusOverride(act?.statusOverride ?? '');
    setAssignedIrOverride(act?.assignedIrOverride ?? '');
    setFollowUpLocal(toDhakaDatetimeLocal(act?.followUpAt ?? parcelData?.followUpAt ?? null));
    setActionTag(act?.actionTag ?? '');
    setActionNote(act?.actionNote ?? '');
    setSaveMessage(null);
  }, []);

  const loadParcel = useCallback(
    async (targetCid: string, fb: AllDbRecord | NfcrRecord | null, preserveSelection = false) => {
      const cleanCid = targetCid.trim();
      const upperCid = cleanCid.toUpperCase();
      const hasValidCid = Boolean(
        cleanCid && upperCid !== 'N/A' && upperCid !== 'NA' && upperCid !== '-' && upperCid !== '—' && upperCid !== 'NONE' && upperCid !== 'NULL'
      );
      if (!hasValidCid && !fb) {
        setData(null);
        return;
      }
      const reqId = ++requestSeqRef.current;
      setLoading(hasValidCid);
      try {
        const parcelData = hasValidCid
          ? await serverGetParcelInspector(cleanCid, fb?.id).then((remote) => {
              if (remote && (remote.events.length > 0 || remote.issueAction || (remote.history?.length ?? 0) > 0)) {
                return remote;
              }
              if (fb) return synthesizeFallbackData(fb);
              return (
                remote ?? {
                  cid: cleanCid.toUpperCase(),
                  merchantId: '—',
                  classification: 'FCR' as const,
                  totalRecords: 0,
                  allDbCount: 0,
                  nfcrCount: 0,
                  events: [],
                }
              );
            })
          : fb
            ? synthesizeFallbackData(fb)
            : null;
        if (requestSeqRef.current !== reqId) return;
        setData(parcelData);
        if (!preserveSelection && !userPickedEventRef.current) {
          if (parcelData?.selectedRowId) {
            setSelectedEventId(parcelData.selectedRowId);
          } else if (fb?.id) {
            setSelectedEventId(fb.id);
          } else if (parcelData?.events?.[0]?.id) {
            setSelectedEventId(parcelData.events[0].id);
          }
        }
        hydrateFormFromData(parcelData);
      } catch (err) {
        console.error('Consignment fetch failed:', err);
      } finally {
        if (requestSeqRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [hydrateFormFromData]
  );

  useEffect(() => {
    setActiveTab('overview');
    setRepeatDrawerOpen(false);
    setSaveMessage(null);
    userPickedEventRef.current = false;

    const fb = fallbackRecord ?? null;
    if (fb) {
      const instant = synthesizeFallbackData(fb);
      setData(instant);
      setSelectedEventId(fb.id);
      hydrateFormFromData(instant);
    } else {
      setData(null);
      setSelectedEventId(null);
      hydrateFormFromData(null);
    }
    loadParcel(cid ?? '', fb, false);
  }, [cid, fallbackRecord, hydrateFormFromData, loadParcel]);

  // Keyboard shortcuts: Esc closes modal; Left/Right arrows navigate parcels when not typing
  useEffect(() => {
    if (!cid?.trim() && !fallbackRecord) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && canGoPrev && onPrevParcel) {
        e.preventDefault();
        onPrevParcel();
      } else if (e.key === 'ArrowRight' && canGoNext && onNextParcel) {
        e.preventDefault();
        onNextParcel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cid, fallbackRecord, onClose, canGoPrev, canGoNext, onPrevParcel, onNextParcel]);

  const events = useMemo(() => data?.events ?? [], [data]);

  const sortedNewest = useMemo(() => [...events].sort((a, b) => b.timestamp - a.timestamp), [events]);

  const nfcrEvents = useMemo(
    () => sortedNewest.filter((e) => e.source === 'NFCR' || Boolean(e.nfcrEscalated)),
    [sortedNewest]
  );

  // Strict single-row selection by selectedEventId -> data.selectedRowId -> sortedNewest[0]
  const activeEvent = useMemo<ParcelInspectorEvent | undefined>(() => {
    if (sortedNewest.length === 0) return undefined;
    const candidates = [selectedEventId, data?.selectedRowId, fallbackRecord?.id].filter(Boolean) as string[];
    for (const rawCandidate of candidates) {
      const bare = stripEventPrefix(rawCandidate);
      const exact = sortedNewest.find(
        (e) =>
          e.id === rawCandidate ||
          e.id === bare ||
          e.id === `nfcr_${bare}` ||
          e.id === `all_${bare}` ||
          stripEventPrefix(e.id) === bare
      );
      if (exact) return exact;
    }
    return sortedNewest[0];
  }, [sortedNewest, selectedEventId, data?.selectedRowId, fallbackRecord?.id]);

  const isNfcr = useMemo(() => {
    if (activeEvent) {
      return activeEvent.source === 'NFCR' || Boolean(activeEvent.nfcrEscalated);
    }
    if (data?.classification === 'NFCR') return true;
    return events.some((e) => e.source === 'NFCR' || Boolean(e.nfcrEscalated));
  }, [activeEvent, data?.classification, events]);

  // Strict single-row metadata derivation — ZERO cross-row .find(...) leakage across dates!
  const meta = useMemo(() => {
    const ev = activeEvent;
    const useTopLevelFallback = !ev;

    const caller =
      (ev?.callerNumber && ev.callerNumber !== '—' ? ev.callerNumber : '') ||
      (useTopLevelFallback && data?.callerPhone && data.callerPhone !== '—' ? data.callerPhone : '') ||
      (data?.callerPhone && data.callerPhone !== '—' && (!ev?.callerNumber || ev.callerNumber === '—')
        ? data.callerPhone
        : '') ||
      '—';

    const hubOnly =
      (ev?.hub && ev.hub !== '—' && ev.hub !== 'Unassigned' ? ev.hub : '') ||
      (useTopLevelFallback && data?.hub && data.hub !== '—' ? data.hub : '') ||
      '—';

    const divisionOnly =
      (ev?.division && ev.division !== '—' ? ev.division : '') ||
      (useTopLevelFallback && data?.division && data.division !== '—' ? data.division : '') ||
      '—';

    const zoneOnly =
      (ev?.zone && ev.zone !== '—' ? ev.zone : '') ||
      (useTopLevelFallback && data?.zone && data.zone !== '—' ? data.zone : '') ||
      '—';

    const primaryIbAgent =
      ev?.ibAgent && ev.ibAgent !== '—' && ev.ibAgent !== 'Unknown' && ev.ibAgent !== 'Unassigned'
        ? ev.ibAgent
        : 'Unassigned';

    const primaryIrResolver =
      ev?.issueResolver && ev.issueResolver !== '—' && ev.issueResolver !== 'Unassigned'
        ? ev.issueResolver
        : useTopLevelFallback && data?.effectiveResolver && data.effectiveResolver !== '—'
          ? data.effectiveResolver
          : 'Unassigned';

    const effectiveStatus = isNfcr
      ? String(ev?.effectiveStatus || ev?.status || (useTopLevelFallback ? data?.effectiveStatus : '') || 'Pending')
      : ev?.effectiveStatus && ev.effectiveStatus !== 'Solved'
        ? String(ev.effectiveStatus)
        : 'FCR';

    const sheetStatus = String(
      ev?.sheetStatus || ev?.status || (useTopLevelFallback ? data?.sheetStatus : '') || (isNfcr ? 'Pending' : 'FCR')
    );

    const latestIbComments = ev?.ibComments ?? '';
    const latestIrRemarks = ev?.irRemarks ?? '';

    const rawShift =
      ev?.shift && ev.shift !== '—' && ev.shift.toLowerCase() !== 'other' ? ev.shift : 'Morning';

    const elapsedHours =
      typeof ev?.elapsedHours === 'number'
        ? ev.elapsedHours
        : useTopLevelFallback
          ? data?.elapsedHours
          : undefined;
    const slaBucket = ev?.slaBucket ?? (useTopLevelFallback ? data?.slaBucket : undefined);
    const remainingHours =
      typeof elapsedHours === 'number' && Number.isFinite(elapsedHours)
        ? Math.max(0, 72 - elapsedHours)
        : useTopLevelFallback
          ? data?.remainingHours
          : undefined;

    const firstActionLagLabel =
      ev?.firstActionLagLabel && ev.firstActionLagLabel !== '—'
        ? ev.firstActionLagLabel
        : ev?.firstActionLagMinutes != null
          ? formatDurationMinutes(ev.firstActionLagMinutes)
          : useTopLevelFallback && data?.firstActionLagLabel
            ? data.firstActionLagLabel
            : '—';

    const resolutionDurationLabel =
      ev?.resolutionDurationLabel && ev.resolutionDurationLabel !== '—'
        ? ev.resolutionDurationLabel
        : ev?.resolutionMinutes != null
          ? formatDurationMinutes(ev.resolutionMinutes)
          : useTopLevelFallback && data?.resolutionDurationLabel
            ? data.resolutionDurationLabel
            : '—';

    return {
      effectiveStatus,
      sheetStatus,
      slaState: deriveEventSlaState(ev, isNfcr),
      slaBucket,
      elapsedHours,
      remainingHours,
      latestCaller: caller,
      hubOnly,
      divisionOnly,
      zoneOnly,
      hubDivision: hubOnly !== '—' && divisionOnly !== '—' ? `${hubOnly} / ${divisionOnly}` : hubOnly,
      latestCategory: ev?.category && ev.category !== '—' ? ev.category : '—',
      latestEmail: ev?.emailAddress && ev.emailAddress !== '—' ? ev.emailAddress : '—',
      latestGeneralQuery: ev?.generalQuery && ev.generalQuery !== '—' ? ev.generalQuery : '—',
      latestTicketId: ev?.merchantTicketId && ev.merchantTicketId !== '—' ? ev.merchantTicketId : '—',
      latestComplainType:
        ev?.complainType && ev.complainType !== '—'
          ? ev.complainType
          : ev?.complainOrCallType && ev.complainOrCallType !== '—'
            ? ev.complainOrCallType
            : '—',
      firstReported: ev?.dateTime || '—',
      latestUpdate: ev?.dateTime || '—',
      solveTime: ev?.solveTime && ev.solveTime.trim() ? ev.solveTime : '—',
      primaryIbAgent,
      primaryIrResolver,
      latestShift: rawShift,
      latestCallType: ev?.complainOrCallType || '—',
      latestQueryType: ev?.queryType || '—',
      latestLiveAssignTime: ev?.liveAssignTime || '—',
      latestHandoffLag: ev?.handoffLagLabel || '—',
      latestFirstActionLag: firstActionLagLabel,
      latestResolutionDuration: resolutionDurationLabel,
      latestFeedbackStatus: ev?.feedbackCallStatus && ev.feedbackCallStatus !== '—' ? ev.feedbackCallStatus : '—',
      latestIbComments,
      latestIrRemarks,
    };
  }, [activeEvent, data, isNfcr]);

  const matchedRestrictedZones = useMemo(() => {
    if (!restrictedZones || restrictedZones.length === 0) return [];
    const candidates = [meta.hubOnly, meta.zoneOnly, meta.divisionOnly];
    return restrictedZones.filter((z) => matchesRestrictedZone(z, candidates));
  }, [restrictedZones, meta.hubOnly, meta.zoneOnly, meta.divisionOnly]);

  const mergedResolverOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of data?.availableResolvers ?? []) {
      const clean = r.trim();
      if (clean && clean !== 'Unassigned' && clean !== '—') set.add(clean);
    }
    for (const r of availableResolvers ?? []) {
      const clean = r.trim();
      if (clean && clean !== 'Unassigned' && clean !== '—') set.add(clean);
    }
    if (meta.primaryIrResolver && meta.primaryIrResolver !== 'Unassigned' && meta.primaryIrResolver !== '—') {
      set.add(meta.primaryIrResolver);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [data?.availableResolvers, availableResolvers, meta.primaryIrResolver]);

  if (!cid?.trim() && !fallbackRecord) return null;

  const displayCid = (data?.cid ?? cid ?? '').trim();
  const modalHeading = formatConsignmentTitle(displayCid, fallbackRecord?.id);
  const slaBadge = formatSlaCountdownBadge(
    isNfcr,
    meta.effectiveStatus,
    meta.slaBucket,
    meta.elapsedHours,
    meta.remainingHours
  );

  const repeatCidCount = data?.repeatStats?.repeatCidCount ?? 0;
  const repeatPhoneCount = data?.repeatStats?.repeatPhoneCount ?? 0;
  const repeatCalls = data?.repeatStats?.repeatCalls ?? [];
  const repeatMaxCount = Math.max(repeatCidCount, repeatPhoneCount, repeatCalls.length);
  const hasRepeat = repeatCidCount > 1 || repeatPhoneCount > 1 || repeatCalls.length > 1;

  const followUpAtMs = activeEvent?.followUpAt ?? data?.followUpAt ?? data?.issueAction?.followUpAt ?? null;
  const isFollowUpOverdue =
    Boolean(followUpAtMs) &&
    followUpAtMs! < Date.now() &&
    meta.effectiveStatus.toLowerCase() !== 'solved';

  const historyList = data?.history ?? [];
  const rawAllDb = data?.rawRecords?.allDb ?? [];
  const rawNfcr = data?.rawRecords?.nfcr ?? [];
  const rawTotalCount = rawAllDb.length + rawNfcr.length;

  // Timeline stages strictly derived from activeEvent
  const hasIbCall = Boolean(activeEvent) || meta.primaryIbAgent !== 'Unassigned';
  const hasHandoff = isNfcr;
  const hasIrAssigned = isNfcr && meta.primaryIrResolver !== 'Unassigned';
  const hasFollowUpOrAction =
    Boolean(data?.issueAction?.statusOverride) ||
    Boolean(data?.issueAction?.actionNote) ||
    Boolean(followUpAtMs) ||
    meta.effectiveStatus === 'Follow-up' ||
    meta.effectiveStatus === 'In Progress' ||
    meta.effectiveStatus === 'Hold' ||
    meta.effectiveStatus === 'Escalated';
  const isSolved = !isNfcr || meta.effectiveStatus.toLowerCase() === 'solved';

  const timelineSteps = [
    {
      key: 'ib',
      title: '1. IB Call',
      done: hasIbCall,
      active: !isNfcr && !isSolved,
      sub: meta.latestUpdate,
      owner: meta.primaryIbAgent,
    },
    {
      key: 'handoff',
      title: isNfcr ? '2. Escalated (NFCR)' : '2. FCR Check',
      done: hasHandoff || !isNfcr,
      active: isNfcr && !hasIrAssigned && !isSolved,
      sub: isNfcr ? meta.latestComplainType : 'No Escalation',
      owner: meta.hubOnly !== '—' ? meta.hubOnly : 'Hub Pending',
    },
    {
      key: 'ir',
      title: '3. IR Assigned',
      done: hasIrAssigned || !isNfcr,
      active: isNfcr && hasIrAssigned && !hasFollowUpOrAction && !isSolved,
      sub: meta.latestLiveAssignTime !== '—' ? meta.latestLiveAssignTime : 'Awaiting Assign',
      owner: meta.primaryIrResolver,
    },
    {
      key: 'action',
      title: '4. Action / Follow-up',
      done: hasFollowUpOrAction || isSolved,
      active: isNfcr && hasFollowUpOrAction && !isSolved,
      sub: followUpAtMs ? formatDhakaTimestamp(followUpAtMs) : meta.effectiveStatus,
      owner: data?.issueAction?.actionTag || (isNfcr ? meta.effectiveStatus : 'N/A'),
    },
    {
      key: 'solved',
      title: '5. Solved',
      done: isSolved,
      active: false,
      sub: meta.solveTime !== '—' ? meta.solveTime : isSolved ? 'Closed' : 'Open',
      owner: isSolved ? (isNfcr ? meta.primaryIrResolver : meta.primaryIbAgent) : 'Pending Resolution',
    },
  ];

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !adminEmail || !displayCid) return;
    setSavingAction(true);
    setSaveMessage(null);
    try {
      const followUpAt = fromDhakaDatetimeLocal(followUpLocal);
      const res = await saveIssueAction(adminEmail, {
        cid: displayCid,
        statusOverride,
        assignedIrOverride: assignedIrOverride.trim(),
        followUpAt,
        actionTag,
        actionNote,
      });
      if (!res.ok) {
        setSaveMessage({ ok: false, text: res.error || 'Failed to save lifecycle update.' });
        return;
      }
      await loadParcel(displayCid, fallbackRecord, true);
      setSaveMessage({ ok: true, text: 'Lifecycle action saved & synced.' });
      onIssueUpdated?.();
    } catch (err) {
      setSaveMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save action.',
      });
    } finally {
      setSavingAction(false);
    }
  };

  const buildShareText = () => {
    const lines = [
      modalHeading,
      isNfcr
        ? `Classification: NFCR | Effective Status: ${meta.effectiveStatus} | SLA: ${slaBadge.label}`
        : `Classification: FCR (First Call Resolved)`,
      `Merchant ID: ${data?.merchantId ?? '—'} | Hub: ${meta.hubDivision}`,
      `IB Agent: ${meta.primaryIbAgent} | Shift: ${formatShiftBand(meta.latestShift)}`,
      ...(isNfcr
        ? [
            `Issue Resolver: ${meta.primaryIrResolver} | Handoff Lag: ${meta.latestHandoffLag} | Work Lag: ${meta.latestFirstActionLag}`,
          ]
        : []),
      `Caller: ${meta.latestCaller} | Call Type: ${meta.latestCallType}`,
      `Call Date & Time: ${meta.latestUpdate}`,
      followUpAtMs ? `Follow-up Reminder: ${formatDhakaTimestamp(followUpAtMs)}` : '',
      meta.latestIbComments ? `IB Comments: ${meta.latestIbComments}` : '',
      isNfcr && meta.latestIrRemarks ? `IR Remarks: ${meta.latestIrRemarks}` : '',
      actionNote.trim() ? `Action Note: ${actionNote.trim()}` : '',
    ];
    return lines.filter(Boolean).join('\n');
  };

  const handleCopySummary = () => {
    navigator.clipboard
      .writeText(buildShareText())
      .then(() => {
        setSummaryCopied(true);
        setTimeout(() => setSummaryCopied(false), 1800);
      })
      .catch(() => undefined);
  };

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(buildShareText())}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[93vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--border-main)] bg-[var(--bg-surface)] text-[var(--text-main)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="shrink-0 border-b border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 sm:px-5 pt-3.5 pb-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold tracking-tight tabular-nums cid-glow">
                {modalHeading}
              </h2>
              {displayCid && <CopyButton value={displayCid} label="Copy CID" compact />}

              <span
                className={`rounded border px-2.5 py-0.5 text-[12.5px] font-extrabold ${
                  isNfcr
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    : 'border-[#00b96b]/45 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b]'
                }`}
              >
                {isNfcr ? 'NFCR' : 'FCR'}
              </span>

              <span className={`rounded border px-2.5 py-0.5 text-[12.5px] font-extrabold ${statusBadgeTone(meta.effectiveStatus)}`}>
                {meta.effectiveStatus}
              </span>

              <span className={`rounded border px-2.5 py-0.5 font-mono text-[12.5px] font-extrabold tabular-nums ${slaBadge.toneClass}`}>
                {slaBadge.label}
              </span>

              {hasRepeat && (
                <button
                  type="button"
                  onClick={() => setRepeatDrawerOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded border border-purple-500/45 bg-purple-500/15 px-2.5 py-0.5 text-[12.5px] font-extrabold text-purple-800 dark:text-purple-300 hover:bg-purple-500/25 transition-colors"
                  title="Click to inspect past calls for this CID / Caller Number across 4 months"
                >
                  <Repeat className="h-3.5 w-3.5" />
                  <span>Repeat: {repeatMaxCount}x</span>
                  {repeatDrawerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              )}

              {loading && (
                <span className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-bold text-[var(--text-muted)]">
                  <RefreshCw className="h-3 w-3 animate-spin text-[#00b96b]" />
                  Syncing...
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(onPrevParcel || onNextParcel) && (
                <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    disabled={!canGoPrev}
                    onClick={onPrevParcel}
                    title="Previous Parcel (Left Arrow)"
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-35"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  {navPositionLabel && (
                    <span className="px-1.5 font-mono text-[11px] font-bold text-[var(--text-muted)] tabular-nums">
                      {navPositionLabel}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!canGoNext}
                    onClick={onNextParcel}
                    title="Next Parcel (Right Arrow)"
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-35"
                  >
                    Next
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={handleCopySummary}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-extrabold text-[var(--text-main)] hover:border-[#00b96b]/60"
              >
                {summaryCopied ? (
                  <Check className="h-3.5 w-3.5 text-[#00b96b]" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                )}
                {summaryCopied ? 'Copied' : 'Copy Report'}
              </button>
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[#00b96b]/45 bg-[#ecfdf5] px-2.5 py-1.5 text-xs font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15 dark:text-[#00b96b] hover:opacity-90"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                WhatsApp
              </a>
              <button
                type="button"
                onClick={onClose}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-extrabold text-[var(--text-sub)] hover:text-[var(--text-main)]"
                aria-label="Close consignment inspector"
              >
                <X className="h-4 w-4" />
                Esc
              </button>
            </div>
          </div>

          {/* Multi-Complaint Date Selector Strip (Prevents cross-row confusion on repeat CIDs) */}
          {nfcrEvents.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs">
              <span className="font-extrabold text-[var(--text-sub)] mr-1">
                Complaint Date Switch ({nfcrEvents.length}):
              </span>
              {nfcrEvents.map((ev, idx) => {
                const isSelected = activeEvent?.id === ev.id;
                const evStatus = ev.effectiveStatus || ev.status || 'Pending';
                return (
                  <button
                    key={ev.id || idx}
                    type="button"
                    onClick={() => {
                      userPickedEventRef.current = true;
                      setSelectedEventId(ev.id);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[11.5px] font-extrabold transition-colors whitespace-nowrap ${
                      isSelected
                        ? 'border-[#00b96b] bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/18 dark:text-[#00b96b]'
                        : 'border-[var(--border-main)] bg-[var(--bg-subtle)] text-[var(--text-sub)] hover:border-[#00b96b]/50 hover:text-[var(--text-main)]'
                    }`}
                  >
                    <span>{formatPillDateLabel(ev)}</span>
                    <span className={`rounded border px-1 py-0.2 text-[10px] ${statusBadgeTone(evStatus)}`}>
                      {evStatus}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Expandable Repeat Caller / Repeat CID History Strip */}
          {hasRepeat && repeatDrawerOpen && (
            <div className="rounded-lg border border-purple-500/35 bg-[var(--bg-surface)] p-3 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold text-purple-800 dark:text-purple-300">
                <span>
                  4-Month Repeat Activity · CID Matches: {repeatCidCount} · Caller Phone Matches: {repeatPhoneCount}
                </span>
                <button
                  type="button"
                  onClick={() => setRepeatDrawerOpen(false)}
                  className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
                >
                  Hide
                </button>
              </div>
              {repeatCalls.length === 0 ? (
                <div className="text-[var(--text-muted)] font-semibold">No additional past call rows found.</div>
              ) : (
                <div className="max-h-40 overflow-y-auto divide-y divide-[var(--border-main)]">
                  {repeatCalls.map((rc) => {
                    const sameCid = rc.cid.trim().toUpperCase() === displayCid.toUpperCase();
                    return (
                      <div key={rc.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-extrabold ${
                              rc.source === 'NFCR'
                                ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                : 'border-[#00b96b]/40 bg-[#ecfdf5] text-[#00b96b] dark:bg-[#00b96b]/15'
                            }`}
                          >
                            {rc.source}
                          </span>
                          <span className="font-mono font-bold text-[var(--text-sub)] tabular-nums">{rc.dateTime}</span>
                          {onSelectCid && rc.cid && !sameCid ? (
                            <button
                              type="button"
                              onClick={() => onSelectCid(rc.cid)}
                              className="font-mono font-extrabold text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              #{rc.cid}
                            </button>
                          ) : (
                            <span className="font-mono font-extrabold text-[var(--text-main)]">#{rc.cid || '—'}</span>
                          )}
                          <span className="truncate font-bold text-[var(--text-main)]">{rc.complainOrCallType}</span>
                          <span className="text-[var(--text-muted)]">
                            IB: {rc.agent} {rc.resolver && rc.resolver !== 'Unassigned' ? `· IR: ${rc.resolver}` : ''}
                          </span>
                        </div>
                        <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold ${statusBadgeTone(rc.status)}`}>
                          {rc.status}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Metadata Summary Row + Modal Sub-Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm font-bold text-[var(--text-sub)]">
              <span>
                MID:{' '}
                <span className="font-mono font-extrabold mid-glow">{data?.merchantId ?? '—'}</span>
              </span>
              <span>
                Hub / Division:{' '}
                <span className="font-extrabold text-[var(--text-main)]">{meta.hubDivision}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                Row Date:{' '}
                <span className="font-mono font-extrabold text-[var(--text-main)] tabular-nums">{meta.latestUpdate}</span>
              </span>
            </div>

            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`rounded-md px-3 py-1 text-xs sm:text-[13px] font-extrabold transition-colors whitespace-nowrap ${
                  activeTab === 'overview'
                    ? 'bg-[#00b96b] text-white'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                Overview (360°)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('action')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs sm:text-[13px] font-extrabold transition-colors whitespace-nowrap ${
                  activeTab === 'action'
                    ? 'bg-[#00b96b] text-white'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Take Action / Update
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('raw')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs sm:text-[13px] font-extrabold transition-colors whitespace-nowrap ${
                  activeTab === 'raw'
                    ? 'bg-[#00b96b] text-white'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                Raw 24-Col Data ({rawTotalCount || events.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs sm:text-[13px] font-extrabold transition-colors whitespace-nowrap ${
                  activeTab === 'history'
                    ? 'bg-[#00b96b] text-white'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                Audit History ({historyList.length})
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {!data && loading ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="h-64 animate-pulse rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]"
                />
              ))}
            </div>
          ) : activeTab === 'overview' ? (
            <div className="space-y-4">
              {/* Restricted Zone Warning Banner */}
              {matchedRestrictedZones.length > 0 && (
                <div className="rounded-lg border border-red-500/50 bg-red-500/12 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2 font-extrabold text-red-700 dark:text-red-300">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>RESTRICTED ZONE WARNING — Operational Disruption Active for This Parcel Route</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {matchedRestrictedZones.map((rz) => (
                      <div
                        key={rz.id}
                        className="rounded border border-red-500/35 bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-bold text-[var(--text-main)]"
                      >
                        <span className="font-extrabold text-red-700 dark:text-red-300">{rz.areaName}</span>
                        {rz.district ? ` (${rz.district})` : ''} · {rz.reason} · Severity: {rz.severity}
                        {rz.notes ? ` — ${rz.notes}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 3-Card 360° Overview Grid (Cards 1, 2, 3 — strictly scoped to single activeEvent) */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {/* Card 1: Parcel & Hub Context */}
                <div className="flex flex-col rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] pb-2">
                    <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-[var(--text-main)]">
                      <ShieldCheck className="h-4 w-4 text-[#00b96b]" />
                      1. Parcel &amp; Hub Context
                    </span>
                    <span className="font-mono text-xs font-bold text-[var(--text-muted)]">
                      {data?.totalRecords ?? events.length} record(s)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 text-[14.5px]">
                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Consignment ID (CID)</div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono font-extrabold">
                        <span className="cid-glow">{displayCid || '—'}</span>
                        <CopyButton value={displayCid} compact />
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Merchant ID</div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono font-extrabold">
                        <span className="mid-glow">{data?.merchantId || '—'}</span>
                        <CopyButton value={data?.merchantId || ''} compact />
                      </div>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                      <div className="text-xs font-bold text-[var(--text-muted)]">Caller Number</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono font-extrabold text-[var(--text-main)] tabular-nums">
                        <span>{meta.latestCaller}</span>
                        <CopyButton value={meta.latestCaller} compact />
                        {meta.latestCaller !== '—' && (
                          <a
                            href={`tel:${meta.latestCaller}`}
                            className="inline-flex items-center gap-1 rounded border border-[#00b96b]/45 bg-[#ecfdf5] px-2 py-0.5 text-[11px] font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15 hover:opacity-85"
                          >
                            <PhoneCall className="h-3 w-3" />
                            Call
                          </a>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Responsible Hub</div>
                      <div className="mt-0.5 font-extrabold text-[var(--text-main)]">{meta.hubOnly}</div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Division</div>
                      <div className="mt-0.5 font-extrabold text-[var(--text-main)]">{meta.divisionOnly}</div>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                      <div className="text-xs font-bold text-[var(--text-muted)]">Zone / Category</div>
                      <div className="mt-0.5 font-bold text-[var(--text-sub)]">
                        {meta.zoneOnly !== '—' ? meta.zoneOnly : '—'}
                        {meta.latestCategory !== '—' ? ` · ${meta.latestCategory}` : ''}
                      </div>
                    </div>
                  </div>

                  {meta.latestEmail !== '—' && (
                    <div className="mt-auto rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
                      <span className="font-bold text-[var(--text-muted)]">Email: </span>
                      <span className="font-mono font-bold text-[var(--text-main)] break-all">{meta.latestEmail}</span>
                    </div>
                  )}
                </div>

                {/* Card 2: Inbound (IB) Call Summary */}
                <div className="flex flex-col rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] pb-2">
                    <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-[var(--text-main)]">
                      <Phone className="h-4 w-4 text-[#00b96b]" />
                      2. Inbound (IB) Call Summary
                    </span>
                    <span className="font-mono text-xs font-bold text-[var(--text-sub)] tabular-nums">
                      {formatShiftBand(meta.latestShift)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 text-[14.5px]">
                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">IB Agent (Normalized)</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-[var(--text-main)]">{meta.primaryIbAgent}</span>
                        {onFilterByAgent && meta.primaryIbAgent !== 'Unassigned' && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onFilterByAgent(meta.primaryIbAgent, 'all');
                            }}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-extrabold text-[var(--text-sub)] hover:border-[#00b96b] hover:text-[var(--text-main)]"
                          >
                            <Filter className="h-3 w-3" />
                            Filter
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Call Timestamp (GMT+6)</div>
                      <div className="mt-0.5 font-mono text-[13px] font-extrabold text-[var(--text-main)] tabular-nums">
                        {meta.latestUpdate}
                      </div>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                      <div className="text-xs font-bold text-[var(--text-muted)]">Call Type &amp; Query / Complain Category</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {meta.latestQueryType !== '—' && (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-extrabold text-[var(--text-main)]">
                            {meta.latestQueryType}
                          </span>
                        )}
                        {meta.latestCallType !== '—' && meta.latestCallType !== meta.latestQueryType && (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-bold text-[var(--text-sub)]">
                            {meta.latestCallType}
                          </span>
                        )}
                        {meta.latestComplainType !== '—' && meta.latestComplainType !== meta.latestCallType && (
                          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
                            {meta.latestComplainType}
                          </span>
                        )}
                        {meta.latestGeneralQuery !== '—' && (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-bold text-[var(--text-sub)]">
                            {meta.latestGeneralQuery}
                          </span>
                        )}
                        {meta.latestTicketId !== '—' && (
                          <span className="rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--text-sub)]">
                            Ticket: {meta.latestTicketId}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-auto rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[var(--text-muted)]">IB Remarks</span>
                      <CopyButton value={meta.latestIbComments} compact />
                    </div>
                    <p className="text-[14px] font-semibold leading-relaxed text-[var(--text-main)] whitespace-pre-wrap">
                      {meta.latestIbComments || 'No IB remarks recorded.'}
                    </p>
                  </div>
                </div>

                {/* Card 3: Issue Resolution (IR) & Assignment */}
                <div className="flex flex-col rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] pb-2">
                    <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-[var(--text-main)]">
                      <UserCheck className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                      3. Issue Resolution (IR) &amp; Assignment
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('action')}
                      className="rounded border border-[#00b96b]/45 bg-[#ecfdf5] px-2 py-0.5 text-[11px] font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15 hover:opacity-85 whitespace-nowrap"
                    >
                      Take Action →
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 text-[14.5px]">
                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Assigned IR Agent</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-[var(--text-main)]">{meta.primaryIrResolver}</span>
                        {onFilterByAgent && meta.primaryIrResolver !== 'Unassigned' && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onFilterByAgent(meta.primaryIrResolver, 'nfcr');
                            }}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-extrabold text-[var(--text-sub)] hover:border-amber-500 hover:text-[var(--text-main)]"
                          >
                            <Filter className="h-3 w-3" />
                            Filter
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Assign Time</div>
                      <div className="mt-0.5 font-mono text-[13px] font-extrabold text-[var(--text-main)] tabular-nums">
                        {meta.latestLiveAssignTime}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Handoff Lag</div>
                      <div className="mt-0.5 font-mono font-extrabold text-[var(--text-main)] tabular-nums">
                        {meta.latestHandoffLag}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">First Work Action Lag</div>
                      <div className="mt-0.5 font-mono font-extrabold text-[var(--text-main)] tabular-nums">
                        {meta.latestFirstActionLag}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Effective vs Sheet Status</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-bold text-xs">
                        <span className={`rounded border px-2 py-0.5 font-extrabold ${statusBadgeTone(meta.effectiveStatus)}`}>
                          {meta.effectiveStatus}
                        </span>
                        {isNfcr && meta.sheetStatus.toLowerCase() !== meta.effectiveStatus.toLowerCase() && (
                          <span className="text-[var(--text-muted)]">(Sheet: {meta.sheetStatus})</span>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-bold text-[var(--text-muted)]">Solved &amp; Resolution Duration</div>
                      <div className="mt-0.5 font-mono text-[13px] font-bold text-[var(--text-sub)] tabular-nums">
                        {meta.solveTime}
                        {meta.latestResolutionDuration !== '—' ? ` (${meta.latestResolutionDuration})` : ''}
                      </div>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                      <div className="text-xs font-bold text-[var(--text-muted)]">Feedback / Follow-up</div>
                      <div className="mt-0.5 text-[13px] font-bold text-[var(--text-main)]">
                        {meta.latestFeedbackStatus}
                        {followUpAtMs && (
                          <div
                            className={`mt-0.5 inline-flex items-center gap-1 font-mono text-xs font-extrabold ${
                              isFollowUpOverdue
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            <BellRing className="h-3 w-3" />
                            {isFollowUpOverdue ? 'OVERDUE: ' : 'Due: '}
                            {formatDhakaTimestamp(followUpAtMs)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-auto rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[var(--text-muted)]">IR Remarks</span>
                      <CopyButton value={meta.latestIrRemarks} compact />
                    </div>
                    <p className="text-[14px] font-semibold leading-relaxed text-[var(--text-main)] whitespace-pre-wrap">
                      {meta.latestIrRemarks || 'No IR remarks recorded.'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : activeTab === 'action' ? (
            /* Dedicated Take Action / Update Tab (5-Step Visual Lifecycle Timeline + Inline Action Form) */
            <div className="space-y-4">
              <div className="flex flex-col rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] pb-2.5">
                  <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-[var(--text-main)]">
                    <CheckCircle2 className="h-4 w-4 text-[#00b96b]" />
                    Lifecycle Timeline &amp; IR Action Control
                  </span>
                  {data?.issueAction?.updatedBy && (
                    <span className="font-mono text-xs font-bold text-[var(--text-muted)]">
                      Last updated by {data.issueAction.updatedBy} ({formatDhakaTimestamp(data.issueAction.updatedAt)})
                    </span>
                  )}
                </div>

                {/* Step-by-Step Visual Lifecycle Timeline */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  {timelineSteps.map((step) => (
                    <div
                      key={step.key}
                      className={`rounded-md border p-2.5 text-xs transition-colors ${
                        step.done
                          ? 'border-[#00b96b]/45 bg-[#ecfdf5]/75 dark:bg-[#00b96b]/12'
                          : step.active
                            ? 'border-amber-500/50 bg-amber-500/12'
                            : 'border-[var(--border-main)] bg-[var(--bg-surface)] opacity-75'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-extrabold text-[var(--text-main)]">
                        <span
                          className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                            step.done
                              ? 'bg-[#00b96b]'
                              : step.active
                                ? 'bg-amber-500'
                                : 'bg-slate-400 dark:bg-slate-600'
                          }`}
                        />
                        <span className="truncate">{step.title}</span>
                      </div>
                      <div className="mt-1 truncate font-bold text-[var(--text-sub)]" title={step.owner}>
                        {step.owner}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10.5px] font-semibold text-[var(--text-muted)]" title={step.sub}>
                        {step.sub}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Admin / Supervisor Action Form or Read-Only Workflow State */}
                {isAdmin && adminEmail ? (
                  <form onSubmit={handleSaveAction} className="space-y-3.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-extrabold text-[var(--text-sub)] mb-1">
                          Lifecycle Status Override
                        </label>
                        <select
                          value={statusOverride}
                          onChange={(e) => setStatusOverride(e.target.value as CanonicalLifecycleStatus | '')}
                          className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-bold text-[var(--text-main)] focus:border-[#00b96b] focus:outline-none"
                        >
                          <option value="">Use Sheet Status ({meta.sheetStatus})</option>
                          <option value="UNASSIGNED">Unassigned</option>
                          <option value="PENDING">Pending</option>
                          <option value="IN_PROGRESS">In Progress</option>
                          <option value="HOLD">Hold</option>
                          <option value="FOLLOW_UP">Follow-up</option>
                          <option value="ESCALATED">Escalated</option>
                          <option value="SOLVED">Solved</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-extrabold text-[var(--text-sub)] mb-1">
                          Assign / Re-assign IR Agent
                        </label>
                        <input
                          type="text"
                          list="parcel-ir-resolvers-datalist"
                          value={assignedIrOverride}
                          onChange={(e) => setAssignedIrOverride(e.target.value)}
                          placeholder={meta.primaryIrResolver !== 'Unassigned' ? meta.primaryIrResolver : 'Enter IR Resolver name...'}
                          className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[#00b96b] focus:outline-none"
                        />
                        <datalist id="parcel-ir-resolvers-datalist">
                          {mergedResolverOptions.map((name) => (
                            <option key={name} value={name} />
                          ))}
                        </datalist>
                      </div>

                      <div>
                        <label className="block text-xs font-extrabold text-[var(--text-sub)] mb-1">
                          Follow-up Reminder (GMT+6 Dhaka)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="datetime-local"
                            value={followUpLocal}
                            onChange={(e) => setFollowUpLocal(e.target.value)}
                            className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs sm:text-sm font-bold text-[var(--text-main)] focus:border-[#00b96b] focus:outline-none"
                          />
                          {followUpLocal && (
                            <button
                              type="button"
                              onClick={() => setFollowUpLocal('')}
                              title="Clear reminder"
                              className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-extrabold text-[var(--text-sub)] mb-1">
                          Action Tag
                        </label>
                        <select
                          value={actionTag}
                          onChange={(e) => setActionTag(e.target.value as IssueActionTag | '')}
                          className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-bold text-[var(--text-main)] focus:border-[#00b96b] focus:outline-none"
                        >
                          <option value="">None</option>
                          <option value="Follow-up Needed">Follow-up Needed</option>
                          <option value="Escalated to Hub">Escalated to Hub</option>
                          <option value="Merchant Contacted">Merchant Contacted</option>
                          <option value="Resolved Verified">Resolved Verified</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-extrabold text-[var(--text-sub)] mb-1">
                        Action Note / Resolution Update
                      </label>
                      <textarea
                        rows={3}
                        value={actionNote}
                        onChange={(e) => setActionNote(e.target.value)}
                        placeholder="Add internal escalation note, merchant callback outcome, or resolution remark..."
                        className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-semibold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[#00b96b] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {saveMessage ? (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-extrabold ${
                            saveMessage.ok ? 'text-[#00b96b]' : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {!saveMessage.ok && <AlertTriangle className="h-3.5 w-3.5" />}
                          {saveMessage.text}
                        </span>
                      ) : (
                        <span className="text-xs font-semibold text-[var(--text-muted)]">
                          Sync-safe: persists First Work Action timestamps &amp; survives sheet sync unless Sheet becomes Solved later.
                        </span>
                      )}

                      <button
                        type="submit"
                        disabled={savingAction}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#00b96b] px-4 py-2 text-xs sm:text-sm font-extrabold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Save className="h-4 w-4" />
                        {savingAction ? 'Saving...' : 'Save Action'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] p-4 text-sm space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-[var(--text-muted)]">Internal Workflow State</span>
                      {data?.issueAction?.actionTag && (
                        <span className="rounded border border-[#00b96b]/45 bg-[#ecfdf5] px-2 py-0.5 text-xs font-extrabold text-[#00b96b] dark:bg-[#00b96b]/15">
                          {data.issueAction.actionTag}
                        </span>
                      )}
                    </div>
                    <p className="font-semibold text-[var(--text-main)]">
                      {data?.issueAction?.actionNote || 'No internal supervisor action note recorded yet.'}
                    </p>
                    <p className="text-xs font-bold text-[var(--text-muted)]">
                      Unlock Governance (sidebar footer) as Admin or Supervisor to re-assign IR agents, update lifecycle status, or schedule follow-ups.
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === 'raw' ? (
            <div className="space-y-4">
              {rawNfcr.length === 0 && rawAllDb.length === 0 && events.length === 0 ? (
                <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-8 text-center text-sm font-bold text-[var(--text-muted)]">
                  No raw synced rows found for this parcel.
                </div>
              ) : (
                <>
                  {rawNfcr.map((rec, idx) => (
                    <div
                      key={rec.id || idx}
                      className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-2.5">
                        <span className="text-sm font-extrabold text-amber-700 dark:text-amber-300">
                          NFCR Sheet Row #{rec.rowIndex || idx + 1} · {rec.monthKey}
                        </span>
                        <span className="font-mono text-xs font-bold text-[var(--text-muted)]">
                          Tab: {rec.sourceTabKey || 'nfcr'}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-x-6 gap-y-2 p-4 sm:grid-cols-2 lg:grid-cols-3 text-xs sm:text-sm">
                        {[
                          ['Call Date & Time', rec.callDateTime],
                          ['Date ISO', rec.dateIso],
                          ['Hour', rec.hour],
                          ['Shift', rec.shift],
                          ['CID', rec.cid],
                          ['Merchant ID', rec.merchantId],
                          ['Phone / Caller', rec.callerNumber],
                          ['IB Agent', rec.ibAgent],
                          ['Issue Resolver (Sheet/Effective)', rec.issueResolver],
                          ['Complain Type', rec.complainType],
                          ['Category', rec.category],
                          ['Hub', rec.hub],
                          ['Division', rec.division],
                          ['Zone', rec.zone],
                          ['Sheet Status', rec.sheetStatus || rec.currentStatus],
                          ['Effective Status', rec.effectiveStatus || rec.currentStatus],
                          ['Live Assign Time', rec.liveAssignTime],
                          ['Handoff Lag', rec.handoffLagLabel],
                          ['First Work Action Lag', formatDurationMinutes(rec.firstActionLagMinutes)],
                          ['Solve Time', rec.solveTime],
                          ['Resolution Duration', formatDurationMinutes(rec.resolutionMinutes)],
                          ['Feedback Call Status', rec.feedbackCallStatus],
                          ['Email Address', rec.emailAddress],
                          ['Query Type', rec.queryType],
                          ['Call Type', rec.callType],
                          ['General Query', rec.generalQuery],
                          ['IB Comments', rec.ibComments],
                          ['IR Remarks', rec.irRemarks],
                        ].map(([k, v]) => (
                          <div key={String(k)} className="border-b border-[var(--border-main)]/50 pb-1.5">
                            <div className="text-[11px] font-bold text-[var(--text-muted)]">{k}</div>
                            <div className="font-semibold text-[var(--text-main)] break-words">
                              {v && String(v).trim() ? String(v) : '—'}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}

                  {rawAllDb.map((rec, idx) => (
                    <div
                      key={rec.id || idx}
                      className="overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-2.5">
                        <span className="text-sm font-extrabold text-[#00b96b]">
                          All Database Sheet Row #{rec.rowIndex || idx + 1} · {rec.monthKey}
                        </span>
                        <span className="font-mono text-xs font-bold text-[var(--text-muted)]">
                          Tab: {rec.sourceTabKey || 'all'}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-x-6 gap-y-2 p-4 sm:grid-cols-2 lg:grid-cols-3 text-xs sm:text-sm">
                        {[
                          ['Date & Time', rec.dateTime],
                          ['Date ISO', rec.dateIso],
                          ['Shift', rec.shift],
                          ['CID', rec.cid],
                          ['Merchant ID', rec.merchantId],
                          ['Caller Number', rec.callerNumber || (rec as unknown as { phone?: string }).phone],
                          ['IB Agent', rec.ibAgent || (rec as unknown as { agentName?: string }).agentName],
                          ['Call Type', rec.callType],
                          ['Query Type', rec.queryType],
                          ['General Query', rec.generalQuery],
                          ['Complain Type', rec.complainType],
                          ['Hub', rec.hub || (rec as unknown as { hubName?: string }).hubName],
                          ['NFCR Escalated', rec.nfcrEscalatedRaw || (rec.nfcrEscalated ? 'Yes' : 'No')],
                          ['Merchant Ticket ID', rec.merchantTicketId],
                          ['Email Address', rec.emailAddress],
                          ['IB Comments', rec.ibComments],
                          ['IR Remarks', rec.irRemarks],
                        ].map(([k, v]) => (
                          <div key={String(k)} className="border-b border-[var(--border-main)]/50 pb-1.5">
                            <div className="text-[11px] font-bold text-[var(--text-muted)]">{k}</div>
                            <div className="font-semibold text-[var(--text-main)] break-words">
                              {v && String(v).trim() ? String(v) : '—'}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          ) : (
            /* Full Status Audit History Tab */
            <div className="space-y-3">
              {historyList.length === 0 ? (
                <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-8 text-center">
                  <History className="mx-auto mb-2 h-6 w-6 text-[var(--text-muted)]" />
                  <div className="text-base font-extrabold text-[var(--text-main)]">
                    No Status Audit Entries Yet
                  </div>
                  <div className="mt-1 text-sm font-semibold text-[var(--text-muted)]">
                    Status changes, IR re-assignments, follow-up reminders, and automatic sheet reconciliation events appear here immutably.
                  </div>
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-[var(--border-main)]">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-xs font-extrabold text-[var(--text-sub)]">
                      <tr>
                        <th className="px-4 py-2.5">Timestamp (GMT+6)</th>
                        <th className="px-3 py-2.5">Status Transition</th>
                        <th className="px-3 py-2.5">Assigned IR</th>
                        <th className="px-3 py-2.5">Changed By</th>
                        <th className="px-3 py-2.5">Follow-up Due</th>
                        <th className="px-4 py-2.5">Audit Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-main)] font-semibold">
                      {historyList.map((entry) => (
                        <tr key={entry.id} className="hover:bg-[var(--bg-subtle)]/50">
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-bold text-[var(--text-sub)] tabular-nums">
                            {formatDhakaTimestamp(entry.createdAt)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <span className="text-xs font-bold text-[var(--text-muted)]">
                              {entry.previousStatus || '—'}
                            </span>
                            <span className="mx-1.5 text-[var(--text-muted)]">→</span>
                            <span className={`rounded border px-2 py-0.5 text-xs font-extrabold ${statusBadgeTone(entry.newStatus)}`}>
                              {entry.newStatus}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-extrabold text-[var(--text-main)]">
                            {entry.assignedIr || '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-[var(--text-sub)]">
                            {entry.changedBy}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-[var(--text-sub)] tabular-nums">
                            {entry.followUpAt ? formatDhakaTimestamp(entry.followUpAt) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-[var(--text-main)]">{entry.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
