import type {
  AllDbRecord,
  AsyncSyncState,
  DatabaseKind,
  DatabasePageRequest,
  DatabasePageResult,
  IssueActionRecord,
  IssueActionTag,
  MasterDiscoveryResponse,
  NfcrRecord,
  ParcelInspectorData,
  RestrictedZone,
  RunningMonthSummary,
  SearchRequest,
  SearchResultPayload,
  ServerSyncStatus,
  SheetTabMapping,
  SyncConfig,
} from '../types/ops';

export interface ServerSnapshotMeta {
  version: number;
  hasData: boolean;
  lastPublishedAt: number;
  publishedBy: string | null;
  allDbCount: number;
  nfcrCount: number;
  restrictedZonesCount: number;
}

export interface ServerLiveSyncPayload {
  version: number;
  hasData: boolean;
  lastPublishedAt: number;
  allDbCount: number;
  nfcrCount: number;
  restrictedZonesCount: number;
  summary: RunningMonthSummary | null;
  restrictedZones: RestrictedZone[];
  serverSync?: ServerSyncStatus;
  asyncSync?: AsyncSyncState;
}

export async function fetchLiveSyncFromServer(): Promise<ServerLiveSyncPayload | null> {
  try {
    const res = await fetch('/api/ops/live-sync');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as ServerLiveSyncPayload;
  } catch {
    return null;
  }
}

export async function fetchServerSyncStatus(adminEmail: string): Promise<ServerSyncStatus | null> {
  try {
    const res = await fetch('/api/ops/server-sync-status', {
      headers: { 'X-Terminal-Admin-Email': adminEmail },
    });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    const json = (await res.json()) as { serverSync?: ServerSyncStatus | null };
    return json.serverSync ?? null;
  } catch {
    return null;
  }
}

