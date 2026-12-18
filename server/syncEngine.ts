import crypto from 'crypto';
import type {
  AsyncSyncState,
  RecordStorageBackend,
  ServerMetaState,
  ServerTabConfigItem,
} from './types.ts';
import { getDhakaCurrentMonthKey, getDhakaLastNMonthKeys, parseServerSheetDate } from './dateUtils.ts';
import {
  colIndexToA1Letter,
  computeTailRowsHash,
  detectServerAllDbCols,
  detectServerNfcrCols,
  getBoundaryAnchorColIndices,
  isBlankSheetIdentityRow,
  isMeaningfulCell,
  mapServerAllDbBatch,
  mapServerNfcrBatch,
  parseCsvMatrix,
  SPREADSHEET_ID_RE,
} from './sheetMapper.ts';

interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export const DEFAULT_SYNC_BOT_EMAIL = 'sheet-sync-bot@gen-lang-client-0569995543.iam.gserviceaccount.com';

const SHEET_READ_CHUNK = 10000;
const DB_BATCH_SIZE = 2500;
const BOUNDARY_SCAN_INITIAL_WINDOW = 10000;
const TAIL_HASH_WINDOW = 50;
const NFCR_TAIL_HASH_WINDOW = 4500;
const CONSECUTIVE_BLANK_BREAK_LIMIT = 100;
const STALE_LOCK_MS = 3 * 60 * 1000; // 3-minute stale lease TTL
const HISTORICAL_SYNC_CADENCE_MS = 30 * 60 * 1000; // Check locked/historical tabs once per 30 mins
const AUTO_PRUNE_INTERVAL_MS = 24 * 3600 * 1000;
const MAX_TAB_CONCURRENCY = 2;

let serviceAccountTokenCache: { token: string; expiresAt: number } | null = null;
let lastAutoSyncAttemptAt = 0;

export function getServiceAccountCreds(): ServiceAccountCreds | null {
  const raw = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ServiceAccountCreds>;
      if (parsed.client_email && parsed.private_key) {
        return {
          client_email: String(parsed.client_email).trim(),
          private_key: String(parsed.private_key).replace(/\\n/g, '\n'),
          token_uri: parsed.token_uri ? String(parsed.token_uri).trim() : 'https://oauth2.googleapis.com/token',
        };
      }
    } catch {
      // Malformed JSON ignored safely; try split env vars next
    }
  }

  const splitEmail = String(process.env.GOOGLE_CLIENT_EMAIL ?? '').trim();
  const splitKey = String(process.env.GOOGLE_PRIVATE_KEY ?? '').trim();
  if (splitEmail && splitKey) {
    return {
      client_email: splitEmail,
      private_key: splitKey.replace(/\\n/g, '\n'),
      token_uri: String(process.env.GOOGLE_TOKEN_URI ?? '').trim() || 'https://oauth2.googleapis.com/token',
    };
  }
  return null;
}

const SERVICE_ACCOUNT_FALLBACK_HINT = 'your Google Service Account (GOOGLE_CLIENT_EMAIL)';

export function getServiceAccountBotInfo(): { botEmail: string; configured: boolean } {
  const creds = getServiceAccountCreds();
  if (creds) {
    return { botEmail: creds.client_email, configured: true };
  }
  const splitEmail = String(process.env.GOOGLE_CLIENT_EMAIL ?? '').trim();
  return {
    botEmail: splitEmail,
    configured: false,
  };
}

export const asyncSyncState: AsyncSyncState = {
  isRunning: false,
  mode: 'idle',
  authMode: getServiceAccountCreds() ? 'service-account' : 'link-viewer',
  state: 'idle',
  currentTab: '',
  currentDb: '',
  currentMonthKey: '',
  syncedRows: 0,
  totalRows: 0,
  tabsCompleted: 0,
  totalTabs: 0,
  phase: 'Idle',
  startedAt: 0,
  lockedUntil: 0,
  finishedAt: 0,
  lastRunAt: 0,
  lastSuccessAt: 0,
  lastMessage: 'Waiting for Google Sheet sync.',
  error: null,
  botEmail: getServiceAccountBotInfo().botEmail,
  permissionDeniedSheets: [],
};

export function checkAndResetStaleSyncLock(): boolean {
  if (asyncSyncState.isRunning && asyncSyncState.startedAt > 0) {
    const now = Date.now();
    const expiredLease = asyncSyncState.lockedUntil && asyncSyncState.lockedUntil > 0 && now > asyncSyncState.lockedUntil;
    const exceededHardTtl = now - asyncSyncState.startedAt > STALE_LOCK_MS && (!asyncSyncState.lockedUntil || now > asyncSyncState.lockedUntil);
    if (expiredLease || exceededHardTtl) {
      asyncSyncState.isRunning = false;
      asyncSyncState.mode = 'idle';
      asyncSyncState.state = 'error';
      asyncSyncState.phase = 'Reset stale lock (>3m)';
      asyncSyncState.error = 'Previous sync exceeded 3-minute lease TTL and was safely reset.';
      asyncSyncState.lockedUntil = 0;
      asyncSyncState.finishedAt = now;
      return true;
    }
  }
  return false;
}

function renewSyncLease(): void {
  if (asyncSyncState.isRunning) {
    asyncSyncState.lockedUntil = Date.now() + STALE_LOCK_MS;
  }
}

function isRetryableStatusOrError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('AUTH_401') || msg.includes('AUTH_403') || msg.includes('Invalid spreadsheetId')) {
    return false;
  }
  return (
    msg.includes('(429)') ||
    msg.includes('(500)') ||
    msg.includes('(502)') ||
    msg.includes('(503)') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  );
}

