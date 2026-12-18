export type PeriodMode = 'daily' | 'weekly' | 'monthly';

export type DatabaseKind = 'all' | 'nfcr';

export type NavSection =
  | 'executive'
  | 'ib_ops'
  | 'ir_ops'
  | 'hub_ops'
  | 'shift_reports'
  | 'restricted_places'
  | 'omnia_analyst'
  | 'omnia_executive'
  | 'omnia_predictive'
  | 'omnia_alerts'
  | 'omnia_reports'
  | 'db_all'
  | 'db_nfcr'
  | 'governance'
  | 'settings';

export type SlaState = 'SLA Met' | 'In Progress' | 'Awaiting Assignment';

export interface AllDbRecord {
  id: string;
  monthKey: string;
  rowIndex: number;
  dateTime: string;
  dateIso: string;
  timestamp: number;
  shift: string;
  cid: string;
  merchantId: string;
  callerNumber: string;
  ibAgent: string;
  callType: string;
  queryType: string;
  hub: string;
  nfcrEscalated: boolean;
  nfcrEscalatedRaw: string;
  ibComments: string;
  irRemarks: string;
  complainType?: string;
  generalQuery?: string;
  emailAddress?: string;
  merchantTicketId?: string;
  rowHash: string;
  sourceTabKey?: string;
}

export type CanonicalLifecycleStatus =
  | 'UNASSIGNED'
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'HOLD'
  | 'FOLLOW_UP'
  | 'ESCALATED'
  | 'SOLVED';

export type DisplayLifecycleStatus =
  | 'Unassigned'
  | 'Pending'
  | 'In Progress'
  | 'Hold'
  | 'Follow-up'
  | 'Escalated'
  | 'Solved';

export type SlaBucket = 'WITHIN_48H' | 'AT_RISK_48_72H' | 'BREACHED_72H' | 'SOLVED';

export interface NfcrRecord {
  id: string;
  monthKey: string;
  rowIndex: number;
  callDateTime: string;
  dateIso: string;
  timestamp: number;
  liveAssignTime: string;
  assignTimestamp: number | null;
  firstActionAt?: number | null;
  firstActionLagMinutes?: number | null;
  firstActionLagLabel?: string;
  resolutionMinutes?: number | null;
  resolutionDurationLabel?: string;
  solveTime?: string;
  handoffLagMinutes: number | null;
  handoffLagLabel: string;
  slaStatus: SlaState;
  slaCompliant: boolean;
  slaBucket?: SlaBucket;
  elapsedHours?: number;
  cid: string;
  merchantId: string;
  callerNumber: string;
  ibAgent: string;
  issueResolver: string;
  complainType: string;
  hub: string;
  division: string;
  currentStatus: string;
  sheetStatus?: string;
  effectiveStatus?: DisplayLifecycleStatus;
  canonicalStatus?: CanonicalLifecycleStatus;
  followUpAt?: number | null;
  assignedIrOverride?: string;
  actionTag?: string;
  actionNote?: string;
  feedbackCallStatus: string;
  irRemarks: string;
  zone?: string;
  category?: string;
  hour?: string;
  emailAddress?: string;
  generalQuery?: string;
  ibComments?: string;
  queryType?: string;
  callType?: string;
  shift?: string;
  rowHash: string;
  sourceTabKey?: string;
}

export interface KpiBucket {
  totalInboundCalls: number;
  uniqueMerchants: number;
  fcrCount: number;
  fcrRate: number;
  nfcrEscalations: number;
  nfcrAllDbFlagged: number;
  nfcrSolved: number;
  nfcrPending: number;
  nfcrInProgress?: number;
  nfcrFollowUp?: number;
  nfcrHold?: number;
  nfcrAtRisk?: number;
  nfcrBreached?: number;
  solvedRate?: number;
  slaMetCount: number;
  slaComplianceRate: number;
  avgHandoffLagMinutes: number;
  avgFirstActionLagMinutes?: number;
}

export interface IbAgentRow {
  agent: string;
  totalCalls: number;
  generalQuery: number;
  complains: number;
  fcrCount: number;
  nfcrEscalated: number;
  nfcrSolved?: number;
  nfcrPending?: number;
  fcrRate: number;
  topCallType: string;
  shifts: { Morning: number; Evening: number; Night: number };
}

