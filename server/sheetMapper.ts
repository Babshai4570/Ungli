import crypto from 'crypto';
import type {
  AllFcrLogRecord,
  CanonicalLifecycleStatus,
  DisplayLifecycleStatus,
  IssueActionRecord,
  NfcrLogRecord,
  SlaBucket,
} from './types.ts';
import {
  DHAKA_OFFSET_MS,
  isSheetArtifactString,
  parseServerFlexibleDateTime,
  parseServerSheetDate,
} from './dateUtils.ts';

export const SPREADSHEET_ID_RE = /^[a-zA-Z0-9-_]{10,120}$/;

export function stripNullBytes(str: string): string {
  return str.indexOf('\u0000') !== -1 ? str.replace(/\u0000/g, '') : str;
}

export function sanitizePgText(val: unknown): string {
  return stripNullBytes(String(val ?? ''));
}

export function normalizeServerDisplayName(raw: string): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ');
}

export function normalizeServerAgentName(raw: string, fallback = 'Unassigned'): string {
  const cleaned = normalizeServerDisplayName(raw);
  if (!cleaned || cleaned === '-' || cleaned === '—' || /^n\/?a$/i.test(cleaned) || /^none$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function normalizeServerAgentKey(raw: string): string {
  return normalizeServerAgentName(raw, 'Unassigned').toLowerCase();
}

export const SLA_AT_RISK_WINDOW_MS = 48 * 3600 * 1000;
export const SLA_WINDOW_MS = 72 * 3600 * 1000;

export function resolveServerHourShift(hr: number): 'Morning' | 'Evening' | 'Night' {
  if (hr >= 7 && hr < 15) return 'Morning';
  if (hr >= 15 && hr < 23) return 'Evening';
  return 'Night';
}

export function normalizeExplicitServerShift(raw: string): 'Morning' | 'Evening' | 'Night' | '' {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v || v === 'other' || v === '-' || v === '—' || v === 'n/a' || v === 'na') return '';
  if (
    v.includes('morn') ||
    v === 'a' ||
    v === 'shift a' ||
    v === 'day' ||
    /\b0?7\s*[-–to]+\s*(?:15|0?3)\b/.test(v)
  ) {
    return 'Morning';
  }
  if (
    v.includes('even') ||
    v.includes('aft') ||
    v === 'b' ||
    v === 'shift b' ||
    /\b(?:0?3|15)\s*[-–to]+\s*(?:11|23)\b/.test(v)
  ) {
    return 'Evening';
  }
  if (
    v.includes('night') ||
    v === 'c' ||
    v === 'shift c' ||
    /\b(?:11|23)\s*[-–to]+\s*0?7\b/.test(v)
  ) {
    return 'Night';
  }
  return '';
}

export function parseServerHourFromText(rawHour: string): number | null {
  const s = String(rawHour ?? '').trim();
  if (!s) return null;
  // Match time inside full datetime or standalone "HH:MM(:SS) AM/PM"
  const timeMatch = s.match(/(?:^|[\s,T])(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/i);
  if (timeMatch) {
    let hr = Number(timeMatch[1]);
    const ampm = timeMatch[3]?.toLowerCase();
    if (ampm === 'pm' && hr < 12) hr += 12;
    if (ampm === 'am' && hr === 12) hr = 0;
    if (Number.isFinite(hr) && hr >= 0 && hr <= 23) return hr;
  }
  // Match standalone hour like "15", "7 am", "3pm"
  const standaloneMatch = s.match(/^(\d{1,2})\s*(am|pm)?$/i);
  if (!standaloneMatch) return null;
  let hr = Number(standaloneMatch[1]);
  const ampm = standaloneMatch[2]?.toLowerCase();
  if (ampm === 'pm' && hr < 12) hr += 12;
  if (ampm === 'am' && hr === 12) hr = 0;
  if (!Number.isFinite(hr) || hr < 0 || hr > 23) return null;
  return hr;
}

export function hasExplicitTimeText(rawDateTime: string): boolean {
  return /\d{1,2}:\d{2}/.test(String(rawDateTime ?? ''));
}

export function resolveCanonicalServerShift(params: {
  explicitShift?: string;
  dhakaHour?: number;
  dateTimeText?: string;
  hourText?: string;
  cidShift?: 'Morning' | 'Evening' | 'Night' | '';
  agentShift?: 'Morning' | 'Evening' | 'Night' | '';
  agentName?: string;
  dhakaAssignHour?: number;
  assignTimeText?: string;
  fallbackShift?: 'Morning' | 'Evening' | 'Night';
}): 'Morning' | 'Evening' | 'Night' {
  const explicit = normalizeExplicitServerShift(params.explicitShift ?? '');
  if (explicit) return explicit;

  const dtText = String(params.dateTimeText ?? '');
  const hr = Number(params.dhakaHour ?? -1);
  if (hr >= 0 && hr <= 23 && (hr > 0 || hasExplicitTimeText(dtText))) {
    return resolveServerHourShift(hr);
  }

  const parsedTextHr =
    parseServerHourFromText(String(params.hourText ?? '')) ?? parseServerHourFromText(dtText);
  if (parsedTextHr !== null) {
    return resolveServerHourShift(parsedTextHr);
  }

  if (params.cidShift) return params.cidShift;
  if (params.agentShift) return params.agentShift;

  const agentTag = normalizeExplicitServerShift(params.agentName ?? '');
  if (agentTag) return agentTag;

  const aHr = Number(params.dhakaAssignHour ?? -1);
  const aText = String(params.assignTimeText ?? '');
  if (aHr >= 0 && aHr <= 23 && (aHr > 0 || hasExplicitTimeText(aText))) {
    return resolveServerHourShift(aHr);
  }

  return params.fallbackShift ?? 'Morning';
}

export function normalizeServerShift(raw: string, timestamp: number, dateTimeText = ''): string {
  const explicit = normalizeExplicitServerShift(raw);
  if (explicit) return explicit;
  if (timestamp > 0) {
    const hr = new Date(timestamp + DHAKA_OFFSET_MS).getUTCHours();
    if (hr > 0 || hasExplicitTimeText(dateTimeText)) {
      return resolveServerHourShift(hr);
    }
  }
  const parsedHr = parseServerHourFromText(dateTimeText);
  if (parsedHr !== null) return resolveServerHourShift(parsedHr);
  return 'Other';
}

export function isServerRecordNfcrOrComplaint(rec: {
  nfcrEscalated?: boolean;
  queryType?: string;
  callType?: string;
  complainType?: string;
  nfcrEscalatedRaw?: string;
}): boolean {
  if (rec.nfcrEscalated) return true;
  const nfcrRaw = String(rec.nfcrEscalatedRaw ?? '').trim().toLowerCase();
  if (nfcrRaw === 'yes' || nfcrRaw === 'true' || nfcrRaw === '1' || nfcrRaw === 'nfcr' || nfcrRaw.includes('escalat')) {
    return true;
  }
  const qt = String(rec.queryType ?? '').trim().toLowerCase();
  const ct = String(rec.callType ?? '').trim().toLowerCase();
  const cmp = String(rec.complainType ?? '').trim();
  if ((qt.includes('complain') || qt.includes('nfcr') || qt.includes('escalat')) && !qt.includes('general query')) {
    return true;
  }
  if ((ct.includes('complain') || ct.includes('nfcr') || ct.includes('escalat')) && !ct.includes('general query')) {
    return true;
  }
  if (isMeaningfulServerToken(cmp)) return true;
  return false;
}

export function computeServerSlaAssessment(
  params: {
    status: string;
    timestamp: number;
    assignTimestamp: number | null;
    solveTime?: string;
    logDate?: string;
  },
  nowMs = Date.now()
): {
  within72h: boolean;
  slaBucket: SlaBucket;
  elapsedHours: number;
  remainingHours: number;
} {
  const solved = isServerSolvedStatus(params.status);
  const solveParsed = params.solveTime
    ? parseServerFlexibleDateTime(params.solveTime, params.logDate?.slice(0, 7))
    : { timestamp: 0 };
  const solveTs = solveParsed.timestamp > 0 ? solveParsed.timestamp : 0;

  if (solved) {
    const endTs =
      solveTs > 0 && params.timestamp > 0 && solveTs >= params.timestamp
        ? solveTs
        : params.assignTimestamp !== null && params.timestamp > 0 && params.assignTimestamp > params.timestamp
          ? params.assignTimestamp
          : params.timestamp;
    const diffMs = params.timestamp > 0 && endTs > params.timestamp ? endTs - params.timestamp : 0;
    const elapsedHours = Number((diffMs / 3600000).toFixed(1));
    const breached = diffMs > SLA_WINDOW_MS;
    return {
      within72h: !breached,
      slaBucket: breached ? 'BREACHED_72H' : 'SOLVED',
      elapsedHours,
      remainingHours: 0,
    };
  }

  let anchorTs =
    params.timestamp > 0
      ? params.timestamp
      : params.assignTimestamp !== null && params.assignTimestamp > 0
        ? params.assignTimestamp
        : 0;

  if (anchorTs <= 0 && params.logDate && /^\d{4}-\d{2}-\d{2}$/.test(params.logDate)) {
    const [y, m, d] = params.logDate.split('-').map(Number);
    anchorTs = Date.UTC(y, m - 1, d, 23, 59, 59) - DHAKA_OFFSET_MS;
  }

  if (anchorTs <= 0) {
    return {
      within72h: true,
      slaBucket: 'WITHIN_48H',
      elapsedHours: 0,
      remainingHours: 72,
    };
  }

  const diffMs = Math.max(0, nowMs - anchorTs);
  const elapsedHours = Number((diffMs / 3600000).toFixed(1));
  const remainingHours = Number(((SLA_WINDOW_MS - diffMs) / 3600000).toFixed(1));
  if (diffMs > SLA_WINDOW_MS) {
    return {
      within72h: false,
      slaBucket: 'BREACHED_72H',
      elapsedHours,
      remainingHours,
    };
  }
  if (diffMs >= 48 * 3600 * 1000) {
    return {
      within72h: true,
      slaBucket: 'AT_RISK_48_72H',
      elapsedHours,
      remainingHours,
    };
  }
  return {
    within72h: true,
    slaBucket: 'WITHIN_48H',
    elapsedHours,
    remainingHours,
  };
}

export function isServerWithin72hSla(
  params: { status: string; timestamp: number; assignTimestamp: number | null; solveTime?: string; logDate?: string },
  nowMs = Date.now()
): boolean {
  return computeServerSlaAssessment(params, nowMs).within72h;
}

export function isServerSolvedStatus(status: string): boolean {
  const v = String(status ?? '').trim().toLowerCase();
  return v === 'solved' || v.includes('solv') || v.includes('resolv') || v.includes('clos') || v === 'done' || v === 'completed';
}

export function normalizeCanonicalLifecycleStatus(
  rawStatus: string,
  resolverName?: string
): CanonicalLifecycleStatus {
  const v = String(rawStatus ?? '').trim().toLowerCase();
  if (v === 'unassigned' || v === 'awaiting assignment' || v === 'un_assigned' || v.includes('unassign') || v.includes('awaiting assign')) {
    return 'UNASSIGNED';
  }
  if (isServerSolvedStatus(v)) {
    return 'SOLVED';
  }
  if (v.includes('hold')) {
    return 'HOLD';
  }
  if (v.includes('follow')) {
    return 'FOLLOW_UP';
  }
  if (v.includes('escal')) {
    return 'ESCALATED';
  }
  if (v.includes('prog') || v.includes('work') || v.includes('process') || v.includes('assign') || v === 'in_progress') {
    return 'IN_PROGRESS';
  }
  if (!v) {
    const cleanIr = resolverName ? normalizeServerAgentName(resolverName, 'Unassigned') : '';
    return cleanIr === 'Unassigned' ? 'UNASSIGNED' : 'PENDING';
  }
  if (v.includes('pend') || v.includes('open') || v.includes('wait')) {
    return 'PENDING';
  }
  return 'PENDING';
}

export function toDisplayLifecycleStatus(canonical: CanonicalLifecycleStatus): DisplayLifecycleStatus {
  switch (canonical) {
    case 'UNASSIGNED':
      return 'Unassigned';
    case 'IN_PROGRESS':
      return 'In Progress';
    case 'HOLD':
      return 'Hold';
    case 'FOLLOW_UP':
      return 'Follow-up';
    case 'ESCALATED':
      return 'Escalated';
    case 'SOLVED':
      return 'Solved';
    default:
      return 'Pending';
  }
}

export function normalizeServerStatus(raw: string): string {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return 'Pending';
  if (v === 'unassigned' || v === 'awaiting assignment' || v === 'un_assigned' || v.includes('unassign') || v.includes('awaiting assign')) return 'Unassigned';
  if (isServerSolvedStatus(v)) return 'Solved';
  if (v.includes('hold')) return 'Hold';
  if (v.includes('follow')) return 'Follow-up';
  if (v.includes('escal')) return 'Escalated';
  if (v.includes('prog') || v.includes('work') || v.includes('process') || v.includes('assign') || v === 'in_progress') return 'In Progress';
  if (v.includes('pend') || v.includes('open') || v.includes('wait')) return 'Pending';
  return raw.trim();
}

export function computeFirstActionAndResolutionMetrics(params: {
  assignTimestamp: number | null;
  firstActionAt?: number | null;
  solveTime?: string;
  monthKey?: string;
}): {
  firstActionAt: number | null;
  firstActionLagMinutes: number | null;
  firstActionLagLabel: string;
  resolutionMinutes: number | null;
  resolutionDurationLabel: string;
} {
  const firstActionAt =
    params.firstActionAt !== null && params.firstActionAt !== undefined && params.firstActionAt > 0
      ? Number(params.firstActionAt)
      : null;
  const assignTs =
    params.assignTimestamp !== null && params.assignTimestamp !== undefined && params.assignTimestamp > 0
      ? Number(params.assignTimestamp)
      : null;
  const firstActionLagMinutes =
    firstActionAt !== null && assignTs !== null && firstActionAt >= assignTs
      ? Math.round((firstActionAt - assignTs) / 60000)
      : null;
  const solveParsed = params.solveTime
    ? parseServerFlexibleDateTime(params.solveTime, params.monthKey)
    : { timestamp: 0 };
  const solveTs = solveParsed.timestamp > 0 ? solveParsed.timestamp : 0;
  const resolutionMinutes =
    solveTs > 0 && assignTs !== null && solveTs >= assignTs
      ? Math.round((solveTs - assignTs) / 60000)
      : null;

  return {
    firstActionAt,
    firstActionLagMinutes,
    firstActionLagLabel: formatServerLag(firstActionLagMinutes),
    resolutionMinutes,
    resolutionDurationLabel: formatServerLag(resolutionMinutes),
  };
}

export function applyEffectiveNfcrAction(
  n: NfcrLogRecord,
  action: IssueActionRecord | null | undefined,
  nowMs = Date.now()
): NfcrLogRecord {
  const rawSheetStatus = normalizeServerStatus(n.sheetStatus || n.status || 'Pending');
  const effectiveIr =
    action?.assignedIrOverride && action.assignedIrOverride.trim()
      ? normalizeServerAgentName(action.assignedIrOverride, 'Unassigned')
      : normalizeServerAgentName(n.issueResolver, 'Unassigned');

  const rawOverrideStatus = action?.statusOverride && action.statusOverride.trim() ? action.statusOverride.trim() : '';
  const chosenStatusRaw = rawOverrideStatus || rawSheetStatus;
  const canonicalStatus = normalizeCanonicalLifecycleStatus(chosenStatusRaw, effectiveIr);
  const effectiveStatus = toDisplayLifecycleStatus(canonicalStatus);
  const sla = computeServerSlaAssessment(
    {
      status: effectiveStatus,
      timestamp: n.timestamp,
      assignTimestamp: n.assignTimestamp,
      solveTime: n.solveTime,
      logDate: n.logDate,
    },
    nowMs
  );
  const slaStatus: NfcrLogRecord['slaStatus'] =
    canonicalStatus === 'SOLVED'
      ? 'SLA Met'
      : effectiveIr !== 'Unassigned' ||
          canonicalStatus === 'IN_PROGRESS' ||
          canonicalStatus === 'HOLD' ||
          canonicalStatus === 'FOLLOW_UP'
        ? 'In Progress'
        : 'Awaiting Assignment';
  const timing = computeFirstActionAndResolutionMetrics({
    assignTimestamp: n.assignTimestamp,
    firstActionAt: n.firstActionAt ?? action?.firstActionAt ?? null,
    solveTime: n.solveTime,
    monthKey: n.monthKey || n.logDate?.slice(0, 7),
  });

  return {
    ...n,
    sheetStatus: rawSheetStatus,
    issueResolver: effectiveIr,
    status: effectiveStatus,
    currentStatus: effectiveStatus,
    effectiveStatus,
    canonicalStatus,
    followUpAt: action?.followUpAt ?? null,
    assignedIrOverride: action?.assignedIrOverride || '',
    actionTag: action?.actionTag || '',
    actionNote: action?.actionNote || '',
    firstActionAt: timing.firstActionAt,
    firstActionLagMinutes: timing.firstActionLagMinutes,
    firstActionLagLabel: timing.firstActionLagLabel,
    resolutionMinutes: timing.resolutionMinutes,
    resolutionDurationLabel: timing.resolutionDurationLabel,
    slaCompliant: sla.within72h,
    slaBucket: sla.slaBucket,
    elapsedHours: sla.elapsedHours,
    slaStatus,
  };
}

export function formatServerLag(minutes: number | null): string {
  if (minutes === null || Number.isNaN(minutes)) return '—';
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hrs = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hrs >= 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  return `${hrs}h ${mins}m`;
}

function collapseServerHeader(h: string): string {
  return String(h ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normServerHeader(h: string): string {
  return collapseServerHeader(h).replace(/[^a-z0-9]/g, '');
}

export function findServerColIndex(headers: string[], candidates: string[], exclude: string[] = []): number {
  const collapsed = headers.map(collapseServerHeader);
  const normalized = collapsed.map((h) => h.replace(/[^a-z0-9]/g, ''));
  const isExcluded = (idx: number) =>
    idx !== -1 && exclude.length > 0 && exclude.some((ex) => normalized[idx]?.includes(ex));
  for (const cand of candidates) {
    const cc = collapseServerHeader(cand);
    const cn = normServerHeader(cand);
    const idxC = collapsed.indexOf(cc);
    if (idxC !== -1 && !isExcluded(idxC)) return idxC;
    const idxN = normalized.indexOf(cn);
    if (idxN !== -1 && !isExcluded(idxN)) return idxN;
  }
  for (const cand of candidates) {
    const cn = normServerHeader(cand);
    if (cn.length < 4) continue;
    const partial = normalized.findIndex((h) => h.includes(cn) && !exclude.some((ex) => h.includes(ex)));
    if (partial !== -1) return partial;
  }
  return -1;
}

function isMeaningfulServerToken(val: string): boolean {
  const v = val.trim().toLowerCase();
  if (!v) return false;
  return v !== '-' && v !== '—' && v !== 'none' && v !== 'n/a' && v !== 'na' && v !== 'null' && v !== 'no' && v !== 'general query';
}

export function isStaticServerCallDirection(val: string): boolean {
  const v = String(val ?? '').trim().toLowerCase();
  return !v || v === '—' || v === '-' || v === 'n/a' || v === 'na' || /^in[\s_-]*bound$/.test(v) || /^out[\s_-]*bound$/.test(v);
}

export function resolveEffectiveServerFcrCallType(
  callTypeRaw: string,
  queryTypeRaw: string,
  generalQueryRaw: string,
  complainTypeRaw: string
): string {
  const ct = String(callTypeRaw ?? '').trim();
  if (ct && !isStaticServerCallDirection(ct)) return ct;
  const qt = String(queryTypeRaw ?? '').trim();
  const gq = String(generalQueryRaw ?? '').trim();
  const cmp = String(complainTypeRaw ?? '').trim();
  if (gq && !isStaticServerCallDirection(gq) && (!qt || qt.toLowerCase() === 'general query')) return gq;
  if (
    cmp &&
    !isStaticServerCallDirection(cmp) &&
    !/^no$/i.test(cmp) &&
    (!qt || qt.toLowerCase().includes('complain') || qt.toLowerCase().includes('nfcr'))
  ) {
    return cmp;
  }
  if (qt && !isStaticServerCallDirection(qt)) return qt;
  if (gq && !isStaticServerCallDirection(gq)) return gq;
  if (cmp && !isStaticServerCallDirection(cmp) && !/^no$/i.test(cmp)) return cmp;
  return 'General Query';
}

function normalizeServerPhone(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (/^1[3-9]\d{8}$/.test(s)) return `0${s}`;
  return s;
}

function cellStr(row: unknown[], idx: number): string {
  if (idx < 0 || idx >= row.length) return '';
  const raw = row[idx];
  if (isSheetArtifactString(raw)) return '';
  return String(raw ?? '').trim();
}

function cellRaw(row: unknown[], idx: number): unknown {
  if (idx < 0 || idx >= row.length) return '';
  return row[idx];
}

export function colIndexToA1Letter(idx: number): string {
  let n = Math.max(0, Math.trunc(idx));
  let letters = '';
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

export function getBoundaryAnchorColIndices(headers: string[], db: 'all' | 'nfcr'): number[] {
  const cols = db === 'all' ? detectServerAllDbCols(headers) : detectServerNfcrCols(headers);
  const picked = [cols.date, cols.timestamp, cols.ibAgent, cols.cid].filter((i) => i >= 0);
  if (picked.length < 2 && cols.callerNumber >= 0 && !picked.includes(cols.callerNumber)) {
    picked.push(cols.callerNumber);
  }
  const unique = Array.from(new Set(picked)).slice(0, 4);
  if (unique.length === 0) {
    return [0, 1, 2, 3].filter((i) => i < Math.max(4, headers.length));
  }
  return unique;
}

export function isMeaningfulCell(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (isSheetArtifactString(val)) return false;
  return String(val).trim().length > 0;
}

export function isBlankSheetIdentityRow(row: unknown[], anchorIndices: number[]): boolean {
  if (!Array.isArray(row) || row.length === 0) return true;
  const validAnchors = anchorIndices.filter((idx) => idx >= 0);
  if (validAnchors.length > 0) {
    return validAnchors.every((idx) => !isMeaningfulCell(row[idx]));
  }
  return row.every((cell) => !isMeaningfulCell(cell));
}

export function computeTailRowsHash(rowCount: number, tailRows: unknown[][]): string {
  const payload = JSON.stringify({ rowCount, tailRows });
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 24);
}

export function computeServerImmutableRowHash(
  monthKey: string,
  tableName: 'all_fcr_logs' | 'nfcr_logs',
  rowIndex: number,
  rawDate: string,
  rawTimestamp: string,
  rawAgentName: string,
  rawUniqueId: string
): string {
  const input = [
    monthKey.trim(),
    tableName,
    String(rowIndex),
    rawDate.trim(),
    rawTimestamp.trim(),
    rawAgentName.trim().replace(/\s+/g, ' '),
    rawUniqueId.trim().toUpperCase(),
  ].join('|');
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 28);
}

export function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (csvText[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function detectServerAllDbCols(headers: string[]) {
  return {
    date: findServerColIndex(headers, ['date', 'calldate']),
    timestamp: findServerColIndex(headers, ['timestamp', 'calldatetime', 'datetime', 'calltime']),
    shift: findServerColIndex(headers, ['shift', 'dutyshift', 'workshift']),
    cid: findServerColIndex(headers, ['consignmentid', 'consignmentpaymentid', 'parcelid', 'cid', 'trackingid', 'parcel']),
    merchantId: findServerColIndex(headers, ['merchant id', 'merchantid', 'mid', 'sellerid', 'storeid', 'merchant'], ['ticket']),
    merchantTicketId: findServerColIndex(headers, ['merchant id / ticket id', 'merchantidticketid', 'ticketid']),
    callerNumber: findServerColIndex(headers, ['callersnumber', 'callernumber', 'callerphone', 'phone', 'mobile', 'contact', 'number']),
    ibAgent: findServerColIndex(headers, ['ibagent', 'inboundagent', 'agentname', 'agent', 'csr', 'handledby', 'executive', 'receivedby'], ['comment', 'remark', 'issuetaken']),
    callType: findServerColIndex(headers, ['calltype', 'typeofcall', 'interactiontype', 'category']),
    queryType: findServerColIndex(headers, ['querytype', 'query', 'subcategory', 'reason', 'issuetype'], ['general']),
    generalQuery: findServerColIndex(headers, ['generalquery', 'general query']),
    complainType: findServerColIndex(headers, ['complaintype', 'complainttype', 'complain'], ['takenby']),
    hub: findServerColIndex(headers, ['responsiblehub', 'hub', 'hubname', 'branch', 'station']),
    nfcrEscalated: findServerColIndex(headers, ['nfcrescalated', 'nfcr', 'escalated', 'escalation', 'isnfcr']),
    ibComments: findServerColIndex(headers, ['ibcomments', 'ibcomment', 'customerfeedback', 'comments', 'ibremarks', 'feedback']),
    irRemarks: findServerColIndex(headers, ['irremarks', 'irremark', 'remarks', 'remark', 'actiontaken', 'resolverremarks', 'irnote']),
    emailAddress: findServerColIndex(headers, ['emailaddress', 'email']),
  };
}

export function detectServerNfcrCols(headers: string[]) {
  return {
    date: findServerColIndex(headers, ['date', 'calldate']),
    timestamp: findServerColIndex(headers, ['timestamp', 'calldatetime', 'datetime', 'calltime']),
    liveAssignTime: findServerColIndex(headers, ['assigntime', 'issuetakentime', 'handovertime', 'liveassigntime', 'assignedat', 'handofftime', 'assigndate']),
    workUpdateTime: findServerColIndex(headers, ['workupdatetime', 'firstworkaction', 'firstactiontime', 'actiontimestamp', 'updatetimestamp']),
    hour: findServerColIndex(headers, ['hour', 'hr']),
    cid: findServerColIndex(headers, ['consignment/payment id', 'consignmentpaymentid', 'consignmentid', 'parcelid', 'cid', 'trackingid', 'parcel']),
    merchantId: findServerColIndex(headers, ['merchant id', 'merchantid', 'mid', 'merchant', 'sellerid'], ['ticket']),
    callerNumber: findServerColIndex(headers, ['callersnumber', 'callernumber', 'callerphone', 'phone', 'mobile', 'contact']),
    emailAddress: findServerColIndex(headers, ['emailaddress', 'email']),
    ibAgent: findServerColIndex(headers, ['ibagent', 'inboundagent', 'agentname', 'agent', 'csr', 'handledby', 'executive', 'receivedby', 'raisedby'], ['comment', 'remark', 'issuetaken']),
    callType: findServerColIndex(headers, ['calltype', 'typeofcall', 'interactiontype']),
    queryType: findServerColIndex(headers, ['querytype', 'query'], ['general']),
    generalQuery: findServerColIndex(headers, ['generalquery']),
    issueResolver: findServerColIndex(headers, ['issuetakenby', 'issueresolver', 'iragent', 'irname', 'resolver', 'assignedto', 'resolvedby', 'ir'], ['remark', 'comment', 'note', 'status']),
    complainType: findServerColIndex(headers, ['complaintype', 'complainttype', 'complain', 'issue'], ['takenby', 'resolver']),
    ibComments: findServerColIndex(headers, ['ibcomments', 'ibcomment', 'comments', 'customerfeedback']),
    hub: findServerColIndex(headers, ['responsiblehub', 'hub', 'hubname', 'branch', 'station']),
    division: findServerColIndex(headers, ['division', 'region']),
    zone: findServerColIndex(headers, ['zone', 'area']),
    currentStatus: findServerColIndex(headers, ['currentstatus', 'status', 'state', 'resolutionstatus'], ['feedback', 'feedbackcall', 'feedbackstatus', 'callback']),
    feedbackCallStatus: findServerColIndex(headers, ['feedbackcallstatus', 'feedbackcall', 'feedbackstatus', 'callbackstatus', 'fcstatus']),
    irRemarks: findServerColIndex(headers, ['irremarks', 'remarks', 'remark', 'actiontaken', 'resolutionnote'], ['ibcomment', 'ibremark']),
    category: findServerColIndex(headers, ['category']),
    shift: findServerColIndex(headers, ['shift', 'dutyshift', 'workshift']),
    solveTime: findServerColIndex(headers, ['solvetime', 'solvedat', 'resolutiontime', 'resolvedat', 'completedat', 'closedat'], ['lag']),
  };
}

export function mapServerAllDbBatch(
  headers: string[],
  dataRows: unknown[][],
  monthKey: string,
  sourceTabKey: string,
  startSheetRowNum = 2
): AllFcrLogRecord[] {
  const col = detectServerAllDbCols(headers);
  const out: AllFcrLogRecord[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const sheetRowNum = startSheetRowNum + i;
    const rawDateVal = cellRaw(row, col.date);
    const rawDateStr = cellStr(row, col.date);
    const rawTsVal = cellRaw(row, col.timestamp);
    const rawTsStr = cellStr(row, col.timestamp);
    const rawCid = cellStr(row, col.cid);
    const rawPhone = normalizeServerPhone(cellStr(row, col.callerNumber));
    const merchantRaw = cellStr(row, col.merchantId);
    const merchantTicketRaw = cellStr(row, col.merchantTicketId);
    const rawAgent = cellStr(row, col.ibAgent);
    if (!rawDateStr && !rawTsStr && !rawCid && !rawPhone && !rawAgent) continue;

    const parsedDate = parseServerSheetDate(rawDateVal, rawTsVal, monthKey);
    if (!parsedDate.dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(parsedDate.dateIso)) continue;
    const dateIso = parsedDate.dateIso;
    const queryTypeRaw = cellStr(row, col.queryType);
    const queryTypeLower = queryTypeRaw.toLowerCase();
    const generalQueryRaw = cellStr(row, col.generalQuery);
    const complainTypeRaw = cellStr(row, col.complainType);
    const callTypeRaw = cellStr(row, col.callType);
    const effectiveCallType = resolveEffectiveServerFcrCallType(
      callTypeRaw,
      queryTypeRaw,
      generalQueryRaw,
      complainTypeRaw
    );
    const nfcrRaw = cellStr(row, col.nfcrEscalated);
    const nfcrLower = nfcrRaw.toLowerCase();
    const explicitNfcr = nfcrLower === 'yes' || nfcrLower === 'true' || nfcrLower === '1' || nfcrLower === 'nfcr' || nfcrLower.includes('escalat');
    const querySignalsComplain =
      (queryTypeLower.includes('complain') || queryTypeLower.includes('nfcr') || queryTypeLower.includes('escalat')) &&
      !queryTypeLower.includes('general query');
    const nfcrEscalated = explicitNfcr || querySignalsComplain || isMeaningfulServerToken(complainTypeRaw);

    const uniqueId = rawCid || rawPhone || merchantRaw || merchantTicketRaw || String(sheetRowNum);
    const rowHash = computeServerImmutableRowHash(
      monthKey,
      'all_fcr_logs',
      sheetRowNum,
      rawDateStr,
      rawTsStr,
      rawAgent,
      uniqueId
    );
    const agentName = normalizeServerAgentName(rawAgent, 'Unassigned');
    const hubName = cellStr(row, col.hub) || 'Unassigned';

    out.push({
      id: rowHash,
      rowHash,
      monthKey,
      rowIndex: sheetRowNum,
      logDate: dateIso,
      dateIso,
      dateTime: parsedDate.formatted || rawTsStr || rawDateStr,
      timestamp: parsedDate.timestamp,
      shift: normalizeServerShift(
        cellStr(row, col.shift),
        parsedDate.timestamp,
        parsedDate.formatted || rawTsStr || rawDateStr
      ),
      cid: rawCid.toUpperCase(),
      merchantId: (merchantRaw || merchantTicketRaw).toUpperCase(),
      phone: rawPhone,
      callerNumber: rawPhone,
      agentName,
      ibAgent: agentName,
      callType: effectiveCallType,
      queryType: queryTypeRaw || '—',
      generalQuery: generalQueryRaw,
      complainType: complainTypeRaw,
      hubName,
      hub: hubName,
      nfcrEscalated,
      nfcrEscalatedRaw: nfcrRaw || (nfcrEscalated ? 'Yes' : 'No'),
      ibComments: cellStr(row, col.ibComments),
      irRemarks: cellStr(row, col.irRemarks),
      emailAddress: cellStr(row, col.emailAddress),
      merchantTicketId: merchantTicketRaw,
      sourceTabKey,
    });
  }
  return out;
}

export function mapServerNfcrBatch(
  headers: string[],
  dataRows: unknown[][],
  monthKey: string,
  sourceTabKey: string,
  startSheetRowNum = 2
): NfcrLogRecord[] {
  const col = detectServerNfcrCols(headers);
  const out: NfcrLogRecord[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const sheetRowNum = startSheetRowNum + i;
    const rawDateVal = cellRaw(row, col.date);
    const rawDateStr = cellStr(row, col.date);
    const rawTsVal = cellRaw(row, col.timestamp);
    const rawTsStr = cellStr(row, col.timestamp);
    const rawCid = cellStr(row, col.cid);
    const rawPhone = normalizeServerPhone(cellStr(row, col.callerNumber));
    const merchantRaw = cellStr(row, col.merchantId);
    const rawAgent = cellStr(row, col.ibAgent);
    if (!rawDateStr && !rawTsStr && !rawCid && !rawPhone && !rawAgent) continue;

    const parsedCall = parseServerSheetDate(rawDateVal, rawTsVal, monthKey);
    if (!parsedCall.dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(parsedCall.dateIso)) continue;
    const dateIso = parsedCall.dateIso;

    const rawAssignVal = cellRaw(row, col.liveAssignTime);
    const rawAssignStr = cellStr(row, col.liveAssignTime);
    const parsedAssign = parseServerFlexibleDateTime(rawAssignVal, monthKey);
    const assignTs = parsedAssign.timestamp > 0 ? parsedAssign.timestamp : null;
    const rawWorkUpdate = cellRaw(row, col.workUpdateTime);
    const parsedWorkUpdate = parseServerFlexibleDateTime(rawWorkUpdate, monthKey);
    const rawSolveVal = cellRaw(row, col.solveTime);
    const rawSolveStr = cellStr(row, col.solveTime);
    const parsedSolve = rawSolveStr ? parseServerFlexibleDateTime(rawSolveVal, monthKey) : { timestamp: 0, dateIso: '', formatted: '' };
    const solveTime = parsedSolve.formatted || rawSolveStr || '';
    const lagMin =
      parsedCall.timestamp > 0 && assignTs !== null && assignTs >= parsedCall.timestamp
        ? Math.round((assignTs - parsedCall.timestamp) / 60000)
        : null;

    const issueResolver = normalizeServerAgentName(cellStr(row, col.issueResolver), 'Unassigned');
    const currentStatus = normalizeServerStatus(cellStr(row, col.currentStatus));
    const solved = isServerSolvedStatus(currentStatus);
    const slaStatus: 'SLA Met' | 'In Progress' | 'Awaiting Assignment' = solved
      ? 'SLA Met'
      : issueResolver !== 'Unassigned'
        ? 'In Progress'
        : 'Awaiting Assignment';

    let hubName = cellStr(row, col.hub);
    let division = cellStr(row, col.division);
    const zone = cellStr(row, col.zone);
    if (hubName.includes('/') && !division) {
      const [h, d] = hubName.split('/').map((s) => s.trim());
      hubName = h || hubName;
      division = d || '';
    }
    if (!hubName && zone) hubName = zone;
    hubName = hubName || 'Unassigned';

    const uniqueId = rawCid || rawPhone || merchantRaw || String(sheetRowNum);
    const rowHash = computeServerImmutableRowHash(
      monthKey,
      'nfcr_logs',
      sheetRowNum,
      rawDateStr,
      rawTsStr,
      rawAgent,
      uniqueId
    );
    const agentName = normalizeServerAgentName(rawAgent, 'Unassigned');
    const explicitShift = normalizeExplicitServerShift(cellStr(row, col.shift));
    const hourText = cellStr(row, col.hour);
    const callDtFormatted = parsedCall.formatted || rawTsStr || rawDateStr;
    const callDhakaHr =
      parsedCall.timestamp > 0 ? new Date(parsedCall.timestamp + DHAKA_OFFSET_MS).getUTCHours() : -1;
    const preResolvedShift =
      explicitShift ||
      (callDhakaHr >= 0 && (callDhakaHr > 0 || hasExplicitTimeText(callDtFormatted))
        ? resolveServerHourShift(callDhakaHr)
        : '') ||
      (() => {
        const phr = parseServerHourFromText(hourText) ?? parseServerHourFromText(callDtFormatted);
        return phr !== null ? resolveServerHourShift(phr) : '';
      })();
    const slaCompliant = isServerWithin72hSla({
      status: currentStatus,
      timestamp: parsedCall.timestamp,
      assignTimestamp: parsedSolve.timestamp > 0 ? parsedSolve.timestamp : assignTs,
      logDate: dateIso,
    });

    const irRemarksText = cellStr(row, col.irRemarks);
    const canonicalInit = normalizeCanonicalLifecycleStatus(currentStatus, issueResolver);
    const initialFirstActionAt =
      parsedWorkUpdate.timestamp > 0
        ? parsedWorkUpdate.timestamp
        : canonicalInit === 'SOLVED' && parsedSolve.timestamp > 0
          ? parsedSolve.timestamp
          : canonicalInit === 'IN_PROGRESS' ||
              canonicalInit === 'HOLD' ||
              canonicalInit === 'FOLLOW_UP' ||
              canonicalInit === 'ESCALATED' ||
              irRemarksText.trim().length > 0
            ? Date.now()
            : null;
    const timingInit = computeFirstActionAndResolutionMetrics({
      assignTimestamp: assignTs,
      firstActionAt: initialFirstActionAt,
      solveTime,
      monthKey,
    });

    out.push({
      id: rowHash,
      rowHash,
      monthKey,
      rowIndex: sheetRowNum,
      logDate: dateIso,
      dateIso,
      callDateTime: callDtFormatted,
      timestamp: parsedCall.timestamp,
      liveAssignTime: parsedAssign.formatted || rawAssignStr || '—',
      assignTimestamp: assignTs,
      firstActionAt: timingInit.firstActionAt,
      firstActionLagMinutes: timingInit.firstActionLagMinutes,
      resolutionMinutes: timingInit.resolutionMinutes,
      solveTime,
      handoffLagMinutes: lagMin,
      handoffLagLabel: formatServerLag(lagMin),
      slaStatus,
      slaCompliant,
      cid: rawCid.toUpperCase(),
      merchantId: merchantRaw.toUpperCase(),
      phone: rawPhone,
      callerNumber: rawPhone,
      agentName,
      ibAgent: agentName,
      issueResolver,
      complainType: cellStr(row, col.complainType) || 'Unspecified',
      hubName,
      hub: hubName,
      division: division || '—',
      zone,
      status: currentStatus,
      currentStatus,
      feedbackCallStatus: cellStr(row, col.feedbackCallStatus) || '—',
      irRemarks: irRemarksText,
      category: cellStr(row, col.category),
      hour: hourText,
      emailAddress: cellStr(row, col.emailAddress),
      generalQuery: cellStr(row, col.generalQuery),
      ibComments: cellStr(row, col.ibComments),
      queryType: cellStr(row, col.queryType),
      callType: cellStr(row, col.callType),
      shift: preResolvedShift,
      sourceTabKey,
    });
  }
  return out;
}

export function mapServerEvents(allMatches: AllFcrLogRecord[], nfcrMatches: NfcrLogRecord[]) {
  const events: Array<Record<string, unknown>> = [];
  for (const r of allMatches) {
    events.push({
      id: `all_${r.id}`,
      source: 'All DB',
      timestamp: r.timestamp,
      dateTime: r.dateTime,
      complainOrCallType: r.complainType || r.callType,
      queryType: r.queryType,
      status: r.nfcrEscalated ? 'Escalated' : 'FCR Resolved',
      ibAgent: r.agentName,
      issueResolver: '—',
      callerNumber: r.phone,
      ibComments: r.ibComments,
      irRemarks: r.irRemarks,
      feedbackCallStatus: '—',
      hub: r.hubName,
      division: '—',
      shift: resolveCanonicalServerShift({
        explicitShift: r.shift,
        dhakaHour: r.timestamp > 0 ? new Date(r.timestamp + DHAKA_OFFSET_MS).getUTCHours() : -1,
        dateTimeText: r.dateTime,
        agentName: r.agentName,
      }),
      liveAssignTime: '—',
      handoffLagLabel: '—',
      slaStatus: 'FCR',
      nfcrEscalated: r.nfcrEscalated,
      emailAddress: r.emailAddress,
      generalQuery: r.generalQuery,
      merchantTicketId: r.merchantTicketId,
      complainType: r.complainType,
    });
  }

  for (const n of nfcrMatches) {
    const timing = computeFirstActionAndResolutionMetrics({
      assignTimestamp: n.assignTimestamp,
      firstActionAt: n.firstActionAt,
      solveTime: n.solveTime,
      monthKey: n.monthKey || n.logDate?.slice(0, 7),
    });
    events.push({
      id: `nfcr_${n.id}`,
      source: 'NFCR',
      timestamp: n.timestamp,
      dateTime: n.callDateTime,
      complainOrCallType: n.complainType || n.callType || 'NFCR Escalation',
      queryType: n.queryType || 'NFCR Escalation',
      status: n.effectiveStatus || n.status,
      sheetStatus: n.sheetStatus || n.status,
      effectiveStatus: n.effectiveStatus || n.status,
      canonicalStatus: n.canonicalStatus,
      followUpAt: n.followUpAt ?? null,
      ibAgent: n.agentName,
      issueResolver: n.issueResolver,
      callerNumber: n.phone,
      ibComments: n.ibComments || '',
      irRemarks: n.irRemarks,
      feedbackCallStatus: n.feedbackCallStatus,
      hub: n.hubName,
      division: n.division,
      shift: resolveCanonicalServerShift({
        explicitShift: n.shift ?? '',
        dhakaHour: n.timestamp > 0 ? new Date(n.timestamp + DHAKA_OFFSET_MS).getUTCHours() : -1,
        dateTimeText: n.callDateTime,
        hourText: n.hour,
        agentName: n.agentName,
        dhakaAssignHour:
          n.assignTimestamp && n.assignTimestamp > 0
            ? new Date(n.assignTimestamp + DHAKA_OFFSET_MS).getUTCHours()
            : -1,
        assignTimeText: n.liveAssignTime,
      }),
      liveAssignTime: n.liveAssignTime,
      handoffLagLabel: n.handoffLagLabel,
      firstActionAt: timing.firstActionAt,
      firstActionLagMinutes: timing.firstActionLagMinutes,
      firstActionLagLabel: timing.firstActionLagLabel,
      resolutionMinutes: timing.resolutionMinutes,
      resolutionDurationLabel: timing.resolutionDurationLabel,
      solveTime: n.solveTime || '',
      slaStatus: n.slaStatus,
      slaCompliant: n.slaCompliant,
      slaBucket: n.slaBucket,
      elapsedHours: n.elapsedHours,
      nfcrEscalated: true,
      zone: n.zone,
      category: n.category,
      hour: n.hour,
      emailAddress: n.emailAddress,
      generalQuery: n.generalQuery,
      complainType: n.complainType,
    });
  }

  events.sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
  return events;
}
