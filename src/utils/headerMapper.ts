import type { AllDbRecord, DatabaseKind, NfcrRecord, SlaState } from '../types/ops';
import { getDhakaHour, parseFlexibleDateTime, parseSheetDate } from './datePeriod';

function collapseHeader(h: string): string {
  return String(h ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normHeader(h: string): string {
  return collapseHeader(h).replace(/[^a-z0-9]/g, '');
}

function findColIndex(
  headers: string[],
  candidates: string[],
  excludeSubstrings: string[] = []
): number {
  const collapsed = headers.map(collapseHeader);
  const normalized = collapsed.map((h) => h.replace(/[^a-z0-9]/g, ''));

  for (const cand of candidates) {
    const candCollapsed = collapseHeader(cand);
    const candNorm = normHeader(cand);
    const exactCollapsed = collapsed.indexOf(candCollapsed);
    if (exactCollapsed !== -1) return exactCollapsed;
    const exact = normalized.indexOf(candNorm);
    if (exact !== -1) return exact;
  }

  for (const cand of candidates) {
    const candNorm = normHeader(cand);
    if (candNorm.length < 4) continue;
    const partial = normalized.findIndex(
      (h) => h.includes(candNorm) && !excludeSubstrings.some((ex) => h.includes(ex))
    );
    if (partial !== -1) return partial;
  }
  return -1;
}

export function normalizeAgentName(raw: string, fallback = 'Unassigned'): string {
  const cleaned = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (
    !cleaned ||
    cleaned === '-' ||
    cleaned === '—' ||
    /^n\/?a$/i.test(cleaned) ||
    /^none$/i.test(cleaned)
  ) {
    return fallback;
  }
  return cleaned;
}

export function normalizeAgentKey(raw: string): string {
  return normalizeAgentName(raw, 'Unassigned').toLowerCase();
}

export function computeImmutableRowHash(parts: {
  monthKey: string;
  tableName: 'all_fcr_logs' | 'nfcr_logs';
  rowIndex: number;
  rawDate: string;
  rawTimestamp: string;
  rawAgentName: string;
  rawUniqueId: string;
}): string {
  const str = [
    parts.monthKey,
    parts.tableName,
    String(parts.rowIndex),
    parts.rawDate.trim(),
    parts.rawTimestamp.trim(),
    parts.rawAgentName.trim().replace(/\s+/g, ' ').toLowerCase(),
    parts.rawUniqueId.trim().toUpperCase(),
  ].join('|');

  let h1 = 2166136261;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619);
    h2 ^= ch + ((i & 7) << 3);
    h2 = Math.imul(h2, 2654435761);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeShift(raw: string, timestamp: number): string {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v.includes('morn') || v === 'a' || v === 'day') return 'Morning';
  if (v.includes('even') || v.includes('aft') || v === 'b') return 'Evening';
  if (v.includes('night') || v === 'c') return 'Night';
  if (timestamp > 0) {
    const hr = getDhakaHour(timestamp);
    if (hr >= 7 && hr < 15) return 'Morning';
    if (hr >= 15 && hr < 23) return 'Evening';
    return 'Night';
  }
  return raw?.trim() || 'Other';
}

export function isSolvedStatus(status: string): boolean {
  const v = String(status ?? '').trim().toLowerCase();
  return (
    v === 'solved' ||
    v.includes('solv') ||
    v.includes('resolv') ||
    v.includes('clos') ||
    v === 'done' ||
    v === 'completed'
  );
}

export function normalizeStatus(raw: string): string {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return 'Pending';
  if (isSolvedStatus(v)) return 'Solved';
  if (v.includes('follow')) return 'Follow Up';
  if (v.includes('prog') || v.includes('work') || v.includes('assign')) return 'In Progress';
  if (v.includes('pend') || v.includes('open') || v.includes('wait') || v.includes('hold')) return 'Pending';
  return raw.trim();
}

export function formatLag(minutes: number | null): string {
  if (minutes === null || Number.isNaN(minutes)) return '—';
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hrs = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remH = hrs % 24;
    return `${days}d ${remH}h`;
  }
  return `${hrs}h ${mins}m`;
}