export interface IrResolverRow {
  resolver: string;
  assigned: number;
  solved: number;
  pending: number;
  inProgress?: number;
  hold?: number;
  followUp?: number;
  atRisk?: number;
  solvedRate?: number;
  slaMet: number;
  slaRate: number;
  avgHandoffLagMinutes: number;
  avgFirstActionLagMinutes?: number;
}

export interface HubOpsRow {
  hub: string;
  division: string;
  zone?: string;
  inboundCalls: number;
  totalNfcr: number;
  solved: number;
  pending: number;
  solvedRate?: number;
  slaRate: number;
  topComplainType: string;
}

export interface ShiftBreakdownRow {
  shift: 'Morning' | 'Evening' | 'Night' | 'Other';
  totalCalls: number;
  generalQuery: number;
  complains: number;
  nfcrEscalated: number;
  fcrRate: number;
}

export interface DateSummaryRow {
  dateIso: string;
  dayLabel: string;
  totalCalls: number;
  fcrCount: number;
  fcrRate: number;
  nfcrCount: number;
  nfcrRate: number;
  nfcrSolved: number;
  nfcrPending: number;
  nfcrHold?: number;
  slaRate: number;
  morningCalls: number;
  eveningCalls: number;
  nightCalls: number;
}

export interface PeriodSummary {
  period: PeriodMode;
  startDateIso: string;
  endDateIso: string;
  label: string;
  kpi: KpiBucket;
  ibAgents: IbAgentRow[];
  irResolvers: IrResolverRow[];
  hubs: HubOpsRow[];
  shifts: ShiftBreakdownRow[];
  dates: DateSummaryRow[];
  topComplainTypes: Array<{ name: string; count: number }>;
  topCallTypes: Array<{ name: string; count: number }>;
}

export interface WeeklyTrendPoint {
  dateIso: string;
  dayName: string;
  totalCalls: number;
  fcrCount: number;
  nfcrCount: number;
  fcrPct: number;
  nfcrPct: number;
  inMonth: boolean;
  nfcrPending?: number;
  nfcrHold?: number;
  slaRate?: number;
}

export interface DailyMetricCube {
  dateIso: string;
  monthKey: string;
  totalInboundCalls: number;
  fcrCount: number;
  nfcrAllDbFlagged: number;
  nfcrCount: number;
  nfcrSolved: number;
  nfcrPending: number;
  nfcrInProgress?: number;
  nfcrFollowUp?: number;
  nfcrHold?: number;
  nfcrAtRisk?: number;
  nfcrBreached?: number;
  slaMetCount: number;
  lagSum: number;
  lagCount: number;
  uniqueMerchants?: number;
  merchantHashes: number[];
  agents: Record<
    string,
    {
      total: number;
      general: number;
      complains: number;
      fcr?: number;
      nfcr: number;
      nfcrSolved?: number;
      nfcrPending?: number;
      callTypes: Record<string, number>;
      shifts: { Morning: number; Evening: number; Night: number };
    }
  >;
  resolvers: Record<
    string,
    {
      assigned: number;
      solved: number;
      pending: number;
      inProgress?: number;
      hold?: number;
      followUp?: number;
      atRisk?: number;
      slaMet: number;
      lagSum: number;
      lagCnt: number;
      actLagSum?: number;
      actLagCnt?: number;
    }
  >;
  hubs: Record<
    string,
    {
      division: string;
      zone?: string;
      inbound: number;
      nfcrAllDbFlagged?: number;
      total: number;
      solved: number;
      pending: number;
      slaMet: number;
      complains: Record<string, number>;
    }
  >;
  shifts: Record<
    'Morning' | 'Evening' | 'Night' | 'Other',
    { total: number; general: number; complains: number; nfcr: number }
  >;
  byShift?: Record<
    'Morning' | 'Evening' | 'Night',
    {
      fcr: number;
      nfcr: number;
      nfcrSolved: number;
      nfcrPending: number;
      nfcrInProgress?: number;
      nfcrFollowUp: number;
      nfcrHold: number;
      slaMet: number;
      lagSum: number;
      lagCnt: number;
      agents: Record<
        string,
        {
          fcr: number;
          nfcr: number;
          solved: number;
          pending: number;
          topCt: Record<string, number>;
        }
      >;
      resolvers: Record<
        string,
        {
          assigned: number;
          solved: number;
          pending: number;
          inProgress: number;
          hold: number;
          followUp: number;
          atRisk: number;
          slaMet: number;
          lagSum: number;
          lagCnt: number;
          actLagSum: number;
          actLagCnt: number;
        }
      >;
    }
  >;
  callTypes: Record<string, number>;
  complainTypes: Record<string, number>;
}