export async function triggerTestServerSync(adminEmail: string): Promise<{
  ok: boolean;
  serverSync?: ServerSyncStatus;
  asyncSync?: AsyncSyncState;
  summary?: RunningMonthSummary | null;
  version?: number;
  error?: string;
}> {
  try {
    const res = await fetch('/api/ops/test-server-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
    });
    if (!res.headers.get('content-type')?.includes('application/json')) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      ok?: boolean;
      serverSync?: ServerSyncStatus;
      asyncSync?: AsyncSyncState;
      summary?: RunningMonthSummary | null;
      version?: number;
      error?: string;
    };
    return {
      ok: Boolean(res.ok && json.ok),
      serverSync: json.serverSync,
      asyncSync: json.asyncSync,
      summary: json.summary,
      version: json.version,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function startServerSync(params: {
  adminEmail: string;
  mode: 'full' | 'tail';
  targetMonthKey?: string;
  targetTabKey?: string;
  tabs?: SheetTabMapping[];
  accessToken?: string | null;
}): Promise<{ ok: boolean; status: number; syncState?: AsyncSyncState; error?: string }> {
  try {
    const res = await fetch('/api/sync/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({
        mode: params.mode,
        targetMonthKey: params.targetMonthKey,
        targetTabKey: params.targetTabKey,
        tabs: params.tabs,
        accessToken: params.accessToken || undefined,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      syncState?: AsyncSyncState;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      status: res.status,
      syncState: json.syncState,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function discoverMasterSheet(params: {
  adminEmail: string;
  masterSheetUrl: string;
  accessToken?: string | null;
  autoSync?: boolean;
}): Promise<MasterDiscoveryResponse> {
  try {
    const res = await fetch('/api/sync/discover-master', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({
        masterSheetUrl: params.masterSheetUrl,
        accessToken: params.accessToken || undefined,
        autoSync: params.autoSync !== false,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as Partial<MasterDiscoveryResponse>;
    return {
      ok: Boolean(res.ok && json.ok),
      masterSpreadsheetId: json.masterSpreadsheetId ?? '',
      masterTitle: json.masterTitle ?? '',
      authMode: json.authMode ?? 'link-viewer',
      botEmail: json.botEmail,
      deniedSpreadsheetIds: Array.isArray(json.deniedSpreadsheetIds) ? json.deniedSpreadsheetIds : [],
      windowMonths: Array.isArray(json.windowMonths) ? json.windowMonths : [],
      discoveredTabs: Array.isArray(json.discoveredTabs) ? json.discoveredTabs : [],
      mergedTabs: json.mergedTabs,
      syncConfig: json.syncConfig,
      skippedOutsideWindow: Number(json.skippedOutsideWindow ?? 0),
      rawLinksFound: Number(json.rawLinksFound ?? 0),
      deletedObsolete: json.deletedObsolete,
      autoSyncStarted: json.autoSyncStarted,
      syncState: json.syncState,
      summary: json.summary,
      needsSharing: json.needsSharing,
      error: json.error,
    };
  } catch (err) {
    return {
      ok: false,
      masterSpreadsheetId: '',
      masterTitle: '',
      authMode: 'link-viewer',
      deniedSpreadsheetIds: [],
      windowMonths: [],
      discoveredTabs: [],
      skippedOutsideWindow: 0,
      rawLinksFound: 0,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function fetchAsyncSyncStatus(): Promise<AsyncSyncState | null> {
  try {
    const res = await fetch('/api/sync/status');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    const json = (await res.json()) as { ok?: boolean; syncState?: AsyncSyncState };
    return json.syncState ?? null;
  } catch {
    return null;
  }
}

export async function fetchServerSnapshotMeta(): Promise<ServerSnapshotMeta | null> {
  try {
    const res = await fetch('/api/ops/snapshot-meta');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as ServerSnapshotMeta;
  } catch {
    return null;
  }
}

export async function fetchServerSummary(forceRefresh = false): Promise<{
  version: number;
  summary: RunningMonthSummary | null;
  restrictedZones: RestrictedZone[];
} | null> {
  try {
    const res = await fetch(forceRefresh ? '/api/ops/summary?refresh=1' : '/api/ops/summary');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as {
      version: number;
      summary: RunningMonthSummary | null;
      restrictedZones: RestrictedZone[];
    };
  } catch {
    return null;
  }
}

export async function refreshServerSummary(): Promise<{
  ok: boolean;
  summary?: RunningMonthSummary;
  error?: string;
}> {
  try {
    const res = await fetch('/api/ops/refresh', { method: 'POST' });
    const json = (await res.json().catch(() => ({}))) as {
      summary?: RunningMonthSummary;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.summary),
      summary: json.summary,
      error: json.error || (!res.ok ? `HTTP ${res.status}` : undefined),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function syncFromServerOnBoot(callbacks: {
  onSummary: (summary: RunningMonthSummary | null) => void;
  onRestrictedZones: (zones: RestrictedZone[]) => void;
  onServerSync?: (status: ServerSyncStatus) => void;
  onAsyncSync?: (state: AsyncSyncState) => void;
  onHydrated: () => void;
}): Promise<void> {
  const live = await fetchLiveSyncFromServer();
  let remoteSummary = live?.summary ?? null;
  let remoteZones = live?.restrictedZones ?? null;
  let restrictedZonesCount = live?.restrictedZonesCount ?? 0;
  let summaryLoaded = Boolean(live);

  if (live?.serverSync && callbacks.onServerSync) callbacks.onServerSync(live.serverSync);
  if (live?.asyncSync && callbacks.onAsyncSync) callbacks.onAsyncSync(live.asyncSync);

  if (!live) {
    const meta = await fetchServerSnapshotMeta();
    if (!meta || meta.version <= 0) return;
    restrictedZonesCount = meta.restrictedZonesCount;
    const remote = await fetchServerSummary();
    if (remote) {
      remoteSummary = remote.summary;
      remoteZones = remote.restrictedZones;
      summaryLoaded = true;
    }
  }

  if (summaryLoaded) {
    callbacks.onSummary(remoteSummary);
  }
  if (Array.isArray(remoteZones) && (remoteZones.length > 0 || restrictedZonesCount === 0)) {
    callbacks.onRestrictedZones(remoteZones);
  }
  callbacks.onHydrated();
}

export async function fetchAdminSyncConfig(adminEmail: string): Promise<SyncConfig | null> {
  try {
    const res = await fetch('/api/ops/sync-config', {
      headers: { 'X-Terminal-Admin-Email': adminEmail },
    });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    const json = (await res.json()) as { syncConfig?: SyncConfig | null };
    return json.syncConfig ?? null;
  } catch {
    return null;
  }
}

export async function saveAdminSyncConfig(adminEmail: string, syncConfig: SyncConfig): Promise<boolean> {
  try {
    const res = await fetch('/api/ops/sync-config', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
      body: JSON.stringify({ syncConfig }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function publishRestrictedZonesToServer(
  adminEmail: string,
  restrictedZones: RestrictedZone[]
): Promise<void> {
  try {
    await fetch('/api/ops/restricted-zones', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
      body: JSON.stringify({ restrictedZones }),
    });
  } catch {
    // Silent fallback
  }
}

export async function deleteServerMonth(params: {
  adminEmail: string;
  monthKey: string;
  db?: DatabaseKind;
}): Promise<{ ok: boolean; deletedCount?: number; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/delete-month', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({ monthKey: params.monthKey, db: params.db }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      deletedCount?: number;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      deletedCount: json.deletedCount,
      summary: json.summary,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function clearServerDatabase(params: {
  adminEmail: string;
  clearLinks?: boolean;
}): Promise<{ ok: boolean; deletedCount?: number; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/clear-db', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({ clearLinks: Boolean(params.clearLinks) }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      deletedCount?: number;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      deletedCount: json.deletedCount,
      summary: json.summary,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function deleteServerScope(params: {
  adminEmail: string;
  db?: DatabaseKind;
  monthKey?: string;
  sourceTabKey?: string;
  deleteWholeMonth?: boolean;
  clearAll?: boolean;
  syncConfig?: SyncConfig;
}): Promise<{ ok: boolean; deletedCount?: number; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/delete-scope', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({
        db: params.db,
        monthKey: params.monthKey,
        sourceTabKey: params.sourceTabKey,
        deleteWholeMonth: params.deleteWholeMonth,
        clearAll: params.clearAll,
        syncConfig: params.syncConfig,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      deletedCount?: number;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      deletedCount: json.deletedCount,
      summary: json.summary,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function pruneServerMonths(params: {
  adminEmail: string;
  keepMonths: string[];
  syncConfig?: SyncConfig;
}): Promise<{ ok: boolean; deletedCount?: number; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/prune-months', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': params.adminEmail,
      },
      body: JSON.stringify({ keepMonths: params.keepMonths, syncConfig: params.syncConfig }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      deletedCount?: number;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      deletedCount: json.deletedCount,
      summary: json.summary,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function exportServerBackup(adminEmail: string): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  try {
    const res = await fetch('/api/ops/export-backup', {
      headers: { 'X-Terminal-Admin-Email': adminEmail },
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: err.error || `HTTP ${res.status}` };
    }
    return { ok: true, data: await res.json() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function exportServerCsvBackup(
  adminEmail: string,
  db: DatabaseKind
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/ops/export-backup?format=csv&db=${encodeURIComponent(db)}`, {
      headers: { 'X-Terminal-Admin-Email': adminEmail },
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: err.error || `HTTP ${res.status}` };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `terminal-${db}-backup-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function resetServerSyncLock(adminEmail: string): Promise<{
  ok: boolean;
  syncState?: AsyncSyncState;
  error?: string;
}> {
  try {
    const res = await fetch('/api/sync/reset-lock', {
      method: 'POST',
      headers: { 'X-Terminal-Admin-Email': adminEmail },
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      syncState?: AsyncSyncState;
      error?: string;
    };
    return { ok: res.ok && Boolean(json.ok), syncState: json.syncState, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export interface ServerHealthSnapshot {
  ok: boolean;
  hasGeminiKey: boolean;
  opsCacheVersion: number;
  storageEngine: string;
  storageMode?: string;
  storageFallbackReason?: string | null;
  nodeVersion?: string;
  memoryRssMb?: number;
  memoryHeapMb?: number;
  renderRamLimitMb?: number;
  schemaTables?: string[];
  syncRunning?: boolean;
}

export async function fetchServerHealth(): Promise<ServerHealthSnapshot | null> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as ServerHealthSnapshot;
  } catch {
    return null;
  }
}

export async function importServerBackup(
  adminEmail: string,
  payload: unknown
): Promise<{ ok: boolean; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/import-backup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return { ok: res.ok && Boolean(json.ok), summary: json.summary, error: json.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function importServerCsv(
  adminEmail: string,
  payload: { db: DatabaseKind; monthKey: string; csvText: string; filename: string }
): Promise<{ ok: boolean; importedRows?: number; summary?: RunningMonthSummary | null; error?: string }> {
  try {
    const res = await fetch('/api/ops/import-csv', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      importedRows?: number;
      summary?: RunningMonthSummary | null;
      error?: string;
    };
    return {
      ok: res.ok && Boolean(json.ok),
      importedRows: json.importedRows,
      summary: json.summary,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function serverSearchParcels(req: string | SearchRequest): Promise<SearchResultPayload | null> {
  try {
    const normalized: SearchRequest = typeof req === 'string' ? { query: req } : req;
    const params = new URLSearchParams({
      q: normalized.query,
      mode: normalized.mode ?? 'universal',
      allDb: normalized.sources?.allDb === false ? '0' : '1',
      nfcr: normalized.sources?.nfcr === false ? '0' : '1',
    });
    if (normalized.requestId !== undefined) {
      params.set('requestId', String(normalized.requestId));
    }
    const res = await fetch(`/api/ops/search?${params.toString()}`);
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as SearchResultPayload;
  } catch {
    return null;
  }
}

export async function serverGetParcelInspector(
  cid: string,
  rowId?: string
): Promise<ParcelInspectorData | null> {
  try {
    const qs = rowId ? `?rowId=${encodeURIComponent(rowId)}` : '';
    const res = await fetch(`/api/ops/parcel/${encodeURIComponent(cid)}${qs}`);
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as ParcelInspectorData;
  } catch {
    return null;
  }
}

export async function serverGetDbPage(
  req: DatabasePageRequest
): Promise<DatabasePageResult<AllDbRecord | NfcrRecord> | null> {
  try {
    const params = new URLSearchParams({
      db: req.db,
      page: String(req.page),
      pageSize: String(req.pageSize),
    });
    if (req.monthKey) params.set('monthKey', req.monthKey);
    if (req.hub) params.set('hub', req.hub);
    if (req.status) params.set('status', req.status);
    if (req.dateIso) params.set('dateIso', req.dateIso);
    if (req.startDate) params.set('startDate', req.startDate);
    if (req.endDate) params.set('endDate', req.endDate);
    if (req.agent) params.set('agent', req.agent);
    if (req.resolver) params.set('resolver', req.resolver);
    if (req.searchFilter) params.set('searchFilter', req.searchFilter);

    const res = await fetch(`/api/ops/db-page?${params.toString()}`);
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as DatabasePageResult<AllDbRecord | NfcrRecord>;
  } catch {
    return null;
  }
}

export async function serverGetResolverTickets(req: {
  resolver: string;
  startDate?: string;
  endDate?: string;
  monthKey?: string;
  statusTab?: import('../types/ops').ResolverTicketStatusTab;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<import('../types/ops').ResolverTicketsResult | null> {
  try {
    const params = new URLSearchParams({
      resolver: req.resolver,
      page: String(req.page ?? 1),
      pageSize: String(req.pageSize ?? 100),
    });
    if (req.startDate) params.set('startDate', req.startDate);
    if (req.endDate) params.set('endDate', req.endDate);
    if (req.monthKey) params.set('monthKey', req.monthKey);
    if (req.statusTab) params.set('statusTab', req.statusTab);
    if (req.q) params.set('q', req.q);

    const res = await fetch(`/api/nfcr/resolver-tickets?${params.toString()}`);
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    return (await res.json()) as import('../types/ops').ResolverTicketsResult;
  } catch {
    return null;
  }
}

const ISSUE_ACTIONS_LOCAL_KEY = 'terminal_issue_actions_v1';

function readLocalIssueActions(): Record<string, IssueActionRecord> {
  try {
    const raw = localStorage.getItem(ISSUE_ACTIONS_LOCAL_KEY);
    return raw ? (JSON.parse(raw) as Record<string, IssueActionRecord>) : {};
  } catch {
    return {};
  }
}

function writeLocalIssueAction(record: IssueActionRecord): void {
  try {
    const map = readLocalIssueActions();
    map[record.cid.trim().toUpperCase()] = record;
    localStorage.setItem(ISSUE_ACTIONS_LOCAL_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchIssueAction(cid: string): Promise<IssueActionRecord | null> {
  const normCid = cid.trim().toUpperCase();
  if (!normCid) return null;
  try {
    const res = await fetch(`/api/ops/issue-action/${encodeURIComponent(normCid)}`);
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const json = (await res.json()) as { action?: IssueActionRecord | null };
      if (json.action) {
        writeLocalIssueAction(json.action);
        return json.action;
      }
      return null;
    }
  } catch {
    // Fallback to localStorage cache
  }
  return readLocalIssueActions()[normCid] ?? null;
}

export async function saveIssueAction(
  adminEmail: string,
  payload: {
    cid: string;
    statusOverride?: import('../types/ops').CanonicalLifecycleStatus | '';
    assignedIrOverride?: string;
    followUpAt?: number | null;
    actionTag: IssueActionTag | '';
    actionNote: string;
  }
): Promise<{
  ok: boolean;
  action?: IssueActionRecord;
  history?: import('../types/ops').IssueStatusHistoryRecord[];
  version?: number;
  error?: string;
}> {
  const normCid = payload.cid.trim().toUpperCase();
  if (!normCid) return { ok: false, error: 'CID required' };
  const optimistic: IssueActionRecord = {
    cid: normCid,
    statusOverride: payload.statusOverride ?? '',
    assignedIrOverride: payload.assignedIrOverride ?? '',
    followUpAt: payload.followUpAt ?? null,
    actionTag: payload.actionTag,
    actionNote: payload.actionNote.trim(),
    updatedBy: adminEmail,
    updatedAt: Date.now(),
  };

  try {
    const res = await fetch('/api/ops/issue-action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': adminEmail,
      },
      body: JSON.stringify({
        cid: normCid,
        statusOverride: payload.statusOverride ?? '',
        assignedIrOverride: payload.assignedIrOverride ?? '',
        followUpAt: payload.followUpAt ?? null,
        actionTag: payload.actionTag,
        actionNote: payload.actionNote.trim(),
      }),
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const json = (await res.json()) as {
        ok?: boolean;
        action?: IssueActionRecord;
        history?: import('../types/ops').IssueStatusHistoryRecord[];
        version?: number;
        error?: string;
      };
      const saved = json.action ?? optimistic;
      writeLocalIssueAction(saved);
      return { ok: true, action: saved, history: json.history, version: json.version };
    }
    const errJson = await res.json().catch(() => ({}));
    return { ok: false, error: (errJson as { error?: string }).error || `HTTP ${res.status}` };
  } catch {
    writeLocalIssueAction(optimistic);
    return { ok: true, action: optimistic };
  }
}