export function computeSla(
  currentStatus: string,
  issueResolver: string,
  callTs: number,
  assignTs: number | null
): { slaStatus: SlaState; slaCompliant: boolean } {
  const SLA_WINDOW_MS = 72 * 3600 * 1000;
  if (isSolvedStatus(currentStatus)) {
    if (callTs > 0 && assignTs !== null && assignTs > callTs) {
      const diffMs = assignTs - callTs;
      return {
        slaStatus: 'SLA Met',
        slaCompliant: diffMs <= SLA_WINDOW_MS,
      };
    }
    return { slaStatus: 'SLA Met', slaCompliant: true };
  }

  const anchorTs = callTs > 0 ? callTs : assignTs !== null && assignTs > 0 ? assignTs : 0;
  const within72h = anchorTs > 0 ? Date.now() - anchorTs <= SLA_WINDOW_MS : true;
  const resolvedName = normalizeAgentName(issueResolver, 'Unassigned');
  if (resolvedName !== 'Unassigned') {
    return { slaStatus: 'In Progress', slaCompliant: within72h };
  }

  return { slaStatus: 'Awaiting Assignment', slaCompliant: within72h };
}

export interface AllDbColumnMap {
  dateCol: number;
  timestampCol: number;
  shift: number;
  cid: number;
  merchantId: number;
  merchantTicketId: number;
  callerNumber: number;
  ibAgent: number;
  callType: number;
  queryType: number;
  generalQuery: number;
  complainType: number;
  hub: number;
  nfcrEscalated: number;
  ibComments: number;
  irRemarks: number;
  emailAddress: number;
}

export function detectAllDbColumns(headers: string[]): AllDbColumnMap {
  return {
    dateCol: findColIndex(headers, ['date', 'calldate']),
    timestampCol: findColIndex(headers, ['timestamp', 'calldatetime', 'datetime', 'calltime']),
    shift: findColIndex(headers, ['shift', 'dutyshift', 'workshift']),
    cid: findColIndex(headers, ['consignmentid', 'consignmentpaymentid', 'parcelid', 'cid', 'trackingid', 'parcel']),
    merchantId: findColIndex(
      headers,
      ['merchant id', 'merchantid', 'mid', 'sellerid', 'storeid', 'merchant'],
      ['ticket']
    ),
    merchantTicketId: findColIndex(headers, ['merchant id / ticket id', 'merchantidticketid', 'ticketid']),
    callerNumber: findColIndex(headers, ['callersnumber', 'callernumber', 'callerphone', 'phone', 'mobile', 'contact', 'number']),
    ibAgent: findColIndex(
      headers,
      ['ibagent', 'inboundagent', 'agentname', 'agent', 'csr', 'handledby', 'executive', 'receivedby'],
      ['comment', 'remark', 'issuetaken']
    ),
    callType: findColIndex(headers, ['calltype', 'typeofcall', 'interactiontype', 'category']),
    queryType: findColIndex(headers, ['querytype', 'query', 'subcategory', 'reason', 'issuetype'], ['general']),
    generalQuery: findColIndex(headers, ['generalquery', 'general query']),
    complainType: findColIndex(headers, ['complaintype', 'complainttype', 'complain'], ['takenby']),
    hub: findColIndex(headers, ['responsiblehub', 'hub', 'hubname', 'branch', 'station']),
    nfcrEscalated: findColIndex(headers, ['nfcrescalated', 'nfcr', 'escalated', 'escalation', 'isnfcr']),
    ibComments: findColIndex(headers, ['ibcomments', 'ibcomment', 'customerfeedback', 'comments', 'ibremarks', 'feedback']),
    irRemarks: findColIndex(headers, ['irremarks', 'irremark', 'remarks', 'remark', 'actiontaken', 'resolverremarks', 'irnote']),
    emailAddress: findColIndex(headers, ['emailaddress', 'email']),
  };
}

