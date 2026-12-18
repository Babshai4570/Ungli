export interface AllFcrLogRecord {
  id: string;
  rowHash: string;
  monthKey: string;
  rowIndex: number;
  logDate: string;
  dateIso: string;
  dateTime: string;
  timestamp: number;
  shift: string;
  cid: string;
  merchantId: string;
  phone: string;
  callerNumber: string;
  agentName: string;
  ibAgent: string;
  callType: string;
  queryType: string;
  generalQuery: string;
  complainType: string;
  hubName: string;
  hub: string;
  nfcrEscalated: boolean;
  nfcrEscalatedRaw: string;
  ibComments: string;
  irRemarks: string;
  emailAddress: string;
  merchantTicketId: string;
  sourceTabKey: string;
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

export interface NfcrLogRecord {
  id: string;
  rowHash: string;
  monthKey: string;
  rowIndex: number;
  logDate: string;
  dateIso: string;
  callDateTime: string;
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
  slaStatus: 'SLA Met' | 'In Progress' | 'Awaiting Assignment';
  slaCompliant: boolean;
  slaBucket?: SlaBucket;
  elapsedHours?: number;
  cid: string;
  merchantId: string;
  phone: string;
  callerNumber: string;
  agentName: string;
  ibAgent: string;
  issueResolver: string;
  complainType: string;
  hubName: string;
  hub: string;
  division: string;
  zone: string;
  status: string;
  sheetStatus?: string;
  effectiveStatus?: DisplayLifecycleStatus;
  canonicalStatus?: CanonicalLifecycleStatus;
  followUpAt?: number | null;
  assignedIrOverride?: string;
  actionTag?: string;
  actionNote?: string;
  currentStatus: string;
  feedbackCallStatus: string;
  irRemarks: string;
  category: string;
  hour: string;
  emailAddress: string;
  generalQuery: string;
  ibComments: string;
  queryType: string;
  callType: string;
  shift?: string;
  sourceTabKey: string;
}

export interface SyncTabStateRecord {
  sourceTabKey: string;
  lastSyncedRow: number;
  totalRows: number;
  updatedAt: number;
  tailHash?: string;
  lastCheckedAt?: number;
}

export interface AsyncSyncState {
  isRunning: boolean;
  mode: 'full' | 'tail' | 'idle';
  authMode: 'service-account' | 'oauth' | 'link-viewer' | 'oauth-only';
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
  lockedUntil?: number;
  finishedAt: number;
  lastRunAt: number;
  lastSuccessAt: number;
  lastMessage: string;
  error: string | null;
  botEmail?: string;
  permissionDeniedSheets?: Array<{ spreadsheetId: string; title: string }>;
}

export interface ServerMetaState {
  version: number;
  lastPublishedAt: number;
  publishedBy: string | null;
  summary: Record<string, unknown> | null;
  restrictedZones: unknown[];
  allowedAdmins: string[];
  syncConfig: Record<string, unknown> | null;
  lastAutoPruneAt: number;
}

export interface DeleteScopeParams {
  db: 'all' | 'nfcr';
  monthKey: string;
  sourceTabKey?: string;
  deleteWholeMonth?: boolean;
}

export interface IssueActionRecord {
  cid: string;
  statusOverride?: CanonicalLifecycleStatus | '';
  assignedIrOverride?: string;
  followUpAt?: number | null;
  firstActionAt?: number | null;
  actionTag: string;
  actionNote: string;
  updatedBy: string;
  updatedAt: number;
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

export interface ServerTabConfigItem {
  spreadsheetId: string;
  spreadsheetUrl?: string;
  spreadsheetTitle?: string;
  sheetId: number;
  title: string;
  database: 'all' | 'nfcr';
  monthKey: string;
  locked?: boolean;
  rowCount?: number;
}

export interface ServerCube {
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
  uniqueMerchants: number;
  merchantHashes: number[];
  agents: Record<
    string,
    {
      total: number;
      general: number;
      complains: number;
      nfcr: number;
      nfcrSolved: number;
      nfcrPending: number;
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
      inProgress: number;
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
  shifts: Record<'Morning' | 'Evening' | 'Night' | 'Other', { total: number; general: number; complains: number; nfcr: number }>;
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

export type ResolverTicketStatusTab =
  | 'all'
  | 'solved'
  | 'pending'
  | 'inProgress'
  | 'hold'
  | 'followUp'
  | 'atRisk'
  | 'slaBreached';

export interface RecordStorageBackend {
  engineName: 'postgres' | 'node:sqlite' | 'disk-json';
  loadMeta?: () => Promise<Partial<ServerMetaState> | null>;
  saveMeta?: (meta: ServerMetaState) => Promise<void>;
  clearAll: () => Promise<void>;
  deleteByScope: (params: DeleteScopeParams) => Promise<number>;
  pruneMonths: (keepMonths: string[]) => Promise<number>;
  upsertBatch: (
    db: 'all' | 'nfcr',
    records: Array<AllFcrLogRecord | NfcrLogRecord>,
    deleteIds?: string[]
  ) => Promise<void>;
  getCounts: () => Promise<{ allCount: number; nfcrCount: number }>;
  getDistinctMonths: () => Promise<string[]>;
  getDistinctResolvers?: () => Promise<string[]>;
  getSyncTabState: (sourceTabKey: string) => Promise<SyncTabStateRecord | null>;
  saveSyncTabState: (rec: SyncTabStateRecord) => Promise<void>;
  deleteSyncTabState: (params?: { monthKey?: string; sourceTabKey?: string }) => Promise<void>;
  getByCid: (
    cid: string,
    includeAll: boolean,
    includeNfcr: boolean
  ) => Promise<{ all: AllFcrLogRecord[]; nfcr: NfcrLogRecord[] }>;
  getByCids: (
    cids: string[],
    includeAll: boolean,
    includeNfcr: boolean
  ) => Promise<{ all: AllFcrLogRecord[]; nfcr: NfcrLogRecord[] }>;
  getIssueAction: (cid: string) => Promise<IssueActionRecord | null>;
  saveIssueAction: (rec: IssueActionRecord) => Promise<IssueActionRecord>;
  markNfcrFirstAction?: (cid: string, actionTs: number) => Promise<void>;
  getIssueHistory?: (cid: string) => Promise<IssueStatusHistoryRecord[]>;
  addIssueHistory?: (rec: IssueStatusHistoryRecord) => Promise<IssueStatusHistoryRecord>;
  getParcelRepeatStats?: (cid: string, callerPhone?: string) => Promise<ParcelRepeatStats>;
  searchRecords: (params: {
    tokens: string[];
    mode: 'universal' | 'phone' | 'merchant' | 'cid' | 'hub' | 'agent';
    includeAll: boolean;
    includeNfcr: boolean;
  }) => Promise<{ all: AllFcrLogRecord[]; nfcr: NfcrLogRecord[] }>;
  getPage: (params: {
    db: 'all' | 'nfcr';
    page: number;
    pageSize: number;
    monthKey: string;
    dateIso: string;
    startDate?: string;
    endDate?: string;
    hub: string;
    status: string;
    agent: string;
    resolver?: string;
    qFilter: string;
  }) => Promise<{ rows: Array<AllFcrLogRecord | NfcrLogRecord>; totalFiltered: number }>;
  getResolverTickets: (params: {
    resolver: string;
    startDate?: string;
    endDate?: string;
    monthKey?: string;
    statusTab?: ResolverTicketStatusTab;
    q?: string;
    page: number;
    pageSize: number;
  }) => Promise<ResolverTicketsResult>;
  exportRecordsSlice: (
    db: 'all' | 'nfcr',
    offset: number,
    limit: number
  ) => Promise<Array<AllFcrLogRecord | NfcrLogRecord>>;
  buildRunningMonthSummary: (lastSyncDurationMs?: number) => Promise<Record<string, unknown>>;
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
    avgFirstActionLagMinutes: number;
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
  rows: Array<NfcrLogRecord & { slaBreached: boolean }>;
  totalFiltered: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