export interface MonthSnapshotSummary {
  monthKey: string;
  monthLabel: string;
  latestDateIso: string;
  allDbCount: number;
  nfcrCount: number;
  periods: Record<PeriodMode, PeriodSummary>;
  dailyCubes: DailyMetricCube[];
  weeklyTrend: WeeklyTrendPoint[];
  dataHealth: {
    missingCidAllDb: number;
    missingCidNfcr: number;
    missingHubCount: number;
    unassignedNfcrCount: number;
    duplicateRowsDetected: number;
    lastSyncDurationMs: number;
  };
}

export interface RunningMonthSummary {
  runningMonthKey: string;
  runningMonthLabel: string;
  latestDateIso: string;
  lastUpdatedAt: number;
  periods: Record<PeriodMode, PeriodSummary>;
  dailyCubes?: DailyMetricCube[];
  weeklyTrend: WeeklyTrendPoint[];
  globalCounts: {
    allDb4M: number;
    nfcr4M: number;
    allDb3M?: number;
    nfcr3M?: number;
    allDbRunning: number;
    nfcrRunning: number;
    monthsStored: string[];
    lockedMonths: string[];
  };
  dataHealth: {
    missingCidAllDb: number;
    missingCidNfcr: number;
    missingHubCount: number;
    unassignedNfcrCount: number;
    duplicateRowsDetected: number;
    lastSyncDurationMs: number;
  };
  availableHubs: string[];
  availableMonths: string[];
  recentMonths?: MonthSnapshotSummary[];
  combined2MUniqueMerchants?: number;
}

export type SearchMode = 'universal' | 'cid' | 'phone' | 'merchant' | 'hub' | 'agent';

export interface SearchSources {
  allDb: boolean;
  nfcr: boolean;
}

export interface SearchRequest {
  query: string;
  mode?: SearchMode;
  sources?: SearchSources;
  requestId?: number;
}

export interface ParcelSearchCard {
  cid: string;
  hasValidCid?: boolean;
  rowId?: string;
  ibAgent?: string;
  merchantId: string;
  hub: string;
  callerNumber: string;
  latestTimestamp: number;
  latestDateTime: string;
  totalRecords: number;
  allDbCount: number;
  nfcrCount: number;
  classification?: 'NFCR' | 'FCR';
  priorityStatus: 'Unassigned' | 'Pending' | 'In Progress' | 'Hold' | 'Follow-up' | 'Escalated' | 'Solved' | 'FCR';
  matchedFields: string[];
  previewEvents?: ParcelInspectorEvent[];
}

export interface SearchResultPayload {
  query: string;
  requestId?: number;
  mode?: SearchMode;
  detectedType: string;
  parcels: ParcelSearchCard[];
  allHits?: AllDbRecord[];
  nfcrHits?: NfcrRecord[];
  totalMatchedParcels: number;
  totalMatchedRecords: number;
  elapsedMs: number;
}

export interface AsyncSyncState {
  isRunning: boolean;
  mode: 'full' | 'tail' | 'idle';
  authMode: 'service-account' | 'link-viewer' | 'oauth-token' | 'oauth-only';
  state: 'idle' | 'syncing' | 'ok' | 'needs-sharing' | 'error';
  currentTab: string;
  currentDb: 'all' | 'nfcr' | '';
  currentMonthKey: string;
  syncedRows: number;
  totalRows: number;
  tabsCompleted: number;
  totalTabs: number;
  phase: string;
  startedAt: number;
  finishedAt: number;
  lastRunAt: number;
  lastSuccessAt: number;
  lastMessage: string;
  error: string | null;
  botEmail?: string;
  permissionDeniedSheets?: Array<{ spreadsheetId: string; title: string }>;
}