export interface NfcrColumnMap {
  dateCol: number;
  timestampCol: number;
  liveAssignTime: number;
  hour: number;
  cid: number;
  merchantId: number;
  callerNumber: number;
  emailAddress: number;
  ibAgent: number;
  callType: number;
  queryType: number;
  generalQuery: number;
  issueResolver: number;
  complainType: number;
  ibComments: number;
  hub: number;
  division: number;
  zone: number;
  currentStatus: number;
  feedbackCallStatus: number;
  irRemarks: number;
  category: number;
  solveTime: number;
}

export function detectNfcrColumns(headers: string[]): NfcrColumnMap {
  return {
    dateCol: findColIndex(headers, ['date', 'calldate']),
    timestampCol: findColIndex(headers, ['timestamp', 'calldatetime', 'datetime', 'calltime']),
    liveAssignTime: findColIndex(headers, ['liveassigntime', 'assigntime', 'assignedat', 'handofftime', 'assigndate']),
    hour: findColIndex(headers, ['hour', 'hr']),
    cid: findColIndex(headers, ['consignment/payment id', 'consignmentpaymentid', 'consignmentid', 'parcelid', 'cid', 'trackingid', 'parcel']),
    merchantId: findColIndex(headers, ['merchant id', 'merchantid', 'mid', 'merchant', 'sellerid'], ['ticket']),
    callerNumber: findColIndex(headers, ['callersnumber', 'callernumber', 'callerphone', 'phone', 'mobile', 'contact']),
    emailAddress: findColIndex(headers, ['emailaddress', 'email']),
    ibAgent: findColIndex(
      headers,
      ['ibagent', 'inboundagent', 'agentname', 'agent', 'csr', 'handledby', 'executive', 'receivedby', 'raisedby'],
      ['comment', 'remark', 'issuetaken']
    ),
    callType: findColIndex(headers, ['calltype', 'typeofcall', 'interactiontype']),
    queryType: findColIndex(headers, ['querytype', 'query'], ['general']),
    generalQuery: findColIndex(headers, ['generalquery']),
    issueResolver: findColIndex(
      headers,
      ['issuetakenby', 'issueresolver', 'iragent', 'irname', 'resolver', 'assignedto', 'resolvedby', 'ir'],
      ['remark', 'comment', 'note', 'status']
    ),
    complainType: findColIndex(headers, ['complaintype', 'complainttype', 'complain', 'issue'], ['takenby', 'resolver']),
    ibComments: findColIndex(headers, ['ibcomments', 'ibcomment', 'comments', 'customerfeedback']),
    hub: findColIndex(headers, ['responsiblehub', 'hub', 'hubname', 'branch', 'station']),
    division: findColIndex(headers, ['division', 'region']),
    zone: findColIndex(headers, ['zone', 'area']),
    currentStatus: findColIndex(headers, ['currentstatus', 'status', 'state', 'resolutionstatus'], ['feedback']),
    feedbackCallStatus: findColIndex(headers, ['feedbackcallstatus', 'feedbackcall', 'feedbackstatus', 'callbackstatus', 'fcstatus']),
    irRemarks: findColIndex(headers, ['irremarks', 'remarks', 'remark', 'actiontaken', 'resolutionnote'], ['ibcomment', 'ibremark']),
    category: findColIndex(headers, ['category']),
    solveTime: findColIndex(headers, ['solvetime', 'solvedat', 'resolutiontime', 'resolvedat', 'completedat', 'closedat'], ['lag']),
  };
}

function cell(row: unknown[], idx: number): string {
  if (idx < 0 || idx >= row.length) return '';
  return String(row[idx] ?? '').trim();
}