async function withRetryBackoff<T>(label: string, fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRetryableStatusOrError(err) || attempt === maxAttempts - 1) {
        throw err;
      }
      const baseMs = 500 * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 250);
      const delay = baseMs + jitterMs;
      console.warn(`[sync-retry] ${label} attempt ${attempt + 1} failed (${err instanceof Error ? err.message : err}); retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function getServiceAccountAccessToken(creds: ServiceAccountCreds): Promise<string> {
  if (serviceAccountTokenCache && Date.now() < serviceAccountTokenCache.expiresAt - 60000) {
    return serviceAccountTokenCache.token;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );
  const signInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.private_key));
  const assertion = `${signInput}.${signature}`;

  const tokenRes = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`Service account OAuth failed (${tokenRes.status})`);
  }
  const json = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error('Service account token response missing access_token');
  }
  serviceAccountTokenCache = {
    token: json.access_token,
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
  };
  return json.access_token;
}

// PRIORITY 1: Server Service Account (24/7 primary) -> PRIORITY 2: Admin OAuth -> PRIORITY 3: Public Viewer CSV
export async function resolveSheetAccessToken(ephemeralOAuthToken?: string): Promise<{
  token: string;
  authMode: AsyncSyncState['authMode'];
  botEmail: string;
  oauthFallbackToken: string;
}> {
  const botInfo = getServiceAccountBotInfo();
  const cleanOAuth = ephemeralOAuthToken ? String(ephemeralOAuthToken).trim() : '';
  const creds = getServiceAccountCreds();

  if (creds) {
    try {
      const saToken = await getServiceAccountAccessToken(creds);
      return {
        token: saToken,
        authMode: 'service-account',
        botEmail: creds.client_email,
        oauthFallbackToken: cleanOAuth,
      };
    } catch (err) {
      console.warn('Service account auth failed, checking fallback:', err instanceof Error ? err.message : err);
    }
  }

  if (cleanOAuth) {
    return {
      token: cleanOAuth,
      authMode: 'oauth',
      botEmail: botInfo.botEmail,
      oauthFallbackToken: cleanOAuth,
    };
  }

  return {
    token: '',
    authMode: 'link-viewer',
    botEmail: botInfo.botEmail,
    oauthFallbackToken: '',
  };
}

export function scanBottomUpLastRealDataRow(columnArrays: unknown[][], firstRow = 1): number {
  let maxLen = 0;
  for (const col of columnArrays) {
    if (Array.isArray(col) && col.length > maxLen) {
      maxLen = col.length;
    }
  }
  for (let r = maxLen - 1; r >= (firstRow === 1 ? 1 : 0); r--) {
    for (const col of columnArrays) {
      if (Array.isArray(col) && r < col.length && isMeaningfulCell(col[r])) {
        return firstRow + r;
      }
    }
  }
  return firstRow === 1 ? 1 : firstRow - 1;
}

export function getTailMaxDateIso(
  headers: string[],
  tailRows: unknown[][],
  monthKey: string,
  db: 'all' | 'nfcr'
): string {
  if (!tailRows || tailRows.length === 0) return '';
  const cols = db === 'all' ? detectServerAllDbCols(headers) : detectServerNfcrCols(headers);
  let maxIso = '';
  const startIdx = Math.max(0, tailRows.length - 300);
  for (let i = startIdx; i < tailRows.length; i++) {
    const row = tailRows[i];
    if (!Array.isArray(row)) continue;
    const rawDate = cols.date >= 0 ? row[cols.date] : '';
    const rawTs = cols.timestamp >= 0 ? row[cols.timestamp] : '';
    const parsed = parseServerSheetDate(rawDate, rawTs, monthKey);
    if (parsed.dateIso && parsed.dateIso.startsWith(`${monthKey}-`) && parsed.dateIso > maxIso) {
      maxIso = parsed.dateIso;
    }
  }
  return maxIso;
}

export function analyzeChunkWithBlankBreaker(
  rows: unknown[][],
  anchorIndices: number[],
  initialConsecutiveBlanks = 0,
  stopOnBlankRun = false
): {
  trimmedRows: unknown[][];
  nonBlankCount: number;
  lastRealOffset: number;
  consecutiveBlanks: number;
  hitBreak: boolean;
} {
  let consecutiveBlanks = initialConsecutiveBlanks;
  let nonBlankCount = 0;
  let lastRealOffset = -1;
  let hitBreak = false;

  for (let i = 0; i < rows.length; i++) {
    if (isBlankSheetIdentityRow(rows[i], anchorIndices)) {
      consecutiveBlanks++;
      if (stopOnBlankRun && consecutiveBlanks >= CONSECUTIVE_BLANK_BREAK_LIMIT) {
        hitBreak = true;
        break;
      }
    } else {
      consecutiveBlanks = 0;
      nonBlankCount++;
      lastRealOffset = i;
    }
  }

  return {
    trimmedRows: lastRealOffset >= 0 ? rows.slice(0, lastRealOffset + 1) : [],
    nonBlankCount,
    lastRealOffset,
    consecutiveBlanks,
    hitBreak,
  };
}

async function fetchPublicCsvTabRows(
  spreadsheetId: string,
  sheetId: number,
  tabTitle: string
): Promise<unknown[][] | null> {
  if (!SPREADSHEET_ID_RE.test(spreadsheetId)) {
    throw new Error('Invalid spreadsheetId');
  }
  const urls: string[] = [];
  if (Number.isFinite(sheetId) && sheetId >= 0) {
    urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&gid=${Math.trunc(sheetId)}`);
  }
  if (tabTitle) {
    urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabTitle)}`);
  }

  return withRetryBackoff(`CSV:${tabTitle}`, async () => {
    for (const url of urls) {
      const res = await fetch(url, { redirect: 'follow' });
      const ct = String(res.headers.get('content-type') ?? '').toLowerCase();
      if (res.url.includes('accounts.google.com') || ct.includes('text/html')) {
        return null;
      }
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`Public CSV transient error (${res.status})`);
      }
      if (!res.ok) continue;
      const text = await res.text();
      const trimmed = text.trimStart();
      if (!trimmed || trimmed.startsWith('<')) {
        return null;
      }
      return parseCsvMatrix(text);
    }
    return null;
  });
}

async function fetchSheetsV4Header(
  spreadsheetId: string,
  tabTitle: string,
  accessToken: string
): Promise<string[] | null> {
  const safeSheet = `'${tabTitle.replace(/'/g, "''")}'`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`${safeSheet}!1:1`)}?valueRenderOption=UNFORMATTED_VALUE`;
  return withRetryBackoff(`v4-header:${tabTitle}`, async () => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`AUTH_${res.status}`);
    }
    if (!res.ok) {
      throw new Error(`Sheets API v4 header fetch failed (${res.status})`);
    }
    const json = (await res.json()) as { values?: unknown[][] };
    const row = json.values?.[0];
    if (!row || row.length === 0) return null;
    return row.map((h) => String(h ?? '').trim());
  });
}