export interface SyncProgressEvent {
  tabTitle: string;
  database: DatabaseKind;
  monthKey: string;
  syncedRows: number;
  totalRows: number;
  phase: 'meta' | 'chunk' | 'tail' | 'aggregating' | 'done';
}

export interface ParcelInspectorEvent {
  id: string;
  source: 'All DB' | 'NFCR';
  timestamp: number;
  dateTime: string;
  complainOrCallType: string;
  queryType: string;
  status: string;
  ibAgent: string;
  issueResolver: string;
  callerNumber: string;
  ibComments: string;
  irRemarks: string;
  feedbackCallStatus: string;
  hub: string;
  division: string;
  shift: string;
  liveAssignTime: string;
  handoffLagLabel: string;
  firstActionAt?: number | null;
  firstActionLagMinutes?: number | null;
  firstActionLagLabel?: string;
  resolutionMinutes?: number | null;
  resolutionDurationLabel?: string;
  solveTime?: string;
  slaStatus: SlaState | 'FCR';
  slaCompliant?: boolean;
  slaBucket?: SlaBucket;
  elapsedHours?: number;
  sheetStatus?: string;
  effectiveStatus?: DisplayLifecycleStatus;
  canonicalStatus?: CanonicalLifecycleStatus;
  followUpAt?: number | null;
  nfcrEscalated?: boolean;
  zone?: string;
  category?: string;
  hour?: string;
  emailAddress?: string;
  generalQuery?: string;
  merchantTicketId?: string;
  complainType?: string;
}

export interface IssueStatusHistoryRecord {
  id: string;
  cid: string;
  previousStatus: string;
  newStatus: string;
  assignedIr: string;
  changedBy: string;
  note: string;
  followUpAt: number | null;
  createdAt: number;
}

export interface ParcelRepeatCall {
  id: string;
  source: 'All DB' | 'NFCR';
  cid: string;
  callerNumber: string;
  dateTime: string;
  timestamp: number;
  status: string;
  agent: string;
  resolver: string;
  hub: string;
  complainOrCallType: string;
}

export interface ParcelRepeatStats {
  repeatCidCount: number;
  repeatPhoneCount: number;
  repeatCalls: ParcelRepeatCall[];
}

export interface ParcelInspectorData {
  cid: string;
  selectedRowId?: string;
  merchantId: string;
  classification?: 'NFCR' | 'FCR';
  callerPhone?: string;
  division?: string;
  zone?: string;
  hub?: string;
  sheetStatus?: string;
  effectiveStatus?: DisplayLifecycleStatus | 'FCR';
  canonicalStatus?: CanonicalLifecycleStatus;
  effectiveResolver?: string;
  followUpAt?: number | null;
  firstActionAt?: number | null;
  firstActionLagMinutes?: number | null;
  firstActionLagLabel?: string;
  resolutionMinutes?: number | null;
  resolutionDurationLabel?: string;
  slaBucket?: SlaBucket;
  elapsedHours?: number;
  remainingHours?: number;
  totalRecords: number;
  allDbCount: number;
  nfcrCount: number;
  events: ParcelInspectorEvent[];
  issueAction?: IssueActionRecord | null;
  history?: IssueStatusHistoryRecord[];
  repeatStats?: ParcelRepeatStats;
  availableResolvers?: string[];
  rawRecords?: {
    allDb: AllDbRecord[];
    nfcr: NfcrRecord[];
  };
}

export interface DatabasePageRequest {
  db: DatabaseKind;
  page: number;
  pageSize: number;
  monthKey?: string;
  hub?: string;
  status?: string;
  dateIso?: string;
  startDate?: string;
  endDate?: string;
  agent?: string;
  resolver?: string;
  searchFilter?: string;
}