function rawCell(row: unknown[], idx: number): unknown {
  if (idx < 0 || idx >= row.length) return '';
  return row[idx];
}

function normalizePhoneCell(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (/^1[3-9]\d{8}$/.test(s)) return `0${s}`;
  return s;
}

function isMeaningfulToken(val: string): boolean {
  const v = val.trim().toLowerCase();
  if (!v) return false;
  return (
    v !== '-' &&
    v !== '—' &&
    v !== 'none' &&
    v !== 'n/a' &&
    v !== 'na' &&
    v !== 'null' &&
    v !== 'no' &&
    v !== 'general query'
  );
}

function isStaticCallDirection(val: string): boolean {
  const v = String(val ?? '').trim().toLowerCase();
  return !v || v === '—' || v === '-' || v === 'n/a' || v === 'na' || /^in[\s_-]*bound$/.test(v) || /^out[\s_-]*bound$/.test(v);
}

function resolveEffectiveFcrCallType(
  callTypeRaw: string,
  queryTypeRaw: string,
  generalQueryRaw: string,
  complainTypeRaw: string
): string {
  const ct = String(callTypeRaw ?? '').trim();
  if (ct && !isStaticCallDirection(ct)) return ct;
  const qt = String(queryTypeRaw ?? '').trim();
  const gq = String(generalQueryRaw ?? '').trim();
  const cmp = String(complainTypeRaw ?? '').trim();
  if (gq && !isStaticCallDirection(gq) && (!qt || qt.toLowerCase() === 'general query')) return gq;
  if (
    cmp &&
    !isStaticCallDirection(cmp) &&
    !/^no$/i.test(cmp) &&
    (!qt || qt.toLowerCase().includes('complain') || qt.toLowerCase().includes('nfcr'))
  ) {
    return cmp;
  }
  if (qt && !isStaticCallDirection(qt)) return qt;
  if (gq && !isStaticCallDirection(gq)) return gq;
  if (cmp && !isStaticCallDirection(cmp) && !/^no$/i.test(cmp)) return cmp;
  return 'General Query';
}