async function fetchSheetsV4RowCounts(
  spreadsheetId: string,
  accessToken: string
): Promise<Map<number, number>> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}?fields=sheets(properties(sheetId,gridProperties(rowCount)))`;
  return withRetryBackoff(`v4-grid-rows:${spreadsheetId}`, async () => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`AUTH_${res.status}`);
    }
    if (!res.ok) {
      throw new Error(`Sheets API v4 metadata fetch failed (${res.status})`);
    }
    const json = (await res.json()) as {
      sheets?: Array<{
        properties?: { sheetId?: number; gridProperties?: { rowCount?: number } };
      }>;
    };
    return new Map(
      (json.sheets ?? []).flatMap((sheet) => {
        const sheetId = Number(sheet.properties?.sheetId);
        const rowCount = Number(sheet.properties?.gridProperties?.rowCount);
        return Number.isFinite(sheetId) && Number.isFinite(rowCount) && rowCount > 0
          ? [[sheetId, rowCount] as const]
          : [];
      })
    );
  });
}

async function fetchLastRealDataRowV4(
  spreadsheetId: string,
  tabTitle: string,
  anchorIndices: number[],
  accessToken: string,
  rowCountHint = 0
): Promise<number> {
  const safeSheet = `'${tabTitle.replace(/'/g, "''")}'`;
  const colIndices = anchorIndices.length > 0 ? anchorIndices.slice(0, 4) : [0, 1, 2, 3];
  const fetchBoundaryColumns = async (startRow: number, endRow: number): Promise<unknown[][]> => {
    const params = new URLSearchParams({
      majorDimension: 'COLUMNS',
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
    for (const idx of colIndices) {
      const colLetter = colIndexToA1Letter(idx);
      const range = startRow === 1 ? `${colLetter}:${colLetter}` : `${colLetter}${startRow}:${colLetter}${endRow}`;
      params.append('ranges', `${safeSheet}!${range}`);
    }
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchGet?${params.toString()}`;
    return withRetryBackoff(`v4-boundary:${tabTitle}:${startRow}-${endRow}`, async () => {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.status === 401 || res.status === 403) {
        throw new Error(`AUTH_${res.status}`);
      }
      if (!res.ok) {
        throw new Error(`Sheets API v4 boundary scan failed (${res.status})`);
      }
      const json = (await res.json()) as {
        valueRanges?: Array<{ values?: unknown[][] }>;
      };
      return (json.valueRanges ?? []).map((vr) => vr.values?.[0] ?? []);
    });
  };

  if (!Number.isFinite(rowCountHint) || rowCountHint <= 1) {
    return scanBottomUpLastRealDataRow(await fetchBoundaryColumns(1, 0));
  }

  let endRow = Math.max(2, Math.trunc(rowCountHint));
  let windowSize = BOUNDARY_SCAN_INITIAL_WINDOW;
  while (endRow >= 2) {
    const startRow = Math.max(2, endRow - windowSize + 1);
    const columnArrays = await fetchBoundaryColumns(startRow, endRow);
    const lastRealRow = scanBottomUpLastRealDataRow(columnArrays, startRow);
    if (lastRealRow >= startRow) return lastRealRow;
    endRow = startRow - 1;
    windowSize = Math.min(windowSize * 2, endRow - 1);
  }
  return 1;
}

async function fetchSheetsV4Chunk(
  spreadsheetId: string,
  tabTitle: string,
  startRow: number,
  endRow: number,
  lastColLetter: string,
  accessToken: string
): Promise<unknown[][]> {
  const safeSheet = `'${tabTitle.replace(/'/g, "''")}'`;
  const range = `${safeSheet}!A${startRow}:${lastColLetter}${endRow}`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
  return withRetryBackoff(`v4-chunk:${tabTitle}:${startRow}-${endRow}`, async () => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`AUTH_${res.status}`);
    }
    if (!res.ok) {
      throw new Error(`Sheets API v4 chunk fetch failed (${res.status})`);
    }
    const json = (await res.json()) as { values?: unknown[][] };
    return json.values ?? [];
  });
}

async function upsertSequentiallyInBatches(
  storage: RecordStorageBackend,
  db: 'all' | 'nfcr',
  headers: string[],
  rows: unknown[][],
  monthKey: string,
  sourceTabKey: string,
  startSheetRowNum: number
): Promise<number> {
  if (rows.length === 0) return 0;
  let written = 0;
  for (let i = 0; i < rows.length; i += DB_BATCH_SIZE) {
    const slice = rows.slice(i, i + DB_BATCH_SIZE);
    const mapped =
      db === 'all'
        ? mapServerAllDbBatch(headers, slice, monthKey, sourceTabKey, startSheetRowNum + i)
        : mapServerNfcrBatch(headers, slice, monthKey, sourceTabKey, startSheetRowNum + i);
    if (mapped.length > 0) {
      await storage.upsertBatch(db, mapped);
      written += mapped.length;
      asyncSyncState.syncedRows += mapped.length;
      renewSyncLease();
    }
  }
  return written;
}

export interface StartSyncOptions {
  mode: 'full' | 'tail';
  targetMonthKey?: string;
  targetTabKey?: string;
  tabs?: ServerTabConfigItem[];
  accessToken?: string;
  triggeredBy: string;
}