export interface DatabasePageResult<T> {
  rows: T[];
  totalFiltered: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ResolverTicketStatusTab =
  | 'all'
  | 'solved'
  | 'pending'
  | 'inProgress'
  | 'hold'
  | 'followUp'
  | 'atRisk'
  | 'slaBreached';

export interface ResolverTicketRow extends NfcrRecord {
  slaBreached?: boolean;
}

export interface ResolverTicketsResult {
  resolver: string;
  startDate: string;
  endDate: string;
  monthKey: string;
  statusTab: ResolverTicketStatusTab;
  summary: {
    assigned: number;
    solved: number;
    pending: number;
    inProgress: number;
    hold: number;
    followUp: number;
    atRisk: number;
    slaMet: number;
    slaBreached: number;
    solvedRate: number;
    slaRate: number;
    avgHandoffLagMinutes: number;
    avgFirstActionLagMinutes?: number;
  };
  tabCounts: {
    all: number;
    solved: number;
    pending: number;
    inProgress: number;
    hold: number;
    followUp: number;
    atRisk: number;
    slaBreached: number;
  };
  rows: ResolverTicketRow[];
  totalFiltered: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SheetTabMapping {
  spreadsheetId: string;
  spreadsheetUrl?: string;
  spreadsheetTitle?: string;
  sheetId: number;
  title: string;
  database: DatabaseKind;
  monthKey: string;
  locked: boolean;
  lastSyncedAt?: number;
  rowCount?: number;
}

export interface DiscoveredMasterTab extends SheetTabMapping {
  linkSource: 'smart-chip' | 'hyperlink' | 'text-run' | 'formula' | 'plain-url' | 'html-fallback';
  contextLabel: string;
  matchedGid: number | null;
}

export interface MasterDiscoveryResponse {
  ok: boolean;
  masterSpreadsheetId: string;
  masterTitle: string;
  authMode: 'oauth' | 'service-account' | 'link-viewer';
  botEmail?: string;
  deniedSpreadsheetIds?: string[];
  windowMonths: string[];
  discoveredTabs: DiscoveredMasterTab[];
  mergedTabs?: SheetTabMapping[];
  syncConfig?: SyncConfig;
  skippedOutsideWindow: number;
  rawLinksFound: number;
  deletedObsolete?: number;
  autoSyncStarted?: boolean;
  syncState?: AsyncSyncState;
  summary?: RunningMonthSummary | null;
  needsSharing?: boolean;
  error?: string;
}

export interface SyncConfig {
  spreadsheetUrl: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  masterSheetUrl?: string;
  tabs: SheetTabMapping[];
  autoSyncIntervalSec: 30 | 60;
  autoSyncEnabled: boolean;
}

export interface WeatherCity {
  city: string;
  lat: number;
  lon: number;
  tempC: number | null;
  weatherCode: number | null;
  windKmh: number | null;
  precipMm: number | null;
  conditionLabel: string;
  alertLevel: 'none' | 'watch' | 'severe';
  alertBadge?: string;
  updatedAt?: number;
}

export interface RestrictedZone {
  id: string;
  areaName: string;
  district: string;
  reason: 'Weather' | 'Strike' | 'Disruption' | 'Flood' | 'Other';
  severity: 'High' | 'Medium' | 'Low';
  notes: string;
  status: 'Active' | 'Reopened';
  createdAt: number;
  updatedAt: number;
  createdBy: string;
}

export type IssueActionTag =
  | 'Follow-up Needed'
  | 'Escalated to Hub'
  | 'Resolved Verified'
  | 'Merchant Contacted';

export interface IssueActionRecord {
  cid: string;
  statusOverride?: CanonicalLifecycleStatus | '';
  assignedIrOverride?: string;
  followUpAt?: number | null;
  firstActionAt?: number | null;
  actionTag: IssueActionTag | '';
  actionNote: string;
  updatedBy: string;
  updatedAt: number;
}

export interface ServerSyncStatus {
  mode: 'service-account' | 'oauth' | 'link-viewer' | 'oauth-token' | 'oauth-only';
  state: 'idle' | 'syncing' | 'ok' | 'needs-sharing' | 'error';
  lastRunAt: number;
  lastSuccessAt: number;
  lastMessage: string;
  runningTabsCount: number;
  serviceAccountEmail?: string;
  serviceAccountConfigured?: boolean;
}