export function mapAllDbRow(
  row: unknown[],
  colMap: AllDbColumnMap,
  monthKey: string,
  rowIndex: number
): AllDbRecord | null {
  const rawDateVal = rawCell(row, colMap.dateCol);
  const rawDateStr = cell(row, colMap.dateCol);
  const rawTsVal = rawCell(row, colMap.timestampCol);
  const rawTsStr = cell(row, colMap.timestampCol);
  const rawCid = cell(row, colMap.cid);
  const rawPhone = normalizePhoneCell(cell(row, colMap.callerNumber));
  if (!rawDateStr && !rawTsStr && !rawCid && !rawPhone) return null;

  const parsedDate = parseSheetDate(rawDateVal, rawTsVal, monthKey);
  if (!parsedDate.dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(parsedDate.dateIso)) return null;
  const dateIso = parsedDate.dateIso;

  const queryTypeRaw = cell(row, colMap.queryType);
  const queryTypeLower = queryTypeRaw.toLowerCase();
  const generalQueryRaw = cell(row, colMap.generalQuery);
  const complainTypeRaw = cell(row, colMap.complainType);
  const effectiveCallType = resolveEffectiveFcrCallType(
    cell(row, colMap.callType),
    queryTypeRaw,
    generalQueryRaw,
    complainTypeRaw
  );
  const merchantRaw = cell(row, colMap.merchantId);
  const merchantTicketRaw = cell(row, colMap.merchantTicketId);
  const effectiveMerchant = merchantRaw || merchantTicketRaw;
  const rawAgent = cell(row, colMap.ibAgent);

  const nfcrRaw = cell(row, colMap.nfcrEscalated);
  const nfcrLower = nfcrRaw.toLowerCase();
  const explicitNfcr =
    nfcrLower === 'yes' ||
    nfcrLower === 'true' ||
    nfcrLower === '1' ||
    nfcrLower === 'nfcr' ||
    nfcrLower.includes('escalat');

  const querySignalsComplain =
    (queryTypeLower.includes('complain') ||
      queryTypeLower.includes('nfcr') ||
      queryTypeLower.includes('escalat')) &&
    !queryTypeLower.includes('general query');

  const complainColSignalsNfcr = isMeaningfulToken(complainTypeRaw);
  const nfcrEscalated = explicitNfcr || querySignalsComplain || complainColSignalsNfcr;

  return {
    id: `${monthKey}_${rowIndex}`,
    monthKey,
    rowIndex,
    dateTime: parsedDate.formatted || rawDateStr || rawTsStr,
    dateIso,
    timestamp: parsedDate.timestamp,
    shift: normalizeShift(cell(row, colMap.shift), parsedDate.timestamp),
    cid: rawCid.toUpperCase(),
    merchantId: effectiveMerchant.toUpperCase(),
    callerNumber: rawPhone,
    ibAgent: normalizeAgentName(rawAgent, 'Unassigned'),
    callType: effectiveCallType,
    queryType: queryTypeRaw || '—',
    hub: cell(row, colMap.hub) || 'Unassigned',
    nfcrEscalated,
    nfcrEscalatedRaw: nfcrRaw || (nfcrEscalated ? 'Yes' : 'No'),
    ibComments: cell(row, colMap.ibComments),
    irRemarks: cell(row, colMap.irRemarks),
    complainType: complainTypeRaw || '',
    generalQuery: generalQueryRaw || '',
    emailAddress: cell(row, colMap.emailAddress),
    merchantTicketId: merchantTicketRaw,
    rowHash: computeImmutableRowHash({
      monthKey,
      tableName: 'all_fcr_logs',
      rowIndex,
      rawDate: rawDateStr,
      rawTimestamp: rawTsStr,
      rawAgentName: rawAgent,
      rawUniqueId: rawCid || rawPhone || effectiveMerchant,
    }),
  };
}