export async function runSequentialSyncJob(params: {
  storage: RecordStorageBackend;
  serverMeta: ServerMetaState;
  persistMeta: () => Promise<void>;
  onSummaryMutated?: () => void;
  options: StartSyncOptions;
}): Promise<void> {
  const { storage, serverMeta, persistMeta, onSummaryMutated, options } = params;
  const t0 = Date.now();
  const ephemeralOAuthToken = options.accessToken ? String(options.accessToken).trim() : '';
  let anyRowsSynced = false;

  try {
    const syncCfg = serverMeta.syncConfig as {
      tabs?: ServerTabConfigItem[];
    } | null;

    const rawTabs = Array.isArray(options.tabs) && options.tabs.length > 0 ? options.tabs : syncCfg?.tabs ?? [];
    const validTabs = rawTabs.filter(
      (t) =>
        t &&
        SPREADSHEET_ID_RE.test(String(t.spreadsheetId ?? '')) &&
        (t.database === 'all' || t.database === 'nfcr') &&
        /^\d{4}-\d{2}$/.test(String(t.monthKey ?? ''))
    );

    const calMonth = getDhakaCurrentMonthKey();
    const sortedTabMonths = Array.from(new Set(validTabs.map((t) => t.monthKey))).sort();
    const anchor =
      sortedTabMonths.length > 0 && sortedTabMonths[sortedTabMonths.length - 1] > calMonth
        ? sortedTabMonths[sortedTabMonths.length - 1]
        : calMonth;
    const keep4M = getDhakaLastNMonthKeys(anchor, 4);
    const runningMonthKey = sortedTabMonths.includes(calMonth)
      ? calMonth
      : sortedTabMonths[sortedTabMonths.length - 1] ?? calMonth;

    let targetTabs = validTabs.filter((t) => keep4M.includes(t.monthKey));
    if (options.targetTabKey) {
      targetTabs = targetTabs.filter(
        (t) => `${t.spreadsheetId}::${t.title}::${t.database}::${t.monthKey}` === options.targetTabKey
      );
    } else if (options.targetMonthKey && /^\d{4}-\d{2}$/.test(options.targetMonthKey)) {
      targetTabs = targetTabs.filter((t) => t.monthKey === options.targetMonthKey);
    } else if (options.mode === 'tail') {
      // Running-Month Priority: always check Running Month tabs; check historical/locked tabs once every 30 minutes
      const nowMs = Date.now();
      const isAutoTail = options.triggeredBy === 'server-auto-sync';
      const prioritized: ServerTabConfigItem[] = [];
      for (const tab of targetTabs) {
        const isRunningTab = tab.monthKey === runningMonthKey && !tab.locked;
        if (isRunningTab) {
          prioritized.push(tab);
        } else {
          const sourceTabKey = `${tab.spreadsheetId}::${tab.title}::${tab.database}::${tab.monthKey}`;
          const prev = await storage.getSyncTabState(sourceTabKey);
          if (!prev) {
            if (!isAutoTail) prioritized.push(tab);
            continue;
          }
          const lastCheck = prev.lastCheckedAt || prev.updatedAt || 0;
          if (nowMs - lastCheck >= HISTORICAL_SYNC_CADENCE_MS) {
            prioritized.push(tab);
          }
        }
      }
      targetTabs = prioritized;
    }

    // Order running month tabs first, then newer months, alternating/keeping order clean
    targetTabs.sort((a, b) => {
      const aRun = a.monthKey === runningMonthKey && !a.locked ? 0 : 1;
      const bRun = b.monthKey === runningMonthKey && !b.locked ? 0 : 1;
      if (aRun !== bRun) return aRun - bRun;
      return b.monthKey.localeCompare(a.monthKey) || a.database.localeCompare(b.database);
    });

    asyncSyncState.totalTabs = targetTabs.length;
    asyncSyncState.tabsCompleted = 0;
    asyncSyncState.syncedRows = 0;
    asyncSyncState.totalRows = 0;

    if (targetTabs.length === 0) {
      asyncSyncState.state = 'ok';
      asyncSyncState.phase = 'Up-to-date (no tabs due for sync)';
      asyncSyncState.lastMessage = 'Running Month & historical schedule up-to-date.';
      asyncSyncState.lastSuccessAt = Date.now();
      return;
    }

    const resolvedAuth = await resolveSheetAccessToken(ephemeralOAuthToken);
    const activeToken = resolvedAuth.token;
    const botEmail = resolvedAuth.botEmail;
    let usedAuthMode: AsyncSyncState['authMode'] = resolvedAuth.authMode;
    asyncSyncState.authMode = usedAuthMode;
    asyncSyncState.botEmail = botEmail;
    asyncSyncState.permissionDeniedSheets = [];

    let needsSharing = false;
    let skippedByHashCount = 0;
    const permissionDeniedMap = new Map<string, { spreadsheetId: string; title: string }>();
    const gridRowsBySpreadsheet = new Map<string, Promise<Map<number, number> | null>>();
    const getCurrentGridRowCount = (tab: ServerTabConfigItem, token: string): Promise<number> => {
      let rowCounts = gridRowsBySpreadsheet.get(tab.spreadsheetId);
      if (!rowCounts) {
        rowCounts = fetchSheetsV4RowCounts(tab.spreadsheetId, token).catch((err) => {
          console.warn(
            `Sheets metadata unavailable for "${tab.title}", using full-column boundary scan:`,
            err instanceof Error ? err.message : err
          );
          return null;
        });
        gridRowsBySpreadsheet.set(tab.spreadsheetId, rowCounts);
      }
      return rowCounts.then((counts) => counts?.get(Number(tab.sheetId)) ?? 0);
    };

    const processSingleTab = async (tab: ServerTabConfigItem): Promise<void> => {
      const sourceTabKey = `${tab.spreadsheetId}::${tab.title}::${tab.database}::${tab.monthKey}`;
      asyncSyncState.currentTab = tab.title;
      asyncSyncState.currentDb = tab.database;
      asyncSyncState.currentMonthKey = tab.monthKey;
      asyncSyncState.phase = `Detecting boundary & tail hash for ${tab.title} (${tab.monthKey})...`;
      renewSyncLease();

      let tabSyncedViaV4 = false;
      let tabAuthDenied403 = false;
      let tabLastRowProcessed = 1;
      let tabRealMappedRows = 0;
      let tabTailHash = '';
      let tabWritten = 0;
      let skippedFast = false;

      const tryReadV4WithToken = async (tok: string): Promise<boolean> => {
        const [headers, currentGridRowCount] = await Promise.all([
          fetchSheetsV4Header(tab.spreadsheetId, tab.title, tok),
          getCurrentGridRowCount(tab, tok),
        ]);
        if (!headers || headers.length === 0) return false;

        const anchorIndices = getBoundaryAnchorColIndices(headers, tab.database);
        const lastColLetter = colIndexToA1Letter(Math.max(27, headers.length - 1));
        const prevState = await storage.getSyncTabState(sourceTabKey);

        asyncSyncState.phase = `Scanning recent 4-col boundary for ${tab.title}...`;
        const lastRealDataRow = await fetchLastRealDataRowV4(
          tab.spreadsheetId,
          tab.title,
          anchorIndices,
          tok,
          currentGridRowCount
        );

        if (lastRealDataRow <= 1) {
          tabLastRowProcessed = 1;
          tabRealMappedRows = 0;
          tabTailHash = computeTailRowsHash(1, []);
          asyncSyncState.phase = `Empty tab ${tab.title} — skipped.`;
          return true;
        }

        // Fetch rolling tail window (4500 rows for active NFCR edits; 50 rows for 300k+ All DB tabs)
        const effectiveTailWindow = tab.database === 'nfcr' ? NFCR_TAIL_HASH_WINDOW : TAIL_HASH_WINDOW;
        const tailWindowStart = Math.max(2, lastRealDataRow - effectiveTailWindow + 1);
        const tailRows = await fetchSheetsV4Chunk(
          tab.spreadsheetId,
          tab.title,
          tailWindowStart,
          lastRealDataRow,
          lastColLetter,
          tok
        );
        tabTailHash = computeTailRowsHash(lastRealDataRow, tailRows);

        const savedLastRealRow = prevState?.lastSyncedRow ?? 1;
        const summarySnapshot = serverMeta.summary as {
          latestDateIso?: string;
          recentMonths?: Array<{ monthKey?: string; latestDateIso?: string }>;
        } | null;
        const cachedMonthLatest =
          summarySnapshot?.recentMonths?.find((m) => m.monthKey === tab.monthKey)?.latestDateIso ||
          (tab.monthKey === runningMonthKey ? summarySnapshot?.latestDateIso : '') ||
          '';
        const tailMaxDateIso = getTailMaxDateIso(headers, tailRows, tab.monthKey, tab.database);
        const tailHasNewerDateThanDb = Boolean(
          tailMaxDateIso && (!cachedMonthLatest || tailMaxDateIso > cachedMonthLatest)
        );
        if (
          options.mode === 'tail' &&
          prevState &&
          prevState.lastSyncedRow === lastRealDataRow &&
          prevState.totalRows > 0 &&
          prevState.tailHash &&
          prevState.tailHash === tabTailHash &&
          !tailHasNewerDateThanDb
        ) {
          tabLastRowProcessed = lastRealDataRow;
          tabRealMappedRows = prevState.totalRows;
          skippedFast = true;
          skippedByHashCount++;
          asyncSyncState.phase = `Fast-skip ${tab.title} (tail unchanged · row ${lastRealDataRow.toLocaleString()})`;
          return true;
        }

        let startRow = 2;
        if (options.mode === 'tail' && savedLastRealRow > 2 && !tailHasNewerDateThanDb) {
          startRow = Math.max(2, Math.min(savedLastRealRow, lastRealDataRow) - effectiveTailWindow);
        }

        // If entire tail diff fits inside already-fetched tailRows, reuse zero-extra-fetch!
        if (startRow >= tailWindowStart) {
          const offset = startRow - tailWindowStart;
          const relevantSlice = tailRows.slice(offset);
          const analysis = analyzeChunkWithBlankBreaker(relevantSlice, anchorIndices, 0);
          asyncSyncState.totalRows += analysis.nonBlankCount;
          if (analysis.trimmedRows.length > 0) {
            const w = await upsertSequentiallyInBatches(
              storage,
              tab.database,
              headers,
              analysis.trimmedRows,
              tab.monthKey,
              sourceTabKey,
              startRow
            );
            tabWritten += w;
            tabRealMappedRows += w;
            if (w > 0) anyRowsSynced = true;
          }
          tabLastRowProcessed = analysis.lastRealOffset >= 0 ? startRow + analysis.lastRealOffset : lastRealDataRow;
          if (options.mode === 'tail' && prevState) {
            tabRealMappedRows = Math.max(prevState.totalRows, tabRealMappedRows);
          }
          return true;
        }

        const firstEndRow = Math.min(startRow + SHEET_READ_CHUNK - 1, lastRealDataRow);
        let highestRealRowSeen = startRow - 1;
        let pendingUpsert: Promise<number> = Promise.resolve(0);
        let nextStartRow = startRow;
        let consecutiveBlanks = 0;
        let currentFetch: Promise<unknown[][]> | null = fetchSheetsV4Chunk(
          tab.spreadsheetId,
          tab.title,
          nextStartRow,
          firstEndRow,
          lastColLetter,
          tok
        );

        // Pipelined bounded 10k chunk fetch + blank-row break + 2.5k UNNEST DB upsert
        while (currentFetch) {
          const chunkStart = nextStartRow;
          let chunkRows: unknown[][] | null = await currentFetch;
          currentFetch = null;
          if (chunkRows.length === 0) break;

          const analysis = analyzeChunkWithBlankBreaker(chunkRows, anchorIndices, consecutiveBlanks);
          consecutiveBlanks = analysis.consecutiveBlanks;
          chunkRows = null; // Free raw response immediately to keep RAM << 512MB

          if (analysis.lastRealOffset >= 0) {
            highestRealRowSeen = Math.max(highestRealRowSeen, chunkStart + analysis.lastRealOffset);
          }
          asyncSyncState.totalRows += analysis.nonBlankCount;

          const chunkEnd = Math.min(chunkStart + SHEET_READ_CHUNK - 1, lastRealDataRow);
          if (!analysis.hitBreak && chunkEnd < lastRealDataRow) {
            nextStartRow = chunkEnd + 1;
            const nextEnd = Math.min(nextStartRow + SHEET_READ_CHUNK - 1, lastRealDataRow);
            currentFetch = fetchSheetsV4Chunk(
              tab.spreadsheetId,
              tab.title,
              nextStartRow,
              nextEnd,
              lastColLetter,
              tok
            );
          }

          if (analysis.trimmedRows.length > 0) {
            await pendingUpsert;
            const sliceRef = analysis.trimmedRows;
            asyncSyncState.phase = `Upserting ${tab.title} (${chunkStart.toLocaleString()}–${Math.min(
              chunkStart + sliceRef.length - 1,
              lastRealDataRow
            ).toLocaleString()} / ${lastRealDataRow.toLocaleString()} · 2.5k UNNEST)...`;
            pendingUpsert = upsertSequentiallyInBatches(
              storage,
              tab.database,
              headers,
              sliceRef,
              tab.monthKey,
              sourceTabKey,
              chunkStart
            ).then((w) => {
              tabWritten += w;
              tabRealMappedRows += w;
              if (w > 0) anyRowsSynced = true;
              return w;
            });
          }

          if (analysis.hitBreak) {
            currentFetch = null;
            break;
          }
        }

        await pendingUpsert;
        tabLastRowProcessed = highestRealRowSeen >= 2 ? highestRealRowSeen : lastRealDataRow;
        if (options.mode === 'tail' && prevState) {
          tabRealMappedRows = Math.max(prevState.totalRows, tabRealMappedRows);
        }
        return true;
      };

      if (activeToken) {
        try {
          tabSyncedViaV4 = await tryReadV4WithToken(activeToken);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg === 'AUTH_403' || msg === 'AUTH_401') {
            tabAuthDenied403 = true;
            if (resolvedAuth.oauthFallbackToken && resolvedAuth.oauthFallbackToken !== activeToken) {
              try {
                tabSyncedViaV4 = await tryReadV4WithToken(resolvedAuth.oauthFallbackToken);
                if (tabSyncedViaV4) usedAuthMode = 'oauth';
              } catch (oauthErr) {
                console.warn(
                  `OAuth fallback also denied on "${tab.title}":`,
                  oauthErr instanceof Error ? oauthErr.message : oauthErr
                );
              }
            }
          } else {
            console.warn(`Sheets v4 failed on tab "${tab.title}":`, msg);
          }
        }
      }

      if (!tabSyncedViaV4) {
        asyncSyncState.phase = `CSV stream reading ${tab.title} (${tab.monthKey})...`;
        let csvRows: unknown[][] | null = await fetchPublicCsvTabRows(tab.spreadsheetId, Number(tab.sheetId), tab.title);
        if (!csvRows) {
          needsSharing = true;
          if (tabAuthDenied403 || resolvedAuth.authMode === 'service-account' || !activeToken) {
            permissionDeniedMap.set(tab.spreadsheetId, {
              spreadsheetId: tab.spreadsheetId,
              title: tab.title,
            });
            asyncSyncState.permissionDeniedSheets = Array.from(permissionDeniedMap.values());
          }
          const shareTarget = botEmail || SERVICE_ACCOUNT_FALLBACK_HINT;
          asyncSyncState.phase = `Permission Denied (403) on ${tab.title} — share Viewer access with ${shareTarget}`;
          asyncSyncState.tabsCompleted++;
          return;
        }
        if (csvRows.length > 1) {
          const headers = csvRows[0].map((h) => String(h ?? '').trim());
          const anchorIndices = getBoundaryAnchorColIndices(headers, tab.database);
          const colArrays = anchorIndices.map((idx) => csvRows!.map((row) => row[idx]));
          const lastRealDataRow = scanBottomUpLastRealDataRow(colArrays);

          const prevState = await storage.getSyncTabState(sourceTabKey);
          const effectiveTailWindow = tab.database === 'nfcr' ? NFCR_TAIL_HASH_WINDOW : TAIL_HASH_WINDOW;
          const tailStartIdx = Math.max(1, lastRealDataRow - effectiveTailWindow);
          const tailSlice = csvRows.slice(tailStartIdx, lastRealDataRow);
          tabTailHash = computeTailRowsHash(lastRealDataRow, tailSlice);

          const savedLastRealRow = prevState?.lastSyncedRow ?? 1;
          const summarySnapshot = serverMeta.summary as {
            latestDateIso?: string;
            recentMonths?: Array<{ monthKey?: string; latestDateIso?: string }>;
          } | null;
          const cachedMonthLatest =
            summarySnapshot?.recentMonths?.find((m) => m.monthKey === tab.monthKey)?.latestDateIso ||
            (tab.monthKey === runningMonthKey ? summarySnapshot?.latestDateIso : '') ||
            '';
          const tailMaxDateIso = getTailMaxDateIso(headers, tailSlice, tab.monthKey, tab.database);
          const tailHasNewerDateThanDb = Boolean(
            tailMaxDateIso && (!cachedMonthLatest || tailMaxDateIso > cachedMonthLatest)
          );
          if (
            options.mode === 'tail' &&
            prevState &&
            prevState.lastSyncedRow === lastRealDataRow &&
            prevState.totalRows > 0 &&
            prevState.tailHash &&
            prevState.tailHash === tabTailHash &&
            !tailHasNewerDateThanDb
          ) {
            tabLastRowProcessed = lastRealDataRow;
            tabRealMappedRows = prevState.totalRows;
            skippedFast = true;
            skippedByHashCount++;
            csvRows = null;
          } else {
            let startRow = 2;
            if (options.mode === 'tail' && savedLastRealRow > 2 && !tailHasNewerDateThanDb) {
              startRow = Math.max(2, Math.min(savedLastRealRow, lastRealDataRow) - effectiveTailWindow);
            }
            if (lastRealDataRow <= 1 || startRow > lastRealDataRow) {
              tabLastRowProcessed = lastRealDataRow;
              tabRealMappedRows = prevState?.totalRows ?? 0;
              csvRows = null;
            } else {
              const rawSlice = csvRows.slice(startRow - 1, lastRealDataRow);
              csvRows = null; // Free full raw matrix promptly before batch upsert
              const analysis = analyzeChunkWithBlankBreaker(rawSlice, anchorIndices, 0);
              asyncSyncState.totalRows += analysis.nonBlankCount;
              if (analysis.trimmedRows.length > 0) {
                for (let offset = 0; offset < analysis.trimmedRows.length; offset += SHEET_READ_CHUNK) {
                  const chunkSlice = analysis.trimmedRows.slice(offset, offset + SHEET_READ_CHUNK);
                  asyncSyncState.phase = `Upserting ${tab.title} (${(startRow + offset).toLocaleString()}–${Math.min(
                    startRow + offset + chunkSlice.length - 1,
                    lastRealDataRow
                  ).toLocaleString()} · 2.5k UNNEST)...`;
                  const written = await upsertSequentiallyInBatches(
                    storage,
                    tab.database,
                    headers,
                    chunkSlice,
                    tab.monthKey,
                    sourceTabKey,
                    startRow + offset
                  );
                  tabWritten += written;
                  renewSyncLease();
                  if (written > 0) anyRowsSynced = true;
                }
                tabRealMappedRows =
                  options.mode === 'tail' && prevState
                    ? Math.max(prevState.totalRows, tabWritten)
                    : tabWritten;
              }
              tabLastRowProcessed =
                analysis.lastRealOffset >= 0 ? startRow + analysis.lastRealOffset : lastRealDataRow;
              if (!activeToken) usedAuthMode = 'link-viewer';
            }
          }
        }
        csvRows = null;
      }

      const nowTs = Date.now();
      await storage.saveSyncTabState({
        sourceTabKey,
        lastSyncedRow: tabLastRowProcessed,
        totalRows: tabRealMappedRows,
        updatedAt: skippedFast && prevUpdatedOrNow(tabWritten) === 0 ? (await storage.getSyncTabState(sourceTabKey))?.updatedAt || nowTs : nowTs,
        tailHash: tabTailHash,
        lastCheckedAt: nowTs,
      });
      asyncSyncState.tabsCompleted++;
      renewSyncLease();
    };

    // Bounded Concurrency = 2 scheduler (prefers pairing distinct db tables 'all' + 'nfcr')
    const pendingTabs = [...targetTabs];
    const activeDbs = new Set<'all' | 'nfcr'>();
    const pickNextTab = (): ServerTabConfigItem | undefined => {
      if (pendingTabs.length === 0) return undefined;
      const idleDbIdx = pendingTabs.findIndex((t) => !activeDbs.has(t.database));
      if (idleDbIdx !== -1) {
        return pendingTabs.splice(idleDbIdx, 1)[0];
      }
      return pendingTabs.shift();
    };

    let workerFailed = false;
    let workerError: unknown;
    const runWorker = async () => {
      while (!workerFailed) {
        const nextTab = pickNextTab();
        if (!nextTab) break;
        activeDbs.add(nextTab.database);
        try {
          await processSingleTab(nextTab);
        } catch (err) {
          if (!workerFailed) {
            workerFailed = true;
            workerError = err;
          }
        } finally {
          activeDbs.delete(nextTab.database);
        }
      }
    };

    const workerCount = Math.min(MAX_TAB_CONCURRENCY, targetTabs.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    if (workerFailed) throw workerError;

    // 4-Month Rolling Auto-Prune ONLY once every 24h (never on every 30s Tail-Sync)
    const now = Date.now();
    let prunedRows = 0;
    if (now - (serverMeta.lastAutoPruneAt || 0) >= AUTO_PRUNE_INTERVAL_MS && keep4M.length > 0) {
      prunedRows = await storage.pruneMonths(keep4M);
      serverMeta.lastAutoPruneAt = now;
      if (prunedRows > 0) anyRowsSynced = true;
    }

    const preSummaryCounts = (serverMeta.summary as { globalCounts?: { allDb4M?: number; nfcr4M?: number } } | null)?.globalCounts;
    const dbCountsBeforeSummary = await storage.getCounts();
    const countsDrift =
      Number(preSummaryCounts?.allDb4M ?? -1) !== dbCountsBeforeSummary.allCount ||
      Number(preSummaryCounts?.nfcr4M ?? -1) !== dbCountsBeforeSummary.nfcrCount;

    if (anyRowsSynced || prunedRows > 0 || !serverMeta.summary || options.mode === 'full' || countsDrift) {
      asyncSyncState.phase = 'Rebuilding PostgreSQL summary & KPI cache...';
      const duration = Date.now() - t0;
      serverMeta.summary = await storage.buildRunningMonthSummary(duration);
      serverMeta.version = Date.now();
      serverMeta.lastPublishedAt = serverMeta.version;
      serverMeta.publishedBy = options.triggeredBy;
      await persistMeta();
      onSummaryMutated?.();
    }

    const finalCounts = await storage.getCounts();
    const deniedList = Array.from(permissionDeniedMap.values());
    asyncSyncState.permissionDeniedSheets = deniedList;
    asyncSyncState.authMode = usedAuthMode;

    const shareTarget = botEmail || SERVICE_ACCOUNT_FALLBACK_HINT;
    if (deniedList.length > 0) {
      const idsLabel = deniedList.map((d) => `${d.spreadsheetId} (${d.title})`).join(', ');
      asyncSyncState.state = 'needs-sharing';
      asyncSyncState.phase = `403 Permission Denied — share Viewer with ${shareTarget}`;
      asyncSyncState.error = `403 Permission Denied on Spreadsheet ID(s): ${idsLabel}. Share "Viewer" access with ${shareTarget} in Google Sheets.`;
      asyncSyncState.lastMessage = anyRowsSynced
        ? `Synced ${asyncSyncState.syncedRows.toLocaleString()} row(s), but 403 Permission Denied on: ${idsLabel}. Share Viewer access with ${shareTarget}.`
        : asyncSyncState.error;
    } else if (needsSharing && !anyRowsSynced) {
      asyncSyncState.authMode = 'oauth-only';
      asyncSyncState.state = 'needs-sharing';
      asyncSyncState.phase = 'Requires Viewer access or Service Account';
      asyncSyncState.lastMessage = `Sheet is private — share "Viewer" access with ${shareTarget} (or connect Admin Google OAuth).`;
    } else {
      asyncSyncState.state = 'ok';
      asyncSyncState.phase = 'Completed';
      asyncSyncState.lastSuccessAt = Date.now();
      const skipNote = skippedByHashCount > 0 ? ` · ${skippedByHashCount} fast-skipped` : '';
      asyncSyncState.lastMessage = `Synced ${asyncSyncState.syncedRows.toLocaleString()} real row(s) across ${asyncSyncState.tabsCompleted}/${targetTabs.length} tab(s)${skipNote} · DB: ${finalCounts.allCount.toLocaleString()} All / ${finalCounts.nfcrCount.toLocaleString()} NFCR.`;
    }
  } catch (err) {
    const originalError = err instanceof Error ? err.message : 'Sync failed';
    let errorMessage = originalError;
    if (anyRowsSynced) {
      try {
        serverMeta.summary = await storage.buildRunningMonthSummary(Date.now() - t0);
        serverMeta.version = Date.now();
        serverMeta.lastPublishedAt = serverMeta.version;
        serverMeta.publishedBy = options.triggeredBy;
        await persistMeta();
        onSummaryMutated?.();
      } catch (summaryErr) {
        const summaryMessage = summaryErr instanceof Error ? summaryErr.message : 'Unknown summary rebuild error';
        errorMessage = `${originalError}; summary refresh also failed: ${summaryMessage}`;
      }
    }
    asyncSyncState.state = 'error';
    asyncSyncState.phase = 'Sync failed';
    asyncSyncState.error = errorMessage;
    asyncSyncState.lastMessage = asyncSyncState.error;
  } finally {
    asyncSyncState.isRunning = false;
    asyncSyncState.mode = 'idle';
    asyncSyncState.lockedUntil = 0;
    asyncSyncState.finishedAt = Date.now();
    asyncSyncState.lastRunAt = asyncSyncState.finishedAt;
  }
}