export function mapNfcrRow(
  row: unknown[],
  colMap: NfcrColumnMap,
  monthKey: string,
  rowIndex: number
): NfcrRecord | null {
  const rawDateVal = rawCell(row, colMap.dateCol);
  const rawDateStr = cell(row, colMap.dateCol);
  const rawTsVal = rawCell(row, colMap.timestampCol);
  const rawTsStr = cell(row, colMap.timestampCol);
  const rawCid = cell(row, colMap.cid);
  const rawPhone = normalizePhoneCell(cell(row, colMap.callerNumber));
  if (!rawDateStr && !rawTsStr && !rawCid && !rawPhone) return null;

  const parsedCall = parseSheetDate(rawDateVal, rawTsVal, monthKey);
  if (!parsedCall.dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(parsedCall.dateIso)) return null;
  const dateIso = parsedCall.dateIso;

  const rawAssignVal = rawCell(row, colMap.liveAssignTime);
  const rawAssignStr = cell(row, colMap.liveAssignTime);
  const parsedAssign = parseFlexibleDateTime(rawAssignVal, monthKey);
  const assignTs = parsedAssign.timestamp > 0 ? parsedAssign.timestamp : null;

  const rawSolveVal = rawCell(row, colMap.solveTime);
  const rawSolveStr = cell(row, colMap.solveTime);
  const parsedSolve = rawSolveStr ? parseFlexibleDateTime(rawSolveVal, monthKey) : { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  const solveTime = parsedSolve.formatted || rawSolveStr || undefined;

  let lagMin: number | null = null;
  if (parsedCall.timestamp > 0 && assignTs !== null && assignTs >= parsedCall.timestamp) {
    lagMin = Math.round((assignTs - parsedCall.timestamp) / 60000);
  }

  const rawAgent = cell(row, colMap.ibAgent);
  const merchantId = cell(row, colMap.merchantId).toUpperCase();
  const issueResolver = normalizeAgentName(cell(row, colMap.issueResolver), 'Unassigned');
  const currentStatus = normalizeStatus(cell(row, colMap.currentStatus));
  const sla = computeSla(currentStatus, issueResolver, parsedCall.timestamp, parsedSolve.timestamp > 0 ? parsedSolve.timestamp : assignTs);

  let hub = cell(row, colMap.hub);
  let division = cell(row, colMap.division);
  const zone = cell(row, colMap.zone);
  if (hub.includes('/') && !division) {
    const [h, d] = hub.split('/').map((s) => s.trim());
    hub = h || hub;
    division = d || '';
  }
  if (!hub && zone) {
    hub = zone;
  }

  return {
    id: `${monthKey}_${rowIndex}`,
    monthKey,
    rowIndex,
    callDateTime: parsedCall.formatted || rawDateStr || rawTsStr,
    dateIso,
    timestamp: parsedCall.timestamp,
    liveAssignTime: parsedAssign.formatted || rawAssignStr || '—',
    assignTimestamp: assignTs,
    solveTime,
    handoffLagMinutes: lagMin,
    handoffLagLabel: formatLag(lagMin),
    slaStatus: sla.slaStatus,
    slaCompliant: sla.slaCompliant,
    cid: rawCid.toUpperCase(),
    merchantId,
    callerNumber: rawPhone,
    ibAgent: normalizeAgentName(rawAgent, 'Unassigned'),
    issueResolver,
    complainType: cell(row, colMap.complainType) || 'Unspecified',
    hub: hub || 'Unassigned',
    division: division || '—',
    currentStatus,
    feedbackCallStatus: cell(row, colMap.feedbackCallStatus) || '—',
    irRemarks: cell(row, colMap.irRemarks),
    zone: zone || undefined,
    category: cell(row, colMap.category) || undefined,
    hour: cell(row, colMap.hour) || undefined,
    emailAddress: cell(row, colMap.emailAddress) || undefined,
    generalQuery: cell(row, colMap.generalQuery) || undefined,
    ibComments: cell(row, colMap.ibComments) || undefined,
    queryType: cell(row, colMap.queryType) || undefined,
    callType: cell(row, colMap.callType) || undefined,
    rowHash: computeImmutableRowHash({
      monthKey,
      tableName: 'nfcr_logs',
      rowIndex,
      rawDate: rawDateStr,
      rawTimestamp: rawTsStr,
      rawAgentName: rawAgent,
      rawUniqueId: rawCid || rawPhone || merchantId,
    }),
  };
}

const MONTH_ALIASES: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export function classifySheetTab(
  title: string,
  fallbackYear: number = new Date().getFullYear()
): { database: DatabaseKind | null; monthKey: string | null } {
  const lower = title.toLowerCase();
  let database: DatabaseKind | null = null;
  if (lower.includes('nfcr') || lower.includes('escalation') || lower.includes('resolver')) {
    database = 'nfcr';
  } else if (lower.includes('all') || lower.includes('inbound') || lower.includes('ib') || lower.includes('database') || lower.includes('db')) {
    database = 'all';
  }

  const ym = lower.match(/(20\d{2})[-_\s/](\d{1,2})/);
  if (ym) {
    return { database, monthKey: `${ym[1]}-${String(Number(ym[2])).padStart(2, '0')}` };
  }

  const yearMatch = lower.match(/(20\d{2})/);
  const year = yearMatch ? Number(yearMatch[1]) : fallbackYear;

  for (const [alias, monthNum] of Object.entries(MONTH_ALIASES)) {
    const regex = new RegExp(`\\b${alias}\\b`, 'i');
    if (regex.test(lower)) {
      return { database, monthKey: `${year}-${String(monthNum).padStart(2, '0')}` };
    }
  }

  return { database, monthKey: null };
}