function prevUpdatedOrNow(written: number): number {
  return written > 0 ? 1 : 0;
}

export function triggerBackgroundSync(params: {
  storage: RecordStorageBackend;
  serverMeta: ServerMetaState;
  persistMeta: () => Promise<void>;
  onSummaryMutated?: () => void;
  options: StartSyncOptions;
}): { accepted: boolean; reason?: string } {
  checkAndResetStaleSyncLock();
  if (asyncSyncState.isRunning) {
    return { accepted: false, reason: 'Sync already in progress.' };
  }

  const now = Date.now();
  asyncSyncState.isRunning = true;
  asyncSyncState.mode = params.options.mode;
  asyncSyncState.state = 'syncing';
  asyncSyncState.phase = params.options.mode === 'full' ? 'Starting Full Re-Sync...' : 'Starting Tail-Sync...';
  asyncSyncState.error = null;
  asyncSyncState.permissionDeniedSheets = [];
  asyncSyncState.botEmail = getServiceAccountBotInfo().botEmail;
  asyncSyncState.startedAt = now;
  asyncSyncState.lockedUntil = now + STALE_LOCK_MS;
  asyncSyncState.finishedAt = 0;
  asyncSyncState.currentTab = '';
  asyncSyncState.currentDb = '';
  asyncSyncState.currentMonthKey = params.options.targetMonthKey ?? '';
  asyncSyncState.syncedRows = 0;
  asyncSyncState.totalRows = 0;
  asyncSyncState.tabsCompleted = 0;
  asyncSyncState.totalTabs = 0;

  void runSequentialSyncJob(params);
  return { accepted: true };
}

export function maybeTriggerAutoTailSync(params: {
  storage: RecordStorageBackend;
  serverMeta: ServerMetaState;
  persistMeta: () => Promise<void>;
  onSummaryMutated?: () => void;
}): void {
  checkAndResetStaleSyncLock();
  if (asyncSyncState.isRunning) return;
  const syncCfg = params.serverMeta.syncConfig as {
    autoSyncEnabled?: boolean;
    autoSyncIntervalSec?: 30 | 60;
    tabs?: ServerTabConfigItem[];
  } | null;
  if (!syncCfg || syncCfg.autoSyncEnabled === false || !Array.isArray(syncCfg.tabs) || syncCfg.tabs.length === 0) {
    return;
  }
  const now = Date.now();
  const minIntervalMs = syncCfg.autoSyncIntervalSec === 60 ? 55000 : 28000;
  if (now - lastAutoSyncAttemptAt < minIntervalMs) return;
  lastAutoSyncAttemptAt = now;

  triggerBackgroundSync({
    storage: params.storage,
    serverMeta: params.serverMeta,
    persistMeta: params.persistMeta,
    onSummaryMutated: params.onSummaryMutated,
    options: {
      mode: 'tail',
      triggeredBy: 'server-auto-sync',
    },
  });
}
