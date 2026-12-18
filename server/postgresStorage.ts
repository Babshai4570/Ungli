import crypto from 'node:crypto';
import dns from 'node:dns';
import type {
  AllFcrLogRecord,
  CanonicalLifecycleStatus,
  IssueActionRecord,
  IssueStatusHistoryRecord,
  NfcrLogRecord,
  ParcelRepeatCall,
  ParcelRepeatStats,
  RecordStorageBackend,
  ResolverTicketStatusTab,
  ResolverTicketsResult,
  ServerCube,
  SyncTabStateRecord,
} from './types.ts';
import {
  SLA_AT_RISK_WINDOW_MS,
  SLA_WINDOW_MS,
  applyEffectiveNfcrAction,
  formatServerLag,
  normalizeCanonicalLifecycleStatus,
  normalizeServerAgentKey,
  normalizeServerAgentName,
  normalizeServerDisplayName,
  resolveCanonicalServerShift,
  resolveEffectiveServerFcrCallType,
  sanitizePgText,
  toDisplayLifecycleStatus,
} from './sheetMapper.ts';
import {
  getDhakaCurrentMonthKey,
  getServerClampedSatFriWeek,
  getServerMonthStartEndIso,
  toDhakaIsoDate,
} from './dateUtils.ts';
import { assembleRunningMonthSummary, buildSingleMonthSnapshot } from './summaryAggregator.ts';

interface PgClientLike {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  release: () => void;
}

interface PgPoolLike {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  connect: () => Promise<PgClientLike>;
  on?: (event: string, listener: (err: Error) => void) => void;
  end?: () => Promise<void>;
}

const PRIMARY_ADMIN = 'afjal.steadfast@gmail.com';
const PG_CHUNK = 2500;

function sanitizeJsonString(obj: unknown): string {
  const str = JSON.stringify(obj);
  return str.indexOf('\u0000') !== -1 ? str.replace(/\u0000/g, '') : str;
}

function mapPgAllRow(row: Record<string, unknown>): AllFcrLogRecord {
  const logDate = String(row.log_date ?? '');
  const phone = String(row.phone ?? '');
  const agentName = String(row.agent_name ?? 'Unassigned');
  const hubName = String(row.hub_name ?? 'Unassigned');
  return {
    id: String(row.id ?? ''),
    rowHash: String(row.row_hash ?? ''),
    monthKey: String(row.month_key ?? ''),
    rowIndex: Number(row.row_index ?? 0),
    logDate,
    dateIso: logDate,
    dateTime: String(row.date_time ?? ''),
    timestamp: Number(row.ts ?? 0),
    shift: String(row.shift ?? 'Other'),
    cid: String(row.cid ?? ''),
    merchantId: String(row.merchant_id ?? ''),
    phone,
    callerNumber: phone,
    agentName,
    ibAgent: agentName,
    callType: String(row.call_type ?? 'General Query'),
    queryType: String(row.query_type ?? '—'),
    generalQuery: String(row.general_query ?? ''),
    complainType: String(row.complain_type ?? ''),
    hubName,
    hub: hubName,
    nfcrEscalated: Boolean(row.nfcr_escalated),
    nfcrEscalatedRaw: String(row.nfcr_escalated_raw ?? ''),
    ibComments: String(row.ib_comments ?? ''),
    irRemarks: String(row.ir_remarks ?? ''),
    emailAddress: String(row.email_address ?? ''),
    merchantTicketId: String(row.merchant_ticket_id ?? ''),
    sourceTabKey: String(row.source_tab_key ?? ''),
  };
}

function mapPgIssueActionFromRow(row: Record<string, unknown>, prefix = ''): IssueActionRecord | null {
  const cid = String(row[`${prefix}cid`] ?? row.cid ?? '').trim().toUpperCase();
  if (!cid) return null;
  const statusOverride = String(row[`${prefix}status_override`] ?? '');
  const assignedIrOverride = String(row[`${prefix}assigned_ir_override`] ?? '');
  const followUpRaw = row[`${prefix}follow_up_at`];
  const actionTag = String(row[`${prefix}action_tag`] ?? '');
  const actionNote = String(row[`${prefix}action_note`] ?? '');
  const updatedBy = String(row[`${prefix}updated_by`] ?? '');
  const updatedAt = Number(row[`${prefix}updated_at`] ?? 0) || 0;
  if (!statusOverride && !assignedIrOverride && !followUpRaw && !actionTag && !actionNote && !updatedAt) {
    return null;
  }
  return {
    cid,
    statusOverride: statusOverride as CanonicalLifecycleStatus | '',
    assignedIrOverride,
    followUpAt: followUpRaw !== null && followUpRaw !== undefined && Number(followUpRaw) > 0 ? Number(followUpRaw) : null,
    actionTag,
    actionNote,
    updatedBy,
    updatedAt,
  };
}

function getPgNfcrEventTimestamp(n: NfcrLogRecord): number {
  if (n.solveTime && n.solveTime.trim() && n.solveTime.trim() !== '—') {
    const parsed = Date.parse(n.solveTime.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (n.assignTimestamp && n.assignTimestamp > 0) return n.assignTimestamp;
  if (n.timestamp && n.timestamp > 0) return n.timestamp;
  if (/^\d{4}-\d{2}-\d{2}$/.test(n.logDate)) {
    const parsed = Date.parse(`${n.logDate}T00:00:00+06:00`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function mapPgNfcrRow(row: Record<string, unknown>): NfcrLogRecord {
  const logDate = String(row.log_date ?? '');
  const phone = String(row.phone ?? '');
  const agentName = String(row.agent_name ?? 'Unassigned');
  const hubName = String(row.hub_name ?? 'Unassigned');
  const status = String(row.status ?? 'Pending');
  const base: NfcrLogRecord = {
    id: String(row.id ?? ''),
    rowHash: String(row.row_hash ?? ''),
    monthKey: String(row.month_key ?? ''),
    rowIndex: Number(row.row_index ?? 0),
    logDate,
    dateIso: logDate,
    callDateTime: String(row.call_date_time ?? ''),
    timestamp: Number(row.ts ?? 0),
    liveAssignTime: String(row.live_assign_time ?? '—'),
    assignTimestamp: row.assign_ts !== null && row.assign_ts !== undefined ? Number(row.assign_ts) : null,
    firstActionAt: row.first_action_at !== null && row.first_action_at !== undefined && Number(row.first_action_at) > 0 ? Number(row.first_action_at) : null,
    solveTime: String(row.solve_time ?? ''),
    handoffLagMinutes: row.handoff_lag_minutes !== null && row.handoff_lag_minutes !== undefined ? Number(row.handoff_lag_minutes) : null,
    handoffLagLabel: String(row.handoff_lag_label ?? formatServerLag(null)),
    slaStatus: (String(row.sla_status ?? 'Awaiting Assignment') as NfcrLogRecord['slaStatus']),
    slaCompliant: Boolean(row.sla_compliant),
    cid: String(row.cid ?? ''),
    merchantId: String(row.merchant_id ?? ''),
    phone,
    callerNumber: phone,
    agentName,
    ibAgent: agentName,
    issueResolver: String(row.issue_resolver ?? 'Unassigned'),
    complainType: String(row.complain_type ?? 'Unspecified'),
    hubName,
    hub: hubName,
    division: String(row.division ?? '—'),
    zone: String(row.zone ?? ''),
    status,
    currentStatus: status,
    feedbackCallStatus: String(row.feedback_call_status ?? '—'),
    irRemarks: String(row.ir_remarks ?? ''),
    category: String(row.category ?? ''),
    hour: String(row.hour ?? ''),
    emailAddress: String(row.email_address ?? ''),
    generalQuery: String(row.general_query ?? ''),
    ibComments: String(row.ib_comments ?? ''),
    queryType: String(row.query_type ?? ''),
    callType: String(row.call_type ?? ''),
    shift: String(row.shift ?? ''),
    sourceTabKey: String(row.source_tab_key ?? ''),
  };
  const action = mapPgIssueActionFromRow(row, '_ia_');
  return applyEffectiveNfcrAction(base, action);
}

function normalizeDatabaseUrl(rawUrl: string): string {
  return String(rawUrl ?? '').trim().replace(/^["']|["']$/g, '').trim();
}

async function resolveSupabaseDirectFallbackUrl(connStr: string): Promise<string | null> {
  try {
    const parsed = new URL(connStr);
    if (!parsed.hostname.endsWith('.pooler.supabase.com')) return null;
    const userMatch = /^postgres\.([a-z0-9]+)$/i.exec(decodeURIComponent(parsed.username || ''));
    if (!userMatch) return null;
    const projectRef = userMatch[1];
    const directHost = `db.${projectRef}.supabase.co`;
    await dns.promises.lookup(directHost);
    parsed.hostname = directHost;
    parsed.port = '5432';
    parsed.username = 'postgres';
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function createPostgresStorage(databaseUrl: string): Promise<RecordStorageBackend> {
  const cleanUrl = normalizeDatabaseUrl(databaseUrl);
  if (!cleanUrl) {
    throw new Error('Empty DATABASE_URL');
  }

  const pgMod = await import('pg');
  const PoolCtor = (pgMod.Pool ?? pgMod.default?.Pool) as new (opts: Record<string, unknown>) => PgPoolLike;
  if (!PoolCtor) {
    throw new Error('pg Pool constructor not found');
  }

  const openVerifiedPool = async (connStr: string): Promise<PgPoolLike> => {
    const isLocal = /localhost|127\.0\.0\.1/.test(connStr);
    const candidate = new PoolCtor({
      connectionString: connStr,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
    });
    candidate.on?.('error', () => {
      // Prevent unhandled 'error' events on idle PostgreSQL sockets
    });
    try {
      await candidate.query('SELECT 1');
      return candidate;
    } catch (err) {
      await candidate.end?.().catch(() => {});
      throw err;
    }
  };

  let pool: PgPoolLike;
  try {
    pool = await openVerifiedPool(cleanUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/tenant\/user .* not found|tenant or user not found/i.test(msg)) {
      const directUrl = await resolveSupabaseDirectFallbackUrl(cleanUrl);
      if (directUrl) {
        pool = await openVerifiedPool(directUrl);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ops_meta (
      id INTEGER PRIMARY KEY,
      version BIGINT NOT NULL DEFAULT 0,
      last_published_at BIGINT NOT NULL DEFAULT 0,
      published_by TEXT,
      summary JSONB,
      restricted_zones JSONB NOT NULL DEFAULT '[]'::jsonb,
      allowed_admins JSONB NOT NULL DEFAULT '[]'::jsonb,
      sync_config JSONB,
      last_auto_prune_at BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE ops_meta ADD COLUMN IF NOT EXISTS sync_config JSONB;
    ALTER TABLE ops_meta ADD COLUMN IF NOT EXISTS last_auto_prune_at BIGINT NOT NULL DEFAULT 0;

    DROP TABLE IF EXISTS all_db, nfcr_db;

    CREATE TABLE IF NOT EXISTS all_fcr_logs (
      id TEXT PRIMARY KEY,
      row_hash TEXT UNIQUE NOT NULL,
      month_key TEXT NOT NULL,
      row_index INTEGER NOT NULL DEFAULT 0,
      log_date TEXT NOT NULL,
      date_time TEXT NOT NULL DEFAULT '',
      ts BIGINT NOT NULL DEFAULT 0,
      shift TEXT NOT NULL DEFAULT 'Other',
      cid TEXT NOT NULL DEFAULT '',
      merchant_id TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT 'Unassigned',
      call_type TEXT NOT NULL DEFAULT 'General Query',
      query_type TEXT NOT NULL DEFAULT '',
      general_query TEXT NOT NULL DEFAULT '',
      complain_type TEXT NOT NULL DEFAULT '',
      hub_name TEXT NOT NULL DEFAULT 'Unassigned',
      nfcr_escalated BOOLEAN NOT NULL DEFAULT FALSE,
      nfcr_escalated_raw TEXT NOT NULL DEFAULT 'No',
      ib_comments TEXT NOT NULL DEFAULT '',
      ir_remarks TEXT NOT NULL DEFAULT '',
      email_address TEXT NOT NULL DEFAULT '',
      merchant_ticket_id TEXT NOT NULL DEFAULT '',
      source_tab_key TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_fcr_log_date ON all_fcr_logs (log_date);
    CREATE INDEX IF NOT EXISTS idx_fcr_agent ON all_fcr_logs (agent_name);
    CREATE INDEX IF NOT EXISTS idx_fcr_month ON all_fcr_logs (month_key);
    CREATE INDEX IF NOT EXISTS idx_fcr_status ON all_fcr_logs (nfcr_escalated);
    CREATE INDEX IF NOT EXISTS idx_fcr_cid ON all_fcr_logs (cid);
    CREATE INDEX IF NOT EXISTS idx_fcr_cid_upper ON all_fcr_logs (UPPER(cid));
    CREATE INDEX IF NOT EXISTS idx_fcr_cid_lower ON all_fcr_logs (LOWER(cid));
    CREATE INDEX IF NOT EXISTS idx_fcr_phone ON all_fcr_logs (phone);
    CREATE INDEX IF NOT EXISTS idx_fcr_phone_lower ON all_fcr_logs (LOWER(phone));
    CREATE INDEX IF NOT EXISTS idx_fcr_merchant ON all_fcr_logs (merchant_id);
    CREATE INDEX IF NOT EXISTS idx_fcr_merchant_lower ON all_fcr_logs (LOWER(merchant_id));
    CREATE INDEX IF NOT EXISTS idx_fcr_hub ON all_fcr_logs (hub_name);
    CREATE INDEX IF NOT EXISTS idx_fcr_hub_lower ON all_fcr_logs (LOWER(hub_name));
    CREATE INDEX IF NOT EXISTS idx_fcr_agent_lower ON all_fcr_logs (LOWER(agent_name));
    CREATE INDEX IF NOT EXISTS idx_fcr_agent_norm ON all_fcr_logs (LOWER(REGEXP_REPLACE(TRIM(agent_name), '\\s+', ' ', 'g')));
    CREATE INDEX IF NOT EXISTS idx_fcr_month_date ON all_fcr_logs (month_key, log_date);
    CREATE INDEX IF NOT EXISTS idx_fcr_ts ON all_fcr_logs (ts DESC);
    CREATE INDEX IF NOT EXISTS idx_fcr_tab ON all_fcr_logs (source_tab_key);

    CREATE TABLE IF NOT EXISTS nfcr_logs (
      id TEXT PRIMARY KEY,
      row_hash TEXT UNIQUE NOT NULL,
      month_key TEXT NOT NULL,
      row_index INTEGER NOT NULL DEFAULT 0,
      log_date TEXT NOT NULL,
      call_date_time TEXT NOT NULL DEFAULT '',
      ts BIGINT NOT NULL DEFAULT 0,
      live_assign_time TEXT NOT NULL DEFAULT '—',
      assign_ts BIGINT,
      first_action_at BIGINT,
      solve_time TEXT NOT NULL DEFAULT '',
      handoff_lag_minutes INTEGER,
      handoff_lag_label TEXT NOT NULL DEFAULT '—',
      sla_status TEXT NOT NULL DEFAULT 'Awaiting Assignment',
      sla_compliant BOOLEAN NOT NULL DEFAULT FALSE,
      cid TEXT NOT NULL DEFAULT '',
      merchant_id TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT 'Unassigned',
      issue_resolver TEXT NOT NULL DEFAULT 'Unassigned',
      complain_type TEXT NOT NULL DEFAULT 'Unspecified',
      hub_name TEXT NOT NULL DEFAULT 'Unassigned',
      division TEXT NOT NULL DEFAULT '—',
      zone TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      feedback_call_status TEXT NOT NULL DEFAULT '—',
      ir_remarks TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      hour TEXT NOT NULL DEFAULT '',
      email_address TEXT NOT NULL DEFAULT '',
      general_query TEXT NOT NULL DEFAULT '',
      ib_comments TEXT NOT NULL DEFAULT '',
      query_type TEXT NOT NULL DEFAULT '',
      call_type TEXT NOT NULL DEFAULT '',
      shift TEXT NOT NULL DEFAULT '',
      source_tab_key TEXT NOT NULL DEFAULT ''
    );
    ALTER TABLE nfcr_logs ADD COLUMN IF NOT EXISTS shift TEXT NOT NULL DEFAULT '';
    ALTER TABLE nfcr_logs ADD COLUMN IF NOT EXISTS solve_time TEXT NOT NULL DEFAULT '';
    ALTER TABLE nfcr_logs ADD COLUMN IF NOT EXISTS first_action_at BIGINT;
    CREATE INDEX IF NOT EXISTS idx_nfcr_log_date ON nfcr_logs (log_date);
    CREATE INDEX IF NOT EXISTS idx_nfcr_agent ON nfcr_logs (agent_name);
    CREATE INDEX IF NOT EXISTS idx_nfcr_resolver ON nfcr_logs (issue_resolver);
    CREATE INDEX IF NOT EXISTS idx_nfcr_month ON nfcr_logs (month_key);
    CREATE INDEX IF NOT EXISTS idx_nfcr_status ON nfcr_logs (status);
    CREATE INDEX IF NOT EXISTS idx_nfcr_cid ON nfcr_logs (cid);
    CREATE INDEX IF NOT EXISTS idx_nfcr_cid_upper ON nfcr_logs (UPPER(cid));
    CREATE INDEX IF NOT EXISTS idx_nfcr_cid_lower ON nfcr_logs (LOWER(cid));
    CREATE INDEX IF NOT EXISTS idx_nfcr_phone ON nfcr_logs (phone);
    CREATE INDEX IF NOT EXISTS idx_nfcr_phone_lower ON nfcr_logs (LOWER(phone));
    CREATE INDEX IF NOT EXISTS idx_nfcr_merchant ON nfcr_logs (merchant_id);
    CREATE INDEX IF NOT EXISTS idx_nfcr_merchant_lower ON nfcr_logs (LOWER(merchant_id));
    CREATE INDEX IF NOT EXISTS idx_nfcr_hub ON nfcr_logs (hub_name);
    CREATE INDEX IF NOT EXISTS idx_nfcr_hub_lower ON nfcr_logs (LOWER(hub_name));
    CREATE INDEX IF NOT EXISTS idx_nfcr_agent_lower ON nfcr_logs (LOWER(agent_name));
    CREATE INDEX IF NOT EXISTS idx_nfcr_resolver_lower ON nfcr_logs (LOWER(issue_resolver));
    CREATE INDEX IF NOT EXISTS idx_nfcr_agent_norm ON nfcr_logs (LOWER(REGEXP_REPLACE(TRIM(agent_name), '\\s+', ' ', 'g')));
    CREATE INDEX IF NOT EXISTS idx_nfcr_resolver_norm ON nfcr_logs (LOWER(REGEXP_REPLACE(TRIM(issue_resolver), '\\s+', ' ', 'g')));
    CREATE INDEX IF NOT EXISTS idx_nfcr_month_date ON nfcr_logs (month_key, log_date);
    CREATE INDEX IF NOT EXISTS idx_nfcr_ts ON nfcr_logs (ts DESC);
    CREATE INDEX IF NOT EXISTS idx_nfcr_tab ON nfcr_logs (source_tab_key);

    CREATE TABLE IF NOT EXISTS sync_tab_state (
      source_tab_key TEXT PRIMARY KEY,
      last_synced_row INTEGER NOT NULL DEFAULT 1,
      total_rows INTEGER NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL DEFAULT 0,
      tail_hash TEXT NOT NULL DEFAULT '',
      last_checked_at BIGINT NOT NULL DEFAULT 0
    );
    ALTER TABLE sync_tab_state ADD COLUMN IF NOT EXISTS tail_hash TEXT NOT NULL DEFAULT '';
    ALTER TABLE sync_tab_state ADD COLUMN IF NOT EXISTS last_checked_at BIGINT NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS issue_actions (
      cid TEXT PRIMARY KEY,
      status_override TEXT NOT NULL DEFAULT '',
      assigned_ir_override TEXT NOT NULL DEFAULT '',
      follow_up_at BIGINT,
      action_tag TEXT NOT NULL DEFAULT '',
      action_note TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at BIGINT NOT NULL DEFAULT 0
    );
    ALTER TABLE issue_actions ADD COLUMN IF NOT EXISTS status_override TEXT NOT NULL DEFAULT '';
    ALTER TABLE issue_actions ADD COLUMN IF NOT EXISTS assigned_ir_override TEXT NOT NULL DEFAULT '';
    ALTER TABLE issue_actions ADD COLUMN IF NOT EXISTS follow_up_at BIGINT;
    CREATE INDEX IF NOT EXISTS idx_issue_actions_followup ON issue_actions (follow_up_at);

    CREATE TABLE IF NOT EXISTS issue_status_history (
      id TEXT PRIMARY KEY,
      cid TEXT NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL DEFAULT '',
      assigned_ir TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      follow_up_at BIGINT,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hist_cid_created ON issue_status_history (UPPER(cid), created_at DESC);

    DELETE FROM all_fcr_logs WHERE log_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
    DELETE FROM nfcr_logs WHERE log_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

    UPDATE nfcr_logs
    SET status = CASE
      WHEN LOWER(TRIM(status)) = 'unassigned' THEN 'Unassigned'
      WHEN LOWER(TRIM(status)) LIKE '%solv%' OR LOWER(TRIM(status)) LIKE '%resolv%' OR LOWER(TRIM(status)) LIKE '%clos%' OR LOWER(TRIM(status)) IN ('done', 'completed') THEN 'Solved'
      WHEN LOWER(TRIM(status)) LIKE '%hold%' THEN 'Hold'
      WHEN LOWER(TRIM(status)) LIKE '%follow%' THEN 'Follow-up'
      WHEN LOWER(TRIM(status)) LIKE '%escal%' THEN 'Escalated'
      WHEN LOWER(TRIM(status)) LIKE '%prog%' OR LOWER(TRIM(status)) LIKE '%work%' OR LOWER(TRIM(status)) LIKE '%process%' OR LOWER(TRIM(status)) LIKE '%assign%' OR LOWER(TRIM(status)) = 'in_progress' THEN 'In Progress'
      ELSE 'Pending'
    END
    WHERE status NOT IN ('Pending', 'In Progress', 'Hold', 'Follow-up', 'Escalated', 'Solved', 'Unassigned');
  `);

  // Safe pg_trgm + GIN trigram indexes for <100ms ILIKE search across 300k-600k rows
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm;');
    const trgmIndexStmts = [
      'CREATE INDEX IF NOT EXISTS idx_fcr_cid_trgm ON all_fcr_logs USING gin (cid gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_fcr_phone_trgm ON all_fcr_logs USING gin (phone gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_fcr_merchant_trgm ON all_fcr_logs USING gin (merchant_id gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_fcr_hub_trgm ON all_fcr_logs USING gin (hub_name gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_fcr_agent_trgm ON all_fcr_logs USING gin (agent_name gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_cid_trgm ON nfcr_logs USING gin (cid gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_phone_trgm ON nfcr_logs USING gin (phone gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_merchant_trgm ON nfcr_logs USING gin (merchant_id gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_hub_trgm ON nfcr_logs USING gin (hub_name gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_agent_trgm ON nfcr_logs USING gin (agent_name gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_resolver_trgm ON nfcr_logs USING gin (issue_resolver gin_trgm_ops);',
      'CREATE INDEX IF NOT EXISTS idx_fcr_merchant_upper ON all_fcr_logs (UPPER(merchant_id));',
      'CREATE INDEX IF NOT EXISTS idx_nfcr_merchant_upper ON nfcr_logs (UPPER(merchant_id));',
    ];
    for (const stmt of trgmIndexStmts) {
      try {
        await pool.query(stmt);
      } catch {
        // Ignore individual index errors cleanly
      }
    }
  } catch {
    // pg_trgm extension unavailable on restricted host; B-Tree paths still operate
  }
  } catch (initErr) {
    await pool.end?.().catch(() => {});
    throw initErr;
  }

  const storage: RecordStorageBackend = {
    engineName: 'postgres',
    async loadMeta() {
      const res = await pool.query(
        'SELECT version, last_published_at, published_by, summary, restricted_zones, allowed_admins, sync_config, last_auto_prune_at FROM ops_meta WHERE id = 1'
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        version: Number(row.version) || 0,
        lastPublishedAt: Number(row.last_published_at) || 0,
        publishedBy: row.published_by ? String(row.published_by) : null,
        summary: (row.summary as Record<string, unknown> | null) ?? null,
        restrictedZones: Array.isArray(row.restricted_zones) ? row.restricted_zones : [],
        allowedAdmins: Array.isArray(row.allowed_admins) ? (row.allowed_admins as string[]) : [PRIMARY_ADMIN],
        syncConfig: (row.sync_config as Record<string, unknown> | null) ?? null,
        lastAutoPruneAt: Number(row.last_auto_prune_at) || 0,
      };
    },
    async saveMeta(meta) {
      await pool.query(
        `
          INSERT INTO ops_meta (id, version, last_published_at, published_by, summary, restricted_zones, allowed_admins, sync_config, last_auto_prune_at, updated_at)
          VALUES (1, $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8, NOW())
          ON CONFLICT (id) DO UPDATE SET
            version = EXCLUDED.version,
            last_published_at = EXCLUDED.last_published_at,
            published_by = EXCLUDED.published_by,
            summary = EXCLUDED.summary,
            restricted_zones = EXCLUDED.restricted_zones,
            allowed_admins = EXCLUDED.allowed_admins,
            sync_config = EXCLUDED.sync_config,
            last_auto_prune_at = EXCLUDED.last_auto_prune_at,
            updated_at = NOW()
        `,
        [
          Number(meta.version) || 0,
          Number(meta.lastPublishedAt) || 0,
          meta.publishedBy ? sanitizePgText(meta.publishedBy) : null,
          meta.summary ? sanitizeJsonString(meta.summary) : null,
          sanitizeJsonString(meta.restrictedZones ?? []),
          sanitizeJsonString(meta.allowedAdmins ?? [PRIMARY_ADMIN]),
          meta.syncConfig ? sanitizeJsonString(meta.syncConfig) : null,
          Number(meta.lastAutoPruneAt) || 0,
        ]
      );
    },
    async clearAll() {
      await pool.query('TRUNCATE TABLE all_fcr_logs, nfcr_logs, sync_tab_state');
    },
    async deleteByScope({ db: targetDb, monthKey, sourceTabKey, deleteWholeMonth }) {
      const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';
      if (deleteWholeMonth || !sourceTabKey) {
        const res = await pool.query(`DELETE FROM ${table} WHERE month_key = $1`, [sanitizePgText(monthKey)]);
        return res.rowCount ?? 0;
      }
      const res = await pool.query(
        `DELETE FROM ${table} WHERE month_key = $1 AND (source_tab_key = $2 OR source_tab_key = '')`,
        [sanitizePgText(monthKey), sanitizePgText(sourceTabKey)]
      );
      return res.rowCount ?? 0;
    },
    async pruneMonths(keepMonths) {
      if (keepMonths.length === 0) return 0;
      const clean = keepMonths.map((m) => sanitizePgText(m));
      const r1 = await pool.query('DELETE FROM all_fcr_logs WHERE month_key <> ALL($1::text[])', [clean]);
      const r2 = await pool.query('DELETE FROM nfcr_logs WHERE month_key <> ALL($1::text[])', [clean]);
      const states = await pool.query('SELECT source_tab_key FROM sync_tab_state');
      for (const st of states.rows) {
        const key = String(st.source_tab_key ?? '');
        const m = key.split('::').find((seg) => /^\d{4}-\d{2}$/.test(seg)) ?? '';
        if (m && !clean.includes(m)) {
          await pool.query('DELETE FROM sync_tab_state WHERE source_tab_key = $1', [key]);
        }
      }
      return (r1.rowCount ?? 0) + (r2.rowCount ?? 0);
    },
    async upsertBatch(targetDb, records, deleteIds = []) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';

        if (deleteIds.length > 0) {
          for (let i = 0; i < deleteIds.length; i += PG_CHUNK) {
            const slice = deleteIds.slice(i, i + PG_CHUNK).map((id) => sanitizePgText(id));
            await client.query(`DELETE FROM ${table} WHERE id = ANY($1::text[])`, [slice]);
          }
        }

        if (records.length > 0) {
          for (let i = 0; i < records.length; i += PG_CHUNK) {
            const rawSlice = records.slice(i, i + PG_CHUNK);
            const dedup = new Map<string, AllFcrLogRecord | NfcrLogRecord>();
            for (const rec of rawSlice) {
              if (rec && rec.rowHash) dedup.set(String(rec.rowHash), rec);
            }
            const chunk = Array.from(dedup.values());
            if (chunk.length === 0) continue;

            if (targetDb === 'all') {
              const ids: string[] = [];
              const hashes: string[] = [];
              const months: string[] = [];
              const rowIdxs: number[] = [];
              const logDates: string[] = [];
              const dateTimes: string[] = [];
              const timestamps: number[] = [];
              const shifts: string[] = [];
              const cids: string[] = [];
              const merchants: string[] = [];
              const phones: string[] = [];
              const agents: string[] = [];
              const callTypes: string[] = [];
              const queryTypes: string[] = [];
              const generalQueries: string[] = [];
              const complainTypes: string[] = [];
              const hubs: string[] = [];
              const escalatedFlags: boolean[] = [];
              const escalatedRaws: string[] = [];
              const ibComments: string[] = [];
              const irRemarks: string[] = [];
              const emails: string[] = [];
              const tickets: string[] = [];
              const tabKeys: string[] = [];

              for (const item of chunk as AllFcrLogRecord[]) {
                ids.push(sanitizePgText(item.id));
                hashes.push(sanitizePgText(item.rowHash));
                months.push(sanitizePgText(item.monthKey));
                rowIdxs.push(Math.trunc(Number(item.rowIndex) || 0));
                logDates.push(sanitizePgText(item.logDate));
                dateTimes.push(sanitizePgText(item.dateTime));
                timestamps.push(Math.trunc(Number(item.timestamp) || 0));
                shifts.push(sanitizePgText(item.shift));
                cids.push(sanitizePgText(item.cid));
                merchants.push(sanitizePgText(item.merchantId));
                phones.push(sanitizePgText(item.phone));
                agents.push(sanitizePgText(item.agentName));
                callTypes.push(sanitizePgText(item.callType));
                queryTypes.push(sanitizePgText(item.queryType));
                generalQueries.push(sanitizePgText(item.generalQuery));
                complainTypes.push(sanitizePgText(item.complainType));
                hubs.push(sanitizePgText(item.hubName));
                escalatedFlags.push(Boolean(item.nfcrEscalated));
                escalatedRaws.push(sanitizePgText(item.nfcrEscalatedRaw));
                ibComments.push(sanitizePgText(item.ibComments));
                irRemarks.push(sanitizePgText(item.irRemarks));
                emails.push(sanitizePgText(item.emailAddress));
                tickets.push(sanitizePgText(item.merchantTicketId));
                tabKeys.push(sanitizePgText(item.sourceTabKey));
              }

              await client.query(
                `
                  INSERT INTO all_fcr_logs (
                    id, row_hash, month_key, row_index, log_date, date_time, ts, shift, cid, merchant_id,
                    phone, agent_name, call_type, query_type, general_query, complain_type, hub_name,
                    nfcr_escalated, nfcr_escalated_raw, ib_comments, ir_remarks, email_address, merchant_ticket_id, source_tab_key
                  )
                  SELECT * FROM UNNEST(
                    $1::text[], $2::text[], $3::text[], $4::int[], $5::text[], $6::text[], $7::bigint[], $8::text[],
                    $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::text[], $16::text[],
                    $17::text[], $18::boolean[], $19::text[], $20::text[], $21::text[], $22::text[], $23::text[], $24::text[]
                  )
                  ON CONFLICT (row_hash) DO UPDATE SET
                    month_key = EXCLUDED.month_key,
                    row_index = EXCLUDED.row_index,
                    log_date = EXCLUDED.log_date,
                    date_time = EXCLUDED.date_time,
                    ts = EXCLUDED.ts,
                    shift = EXCLUDED.shift,
                    cid = EXCLUDED.cid,
                    merchant_id = EXCLUDED.merchant_id,
                    phone = EXCLUDED.phone,
                    agent_name = EXCLUDED.agent_name,
                    call_type = EXCLUDED.call_type,
                    query_type = EXCLUDED.query_type,
                    general_query = EXCLUDED.general_query,
                    complain_type = EXCLUDED.complain_type,
                    hub_name = EXCLUDED.hub_name,
                    nfcr_escalated = EXCLUDED.nfcr_escalated,
                    nfcr_escalated_raw = EXCLUDED.nfcr_escalated_raw,
                    ib_comments = EXCLUDED.ib_comments,
                    ir_remarks = EXCLUDED.ir_remarks,
                    email_address = EXCLUDED.email_address,
                    merchant_ticket_id = EXCLUDED.merchant_ticket_id,
                    source_tab_key = EXCLUDED.source_tab_key
                  WHERE (
                    all_fcr_logs.month_key, all_fcr_logs.row_index, all_fcr_logs.log_date, all_fcr_logs.date_time,
                    all_fcr_logs.ts, all_fcr_logs.shift, all_fcr_logs.cid, all_fcr_logs.merchant_id, all_fcr_logs.phone,
                    all_fcr_logs.agent_name, all_fcr_logs.call_type, all_fcr_logs.query_type, all_fcr_logs.general_query,
                    all_fcr_logs.complain_type, all_fcr_logs.hub_name, all_fcr_logs.nfcr_escalated, all_fcr_logs.nfcr_escalated_raw,
                    all_fcr_logs.ib_comments, all_fcr_logs.ir_remarks, all_fcr_logs.email_address, all_fcr_logs.merchant_ticket_id,
                    all_fcr_logs.source_tab_key
                  ) IS DISTINCT FROM (
                    EXCLUDED.month_key, EXCLUDED.row_index, EXCLUDED.log_date, EXCLUDED.date_time,
                    EXCLUDED.ts, EXCLUDED.shift, EXCLUDED.cid, EXCLUDED.merchant_id, EXCLUDED.phone,
                    EXCLUDED.agent_name, EXCLUDED.call_type, EXCLUDED.query_type, EXCLUDED.general_query,
                    EXCLUDED.complain_type, EXCLUDED.hub_name, EXCLUDED.nfcr_escalated, EXCLUDED.nfcr_escalated_raw,
                    EXCLUDED.ib_comments, EXCLUDED.ir_remarks, EXCLUDED.email_address, EXCLUDED.merchant_ticket_id,
                    EXCLUDED.source_tab_key
                  )
                `,
                [
                  ids, hashes, months, rowIdxs, logDates, dateTimes, timestamps, shifts,
                  cids, merchants, phones, agents, callTypes, queryTypes, generalQueries, complainTypes,
                  hubs, escalatedFlags, escalatedRaws, ibComments, irRemarks, emails, tickets, tabKeys,
                ]
              );
            } else {
              const ids: string[] = [];
              const hashes: string[] = [];
              const months: string[] = [];
              const rowIdxs: number[] = [];
              const logDates: string[] = [];
              const callDateTimes: string[] = [];
              const timestamps: number[] = [];
              const assignTimes: string[] = [];
              const assignTimestamps: Array<number | null> = [];
              const firstActionAts: Array<number | null> = [];
              const solveTimes: string[] = [];
              const lagMinutes: Array<number | null> = [];
              const lagLabels: string[] = [];
              const slaStatuses: string[] = [];
              const slaCompliantFlags: boolean[] = [];
              const cids: string[] = [];
              const merchants: string[] = [];
              const phones: string[] = [];
              const agents: string[] = [];
              const resolvers: string[] = [];
              const complainTypes: string[] = [];
              const hubs: string[] = [];
              const divisions: string[] = [];
              const zones: string[] = [];
              const statuses: string[] = [];
              const feedbackStatuses: string[] = [];
              const irRemarks: string[] = [];
              const categories: string[] = [];
              const hours: string[] = [];
              const emails: string[] = [];
              const generalQueries: string[] = [];
              const ibComments: string[] = [];
              const queryTypes: string[] = [];
              const callTypes: string[] = [];
              const nfcrShifts: string[] = [];
              const tabKeys: string[] = [];

              for (const item of chunk as NfcrLogRecord[]) {
                ids.push(sanitizePgText(item.id));
                hashes.push(sanitizePgText(item.rowHash));
                months.push(sanitizePgText(item.monthKey));
                rowIdxs.push(Math.trunc(Number(item.rowIndex) || 0));
                logDates.push(sanitizePgText(item.logDate));
                callDateTimes.push(sanitizePgText(item.callDateTime));
                timestamps.push(Math.trunc(Number(item.timestamp) || 0));
                assignTimes.push(sanitizePgText(item.liveAssignTime));
                assignTimestamps.push(item.assignTimestamp !== null ? Math.trunc(Number(item.assignTimestamp)) : null);
                firstActionAts.push(
                  item.firstActionAt !== null && item.firstActionAt !== undefined && Number(item.firstActionAt) > 0
                    ? Math.trunc(Number(item.firstActionAt))
                    : null
                );
                solveTimes.push(sanitizePgText(item.solveTime ?? ''));
                lagMinutes.push(item.handoffLagMinutes !== null ? Math.trunc(Number(item.handoffLagMinutes)) : null);
                lagLabels.push(sanitizePgText(item.handoffLagLabel));
                slaStatuses.push(sanitizePgText(item.slaStatus));
                slaCompliantFlags.push(Boolean(item.slaCompliant));
                cids.push(sanitizePgText(item.cid));
                merchants.push(sanitizePgText(item.merchantId));
                phones.push(sanitizePgText(item.phone));
                agents.push(sanitizePgText(item.agentName));
                resolvers.push(sanitizePgText(item.issueResolver));
                complainTypes.push(sanitizePgText(item.complainType));
                hubs.push(sanitizePgText(item.hubName));
                divisions.push(sanitizePgText(item.division));
                zones.push(sanitizePgText(item.zone));
                statuses.push(sanitizePgText(item.status));
                feedbackStatuses.push(sanitizePgText(item.feedbackCallStatus));
                irRemarks.push(sanitizePgText(item.irRemarks));
                categories.push(sanitizePgText(item.category));
                hours.push(sanitizePgText(item.hour));
                emails.push(sanitizePgText(item.emailAddress));
                generalQueries.push(sanitizePgText(item.generalQuery));
                ibComments.push(sanitizePgText(item.ibComments));
                queryTypes.push(sanitizePgText(item.queryType));
                callTypes.push(sanitizePgText(item.callType));
                nfcrShifts.push(sanitizePgText(item.shift ?? ''));
                tabKeys.push(sanitizePgText(item.sourceTabKey));
              }

              await client.query(
                `
                  INSERT INTO nfcr_logs (
                    id, row_hash, month_key, row_index, log_date, call_date_time, ts, live_assign_time, assign_ts, first_action_at, solve_time,
                    handoff_lag_minutes, handoff_lag_label, sla_status, sla_compliant, cid, merchant_id, phone,
                    agent_name, issue_resolver, complain_type, hub_name, division, zone, status, feedback_call_status,
                    ir_remarks, category, hour, email_address, general_query, ib_comments, query_type, call_type, shift, source_tab_key
                  )
                  SELECT * FROM UNNEST(
                    $1::text[], $2::text[], $3::text[], $4::int[], $5::text[], $6::text[], $7::bigint[], $8::text[], $9::bigint[], $10::bigint[], $11::text[],
                    $12::int[], $13::text[], $14::text[], $15::boolean[], $16::text[], $17::text[], $18::text[],
                    $19::text[], $20::text[], $21::text[], $22::text[], $23::text[], $24::text[], $25::text[], $26::text[],
                    $27::text[], $28::text[], $29::text[], $30::text[], $31::text[], $32::text[], $33::text[], $34::text[], $35::text[], $36::text[]
                  )
                  ON CONFLICT (row_hash) DO UPDATE SET
                    month_key = EXCLUDED.month_key,
                    row_index = EXCLUDED.row_index,
                    log_date = EXCLUDED.log_date,
                    call_date_time = EXCLUDED.call_date_time,
                    ts = EXCLUDED.ts,
                    live_assign_time = EXCLUDED.live_assign_time,
                    assign_ts = EXCLUDED.assign_ts,
                    first_action_at = COALESCE(
                      NULLIF(nfcr_logs.first_action_at, 0),
                      EXCLUDED.first_action_at,
                      CASE
                        WHEN (
                          (lower(nfcr_logs.status) IN ('pending', 'open', '')
                            AND lower(EXCLUDED.status) IN ('in progress', 'working on it', 'hold', 'on hold', 'follow-up', 'follow up', 'solved', 'done', 'closed'))
                          OR (nfcr_logs.ir_remarks = '' AND EXCLUDED.ir_remarks <> '')
                        )
                        THEN (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint
                      END
                    ),
                    solve_time = EXCLUDED.solve_time,
                    handoff_lag_minutes = EXCLUDED.handoff_lag_minutes,
                    handoff_lag_label = EXCLUDED.handoff_lag_label,
                    sla_status = EXCLUDED.sla_status,
                    sla_compliant = EXCLUDED.sla_compliant,
                    cid = EXCLUDED.cid,
                    merchant_id = EXCLUDED.merchant_id,
                    phone = EXCLUDED.phone,
                    agent_name = EXCLUDED.agent_name,
                    issue_resolver = EXCLUDED.issue_resolver,
                    complain_type = EXCLUDED.complain_type,
                    hub_name = EXCLUDED.hub_name,
                    division = EXCLUDED.division,
                    zone = EXCLUDED.zone,
                    status = EXCLUDED.status,
                    feedback_call_status = EXCLUDED.feedback_call_status,
                    ir_remarks = EXCLUDED.ir_remarks,
                    category = EXCLUDED.category,
                    hour = EXCLUDED.hour,
                    email_address = EXCLUDED.email_address,
                    general_query = EXCLUDED.general_query,
                    ib_comments = EXCLUDED.ib_comments,
                    query_type = EXCLUDED.query_type,
                    call_type = EXCLUDED.call_type,
                    shift = EXCLUDED.shift,
                    source_tab_key = EXCLUDED.source_tab_key
                  WHERE (
                    nfcr_logs.month_key, nfcr_logs.row_index, nfcr_logs.log_date, nfcr_logs.call_date_time, nfcr_logs.ts,
                    nfcr_logs.live_assign_time, nfcr_logs.assign_ts, COALESCE(nfcr_logs.first_action_at, 0), nfcr_logs.solve_time, nfcr_logs.handoff_lag_minutes, nfcr_logs.handoff_lag_label,
                    nfcr_logs.sla_status, nfcr_logs.sla_compliant, nfcr_logs.cid, nfcr_logs.merchant_id, nfcr_logs.phone,
                    nfcr_logs.agent_name, nfcr_logs.issue_resolver, nfcr_logs.complain_type, nfcr_logs.hub_name,
                    nfcr_logs.division, nfcr_logs.zone, nfcr_logs.status, nfcr_logs.feedback_call_status, nfcr_logs.ir_remarks,
                    nfcr_logs.category, nfcr_logs.hour, nfcr_logs.email_address, nfcr_logs.general_query, nfcr_logs.ib_comments,
                    nfcr_logs.query_type, nfcr_logs.call_type, nfcr_logs.shift, nfcr_logs.source_tab_key
                  ) IS DISTINCT FROM (
                    EXCLUDED.month_key, EXCLUDED.row_index, EXCLUDED.log_date, EXCLUDED.call_date_time, EXCLUDED.ts,
                    EXCLUDED.live_assign_time, EXCLUDED.assign_ts, COALESCE(NULLIF(nfcr_logs.first_action_at, 0), EXCLUDED.first_action_at, 0), EXCLUDED.solve_time, EXCLUDED.handoff_lag_minutes, EXCLUDED.handoff_lag_label,
                    EXCLUDED.sla_status, EXCLUDED.sla_compliant, EXCLUDED.cid, EXCLUDED.merchant_id, EXCLUDED.phone,
                    EXCLUDED.agent_name, EXCLUDED.issue_resolver, EXCLUDED.complain_type, EXCLUDED.hub_name,
                    EXCLUDED.division, EXCLUDED.zone, EXCLUDED.status, EXCLUDED.feedback_call_status, EXCLUDED.ir_remarks,
                    EXCLUDED.category, EXCLUDED.hour, EXCLUDED.email_address, EXCLUDED.general_query, EXCLUDED.ib_comments,
                    EXCLUDED.query_type, EXCLUDED.call_type, EXCLUDED.shift, EXCLUDED.source_tab_key
                  )
                `,
                [
                  ids, hashes, months, rowIdxs, logDates, callDateTimes, timestamps, assignTimes, assignTimestamps, firstActionAts, solveTimes,
                  lagMinutes, lagLabels, slaStatuses, slaCompliantFlags, cids, merchants, phones,
                  agents, resolvers, complainTypes, hubs, divisions, zones, statuses, feedbackStatuses,
                  irRemarks, categories, hours, emails, generalQueries, ibComments, queryTypes, callTypes, nfcrShifts, tabKeys,
                ]
              );

              // Auto-reconcile sheet SOLVED status vs older manual internal overrides
              const solvedCandidates = (chunk as NfcrLogRecord[]).filter(
                (item) => item.cid && normalizeCanonicalLifecycleStatus(item.status) === 'SOLVED'
              );
              if (solvedCandidates.length > 0) {
                const candCids = Array.from(new Set(solvedCandidates.map((s) => sanitizePgText(s.cid.trim().toUpperCase()))));
                const existingActRes = await client.query(
                  `SELECT cid, status_override, assigned_ir_override, follow_up_at, updated_at FROM issue_actions WHERE cid = ANY($1::text[]) AND status_override <> ''`,
                  [candCids]
                );
                if (existingActRes.rows.length > 0) {
                  const actMap = new Map<string, Record<string, unknown>>();
                  for (const r of existingActRes.rows) {
                    actMap.set(String(r.cid ?? '').toUpperCase(), r);
                  }
                  for (const item of solvedCandidates) {
                    const normCid = item.cid.trim().toUpperCase();
                    const actRow = actMap.get(normCid);
                    if (!actRow) continue;
                    const prevCan = normalizeCanonicalLifecycleStatus(String(actRow.status_override ?? ''));
                    const sheetEventTs = getPgNfcrEventTimestamp(item);
                    const prevUpdatedAt = Number(actRow.updated_at ?? 0);
                    if (prevCan !== 'SOLVED' && sheetEventTs > prevUpdatedAt) {
                      await client.query(
                        `UPDATE issue_actions SET status_override = 'SOLVED', updated_by = 'sheet-sync', updated_at = $2 WHERE cid = $1`,
                        [normCid, sheetEventTs]
                      );
                      await client.query(
                        `INSERT INTO issue_status_history (id, cid, previous_status, new_status, assigned_ir, changed_by, note, follow_up_at, created_at)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                        [
                          crypto.randomUUID(),
                          normCid,
                          toDisplayLifecycleStatus(prevCan),
                          'Solved',
                          sanitizePgText(String(actRow.assigned_ir_override || item.issueResolver || 'Unassigned')),
                          'sheet-sync',
                          'Auto-resolved via Sheet Sync',
                          actRow.follow_up_at !== null && actRow.follow_up_at !== undefined ? Number(actRow.follow_up_at) : null,
                          Date.now(),
                        ]
                      );
                      actRow.status_override = 'SOLVED';
                      actRow.updated_at = sheetEventTs;
                    }
                  }
                }
              }
            }
          }
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async getCounts() {
      const [aRes, nRes] = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS cnt FROM all_fcr_logs'),
        pool.query('SELECT COUNT(*)::int AS cnt FROM nfcr_logs'),
      ]);
      return {
        allCount: Number(aRes.rows[0]?.cnt ?? 0),
        nfcrCount: Number(nRes.rows[0]?.cnt ?? 0),
      };
    },
    async getDistinctMonths() {
      const [aRes, nRes] = await Promise.all([
        pool.query('SELECT DISTINCT month_key FROM all_fcr_logs'),
        pool.query('SELECT DISTINCT month_key FROM nfcr_logs'),
      ]);
      const months = new Set<string>();
      for (const r of [...aRes.rows, ...nRes.rows]) {
        const mk = String(r.month_key ?? '');
        if (/^\d{4}-\d{2}$/.test(mk)) months.add(mk);
      }
      return Array.from(months).sort();
    },
    async getSyncTabState(sourceTabKey) {
      const res = await pool.query(
        'SELECT source_tab_key, last_synced_row, total_rows, updated_at, tail_hash, last_checked_at FROM sync_tab_state WHERE source_tab_key = $1',
        [sanitizePgText(sourceTabKey)]
      );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        sourceTabKey: String(r.source_tab_key),
        lastSyncedRow: Number(r.last_synced_row) || 1,
        totalRows: Number(r.total_rows) || 0,
        updatedAt: Number(r.updated_at) || 0,
        tailHash: r.tail_hash ? String(r.tail_hash) : '',
        lastCheckedAt: Number(r.last_checked_at) || 0,
      };
    },
    async saveSyncTabState(rec: SyncTabStateRecord) {
      await pool.query(
        `
          INSERT INTO sync_tab_state (source_tab_key, last_synced_row, total_rows, updated_at, tail_hash, last_checked_at)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (source_tab_key) DO UPDATE SET
            last_synced_row = EXCLUDED.last_synced_row,
            total_rows = EXCLUDED.total_rows,
            updated_at = EXCLUDED.updated_at,
            tail_hash = EXCLUDED.tail_hash,
            last_checked_at = EXCLUDED.last_checked_at
        `,
        [
          sanitizePgText(rec.sourceTabKey),
          Math.trunc(rec.lastSyncedRow),
          Math.trunc(rec.totalRows),
          Math.trunc(rec.updatedAt),
          sanitizePgText(rec.tailHash ?? ''),
          Math.trunc(rec.lastCheckedAt ?? rec.updatedAt ?? Date.now()),
        ]
      );
    },
    async deleteSyncTabState(params) {
      if (!params) {
        await pool.query('TRUNCATE TABLE sync_tab_state');
        return;
      }
      if (params.sourceTabKey) {
        await pool.query('DELETE FROM sync_tab_state WHERE source_tab_key = $1', [sanitizePgText(params.sourceTabKey)]);
        return;
      }
      if (params.monthKey) {
        await pool.query('DELETE FROM sync_tab_state WHERE source_tab_key LIKE $1', [`%::${sanitizePgText(params.monthKey)}`]);
      }
    },
    async getByCid(cid, includeAll, includeNfcr) {
      const norm = sanitizePgText(cid.trim().toUpperCase());
      const [allRes, nfcrRes] = await Promise.all([
        includeAll
          ? pool.query('SELECT * FROM all_fcr_logs WHERE UPPER(cid) = $1 ORDER BY ts DESC', [norm])
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
        includeNfcr
          ? pool.query(
              `SELECT n.*,
                      ia.status_override AS _ia_status_override,
                      ia.assigned_ir_override AS _ia_assigned_ir_override,
                      ia.follow_up_at AS _ia_follow_up_at,
                      ia.action_tag AS _ia_action_tag,
                      ia.action_note AS _ia_action_note,
                      ia.updated_by AS _ia_updated_by,
                      ia.updated_at AS _ia_updated_at
               FROM nfcr_logs n
               LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
               WHERE UPPER(n.cid) = $1
               ORDER BY n.ts DESC`,
              [norm]
            )
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
      ]);
      return {
        all: allRes.rows.map(mapPgAllRow),
        nfcr: nfcrRes.rows.map(mapPgNfcrRow),
      };
    },
    async getByCids(cids, includeAll, includeNfcr) {
      const clean = Array.from(
        new Set(cids.map((c) => sanitizePgText(c.trim().toUpperCase())).filter(Boolean))
      ).slice(0, 100);
      if (clean.length === 0) return { all: [], nfcr: [] };
      const [allRes, nfcrRes] = await Promise.all([
        includeAll
          ? pool.query('SELECT * FROM all_fcr_logs WHERE UPPER(cid) = ANY($1::text[]) ORDER BY ts DESC LIMIT 400', [clean])
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
        includeNfcr
          ? pool.query(
              `SELECT n.*,
                      ia.status_override AS _ia_status_override,
                      ia.assigned_ir_override AS _ia_assigned_ir_override,
                      ia.follow_up_at AS _ia_follow_up_at,
                      ia.action_tag AS _ia_action_tag,
                      ia.action_note AS _ia_action_note,
                      ia.updated_by AS _ia_updated_by,
                      ia.updated_at AS _ia_updated_at
               FROM nfcr_logs n
               LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
               WHERE UPPER(n.cid) = ANY($1::text[])
               ORDER BY n.ts DESC LIMIT 400`,
              [clean]
            )
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
      ]);
      return {
        all: allRes.rows.map(mapPgAllRow),
        nfcr: nfcrRes.rows.map(mapPgNfcrRow),
      };
    },
    async searchRecords({ tokens, mode, includeAll, includeNfcr }) {
      const cleanTokens = tokens.map((t) => sanitizePgText(t.trim())).filter(Boolean);
      if (cleanTokens.length === 0) return { all: [], nfcr: [] };

      const enrichNfcrRows = async (rows: Array<Record<string, unknown>>): Promise<NfcrLogRecord[]> => {
        if (rows.length === 0) return [];
        const cids = Array.from(new Set(rows.map((r) => String(r.cid ?? '').trim().toUpperCase()).filter(Boolean)));
        const actMap = new Map<string, IssueActionRecord>();
        if (cids.length > 0) {
          const actRes = await pool.query(
            `SELECT cid, status_override, assigned_ir_override, follow_up_at, action_tag, action_note, updated_by, updated_at
             FROM issue_actions WHERE cid = ANY($1::text[])`,
            [cids]
          );
          for (const ar of actRes.rows) {
            const parsed = mapPgIssueActionFromRow(ar);
            if (parsed) actMap.set(parsed.cid, parsed);
          }
        }
        return rows.map((row) => {
          const mapped = mapPgNfcrRow(row);
          const act = actMap.get(mapped.cid.trim().toUpperCase());
          return act ? applyEffectiveNfcrAction(mapped, act) : mapped;
        });
      };

      // Fast B-Tree exact ID pass when searching full CID(s) or exact ID token
      const upperTokens = cleanTokens.map((t) => t.toUpperCase());
      const allIdShaped = cleanTokens.every((t) => /^[A-Za-z0-9_-]{6,}$/.test(t));
      if ((mode === 'cid' || (mode === 'universal' && allIdShaped)) && cleanTokens.length <= 20) {
        const [exactAll, exactNfcr] = await Promise.all([
          includeAll
            ? pool.query(
                mode === 'cid'
                  ? 'SELECT * FROM all_fcr_logs WHERE UPPER(cid) = ANY($1::text[]) ORDER BY ts DESC LIMIT 50'
                  : 'SELECT * FROM all_fcr_logs WHERE UPPER(cid) = ANY($1::text[]) OR phone = ANY($2::text[]) OR UPPER(merchant_id) = ANY($1::text[]) ORDER BY ts DESC LIMIT 50',
                mode === 'cid' ? [upperTokens] : [upperTokens, cleanTokens]
              )
            : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
          includeNfcr
            ? pool.query(
                mode === 'cid'
                  ? 'SELECT * FROM nfcr_logs WHERE UPPER(cid) = ANY($1::text[]) ORDER BY ts DESC LIMIT 50'
                  : 'SELECT * FROM nfcr_logs WHERE UPPER(cid) = ANY($1::text[]) OR phone = ANY($2::text[]) OR UPPER(merchant_id) = ANY($1::text[]) ORDER BY ts DESC LIMIT 50',
                mode === 'cid' ? [upperTokens] : [upperTokens, cleanTokens]
              )
            : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
        ]);
        if (exactAll.rows.length > 0 || exactNfcr.rows.length > 0) {
          return {
            all: exactAll.rows.map(mapPgAllRow),
            nfcr: await enrichNfcrRows(exactNfcr.rows),
          };
        }
      }

      // Trigram GIN-friendly CTE query (materializes up to 250 hits via GIN index before sorting top 50, avoiding full ts_desc backward scans)
      const buildWhere = (table: 'all_fcr_logs' | 'nfcr_logs'): { sql: string; params: unknown[] } => {
        const orClauses: string[] = [];
        const params: unknown[] = [];
        let pIdx = 1;
        for (const tok of cleanTokens) {
          const like = `%${tok}%`;
          const p = `$${pIdx++}`;
          params.push(like);
          if (mode === 'cid') {
            orClauses.push(`cid ILIKE ${p}`);
          } else if (mode === 'phone') {
            orClauses.push(`phone ILIKE ${p}`);
          } else if (mode === 'merchant') {
            orClauses.push(`merchant_id ILIKE ${p}`);
          } else if (mode === 'hub') {
            orClauses.push(`hub_name ILIKE ${p}`);
          } else if (mode === 'agent') {
            if (table === 'all_fcr_logs') {
              orClauses.push(`agent_name ILIKE ${p}`);
            } else {
              orClauses.push(`(agent_name ILIKE ${p} OR issue_resolver ILIKE ${p} OR UPPER(cid) IN (SELECT cid FROM issue_actions WHERE assigned_ir_override ILIKE ${p}))`);
            }
          } else if (table === 'all_fcr_logs') {
            orClauses.push(`(cid ILIKE ${p} OR phone ILIKE ${p} OR merchant_id ILIKE ${p} OR hub_name ILIKE ${p} OR agent_name ILIKE ${p})`);
          } else {
            orClauses.push(
              `(cid ILIKE ${p} OR phone ILIKE ${p} OR merchant_id ILIKE ${p} OR hub_name ILIKE ${p} OR agent_name ILIKE ${p} OR issue_resolver ILIKE ${p})`
            );
          }
        }
        return { sql: orClauses.join(' OR '), params };
      };

      const [allRes, nfcrRes] = await Promise.all([
        includeAll
          ? (() => {
              const w = buildWhere('all_fcr_logs');
              return pool.query(
                `WITH hits AS (SELECT * FROM all_fcr_logs WHERE ${w.sql} LIMIT 250) SELECT * FROM hits ORDER BY ts DESC LIMIT 50`,
                w.params
              );
            })()
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
        includeNfcr
          ? (() => {
              const w = buildWhere('nfcr_logs');
              return pool.query(
                `WITH hits AS (SELECT * FROM nfcr_logs WHERE ${w.sql} LIMIT 250) SELECT * FROM hits ORDER BY ts DESC LIMIT 50`,
                w.params
              );
            })()
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }),
      ]);

      return {
        all: allRes.rows.map(mapPgAllRow),
        nfcr: await enrichNfcrRows(nfcrRes.rows),
      };
    },
    async getPage({ db: targetDb, page, pageSize, monthKey, dateIso, startDate, endDate, hub, status, agent, resolver, qFilter }) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      const alias = targetDb === 'all' ? 'all_fcr_logs' : 'n';

      if (monthKey) {
        params.push(sanitizePgText(monthKey));
        const mkIdx = params.length;
        clauses.push(`${alias}.month_key = $${mkIdx} AND ${alias}.log_date LIKE ($${mkIdx} || '-%')`);
      }
      if (startDate && endDate) {
        params.push(sanitizePgText(startDate), sanitizePgText(endDate));
        clauses.push(`${alias}.log_date BETWEEN $${params.length - 1} AND $${params.length}`);
      } else if (startDate) {
        params.push(sanitizePgText(startDate));
        clauses.push(`${alias}.log_date >= $${params.length}`);
      } else if (endDate) {
        params.push(sanitizePgText(endDate));
        clauses.push(`${alias}.log_date <= $${params.length}`);
      } else if (dateIso) {
        params.push(sanitizePgText(dateIso));
        clauses.push(`${alias}.log_date = $${params.length}`);
      }
      if (hub) {
        params.push(sanitizePgText(hub));
        clauses.push(`${alias}.hub_name = $${params.length}`);
      }
      if (agent) {
        params.push(sanitizePgText(normalizeServerAgentKey(agent)));
        clauses.push(`LOWER(REGEXP_REPLACE(TRIM(${alias}.agent_name), '\\s+', ' ', 'g')) = $${params.length}`);
      }
      if (resolver && targetDb === 'nfcr') {
        params.push(sanitizePgText(normalizeServerAgentKey(resolver)));
        clauses.push(`LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(ia.assigned_ir_override, ''), n.issue_resolver)), '\\s+', ' ', 'g')) = $${params.length}`);
      }
      if (status) {
        if (targetDb === 'all') {
          params.push(status === 'Escalated');
          clauses.push(`nfcr_escalated = $${params.length}`);
        } else {
          const effSt = `COALESCE(NULLIF(ia.status_override, ''), n.status)`;
          const solvedSql = `(LOWER(${effSt}) LIKE '%solv%' OR LOWER(${effSt}) LIKE '%clos%' OR LOWER(${effSt}) LIKE '%resolv%' OR LOWER(${effSt}) IN ('done', 'completed'))`;
          const holdSql = `(NOT ${solvedSql} AND (LOWER(${effSt}) LIKE '%hold%' OR UPPER(${effSt}) = 'HOLD'))`;
          const followSql = `(NOT ${solvedSql} AND NOT ${holdSql} AND (LOWER(${effSt}) LIKE '%follow%' OR UPPER(${effSt}) = 'FOLLOW_UP'))`;
          const escSql = `(NOT ${solvedSql} AND NOT ${holdSql} AND (LOWER(${effSt}) LIKE '%escal%' OR UPPER(${effSt}) = 'ESCALATED'))`;
          const inProgSql = `(NOT ${solvedSql} AND NOT ${holdSql} AND NOT ${followSql} AND NOT ${escSql} AND (LOWER(${effSt}) LIKE '%progress%' OR LOWER(${effSt}) LIKE '%work%' OR LOWER(${effSt}) LIKE '%process%' OR UPPER(${effSt}) = 'IN_PROGRESS'))`;
          const unassignSql = `(NOT ${solvedSql} AND (LOWER(${effSt}) LIKE '%unassign%' OR UPPER(${effSt}) = 'UNASSIGNED'))`;

          if (status === 'AT_RISK_48_72H' || status === 'At Risk') {
            const nowMs = Date.now();
            const cutoff72 = nowMs - SLA_WINDOW_MS;
            const cutoff48 = nowMs - SLA_AT_RISK_WINDOW_MS;
            params.push(cutoff72, cutoff48);
            const c72 = `$${params.length - 1}::bigint`;
            const c48 = `$${params.length}::bigint`;
            const eventTsExpr = `(CASE WHEN n.ts > 0 THEN n.ts WHEN n.assign_ts IS NOT NULL AND n.assign_ts > 0 THEN n.assign_ts ELSE 0 END)`;
            clauses.push(`(NOT ${solvedSql} AND ${eventTsExpr} > 0 AND ${eventTsExpr} >= ${c72} AND ${eventTsExpr} <= ${c48})`);
          } else {
            const canonical = normalizeCanonicalLifecycleStatus(status);
            if (canonical === 'SOLVED') clauses.push(solvedSql);
            else if (canonical === 'HOLD') clauses.push(holdSql);
            else if (canonical === 'FOLLOW_UP') clauses.push(followSql);
            else if (canonical === 'ESCALATED') clauses.push(escSql);
            else if (canonical === 'IN_PROGRESS') clauses.push(inProgSql);
            else if (canonical === 'UNASSIGNED') clauses.push(unassignSql);
            else clauses.push(`(NOT ${solvedSql} AND NOT ${holdSql} AND NOT ${followSql} AND NOT ${escSql} AND NOT ${inProgSql} AND NOT ${unassignSql})`);
          }
        }
      }
      if (qFilter) {
        params.push(`%${sanitizePgText(qFilter)}%`);
        const p = `$${params.length}`;
        if (targetDb === 'all') {
          clauses.push(`(cid ILIKE ${p} OR merchant_id ILIKE ${p} OR phone ILIKE ${p} OR agent_name ILIKE ${p} OR hub_name ILIKE ${p})`);
        } else {
          clauses.push(`(n.cid ILIKE ${p} OR n.merchant_id ILIKE ${p} OR n.phone ILIKE ${p} OR n.agent_name ILIKE ${p} OR n.issue_resolver ILIKE ${p} OR ia.assigned_ir_override ILIKE ${p} OR n.hub_name ILIKE ${p})`);
        }
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const skip = (page - 1) * pageSize;

      if (targetDb === 'all') {
        const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM all_fcr_logs ${whereSql}`, params);
        const totalFiltered = Number(countRes.rows[0]?.cnt ?? 0);
        const limitIdx = params.length + 1;
        const offsetIdx = params.length + 2;
        const rowsRes = await pool.query(
          `SELECT * FROM all_fcr_logs ${whereSql} ORDER BY ts DESC, row_index DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          [...params, pageSize, skip]
        );
        return { rows: rowsRes.rows.map(mapPgAllRow), totalFiltered };
      }

      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM nfcr_logs n LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid ${whereSql}`,
        params
      );
      const totalFiltered = Number(countRes.rows[0]?.cnt ?? 0);
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const rowsRes = await pool.query(
        `SELECT n.*,
                ia.status_override AS _ia_status_override,
                ia.assigned_ir_override AS _ia_assigned_ir_override,
                ia.follow_up_at AS _ia_follow_up_at,
                ia.action_tag AS _ia_action_tag,
                ia.action_note AS _ia_action_note,
                ia.updated_by AS _ia_updated_by,
                ia.updated_at AS _ia_updated_at
         FROM nfcr_logs n
         LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
         ${whereSql}
         ORDER BY n.ts DESC, n.row_index DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...params, pageSize, skip]
      );
      return {
        rows: rowsRes.rows.map(mapPgNfcrRow),
        totalFiltered,
      };
    },
    async getResolverTickets({ resolver, startDate = '', endDate = '', monthKey = '', statusTab = 'all', q = '', page, pageSize }): Promise<ResolverTicketsResult> {
      const cleanResolver = normalizeServerAgentName(resolver, 'Unassigned');
      const resolverKey = normalizeServerAgentKey(cleanResolver);
      const nowMs = Date.now();
      const slaCutoffMs = nowMs - SLA_WINDOW_MS;
      const atRiskCutoffMs = nowMs - SLA_AT_RISK_WINDOW_MS;

      const effSt = `COALESCE(NULLIF(ia.status_override, ''), n.status)`;
      const solvedExpr = `(LOWER(${effSt}) LIKE '%solv%' OR LOWER(${effSt}) LIKE '%clos%' OR LOWER(${effSt}) LIKE '%resolv%' OR LOWER(${effSt}) IN ('done', 'completed'))`;
      const holdExpr = `(NOT ${solvedExpr} AND (LOWER(${effSt}) LIKE '%hold%' OR UPPER(${effSt}) = 'HOLD'))`;
      const followUpExpr = `(NOT ${solvedExpr} AND NOT ${holdExpr} AND (LOWER(${effSt}) LIKE '%follow%' OR UPPER(${effSt}) = 'FOLLOW_UP'))`;
      const inProgExpr = `(NOT ${solvedExpr} AND NOT ${holdExpr} AND NOT ${followUpExpr} AND (LOWER(${effSt}) LIKE '%progress%' OR LOWER(${effSt}) LIKE '%work%' OR LOWER(${effSt}) LIKE '%process%' OR LOWER(${effSt}) LIKE '%escal%' OR UPPER(${effSt}) IN ('IN_PROGRESS', 'ESCALATED')))`;

      const eventTsExpr = `(CASE WHEN n.ts > 0 THEN n.ts WHEN n.assign_ts IS NOT NULL AND n.assign_ts > 0 THEN n.assign_ts ELSE 0 END)`;
      const atRiskSql = `(NOT ${solvedExpr} AND ${eventTsExpr} > 0 AND ${eventTsExpr} >= $SLA_CUTOFF::bigint AND ${eventTsExpr} <= $AT_RISK_CUTOFF::bigint)`;

      const slaWithin72hSql = `
        CASE
          WHEN ${solvedExpr}
            THEN (CASE WHEN n.ts > 0 AND n.assign_ts IS NOT NULL AND n.assign_ts > n.ts AND (n.assign_ts - n.ts) > ${SLA_WINDOW_MS} THEN 0 ELSE 1 END)
          ELSE (
            CASE
              WHEN ${eventTsExpr} > 0
                THEN (CASE WHEN (CASE WHEN n.ts > 0 THEN n.ts ELSE n.assign_ts END) >= $SLA_CUTOFF::bigint THEN 1 ELSE 0 END)
              ELSE (CASE WHEN TO_DATE(n.log_date, 'YYYY-MM-DD') >= (TO_TIMESTAMP($SLA_CUTOFF::bigint / 1000.0) AT TIME ZONE 'Asia/Dhaka')::date THEN 1 ELSE 0 END)
            END
          )
        END
      `;

      const baseClauses: string[] = [
        `n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
        `LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(ia.assigned_ir_override, ''), n.issue_resolver)), '\\s+', ' ', 'g')) = $1`,
      ];
      const baseParams: unknown[] = [sanitizePgText(resolverKey)];
      if (monthKey) {
        baseParams.push(sanitizePgText(monthKey));
        const mkIdx = baseParams.length;
        baseClauses.push(`n.month_key = $${mkIdx} AND n.log_date LIKE ($${mkIdx} || '-%')`);
      }
      if (startDate && endDate) {
        baseParams.push(sanitizePgText(startDate), sanitizePgText(endDate));
        baseClauses.push(`n.log_date BETWEEN $${baseParams.length - 1} AND $${baseParams.length}`);
      } else if (startDate) {
        baseParams.push(sanitizePgText(startDate));
        baseClauses.push(`n.log_date >= $${baseParams.length}`);
      } else if (endDate) {
        baseParams.push(sanitizePgText(endDate));
        baseClauses.push(`n.log_date <= $${baseParams.length}`);
      }

      const slaParamIdx = baseParams.length + 1;
      const atRiskParamIdx = baseParams.length + 2;
      const slaExpr = slaWithin72hSql.replaceAll('$SLA_CUTOFF', `$${slaParamIdx}`);
      const atRiskExpr = atRiskSql
        .replaceAll('$SLA_CUTOFF', `$${slaParamIdx}`)
        .replaceAll('$AT_RISK_CUTOFF', `$${atRiskParamIdx}`);
      const baseWhereSql = `WHERE ${baseClauses.join(' AND ')}`;

      const statsRes = await pool.query(
        `SELECT COUNT(*)::int AS assigned_cnt,
                SUM(CASE WHEN ${solvedExpr} THEN 1 ELSE 0 END)::int AS solved_cnt,
                SUM(CASE WHEN ${holdExpr} THEN 1 ELSE 0 END)::int AS hold_cnt,
                SUM(CASE WHEN ${followUpExpr} THEN 1 ELSE 0 END)::int AS follow_up_cnt,
                SUM(CASE WHEN ${inProgExpr} THEN 1 ELSE 0 END)::int AS in_prog_cnt,
                SUM(CASE WHEN ${atRiskExpr} THEN 1 ELSE 0 END)::int AS at_risk_cnt,
                SUM(${slaExpr})::int AS sla_met_cnt,
                COALESCE(SUM(n.handoff_lag_minutes), 0)::bigint AS lag_sum,
                COUNT(n.handoff_lag_minutes)::int AS lag_cnt,
                COALESCE(SUM(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN ROUND((n.first_action_at - n.assign_ts) / 60000.0) ELSE 0 END), 0)::bigint AS act_lag_sum,
                COUNT(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN 1 END)::int AS act_lag_cnt
         FROM nfcr_logs n
         LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
         ${baseWhereSql}`,
        [...baseParams, slaCutoffMs, atRiskCutoffMs]
      );

      const st = statsRes.rows[0] ?? {};
      const assigned = Number(st.assigned_cnt ?? 0);
      const solved = Number(st.solved_cnt ?? 0);
      const hold = Number(st.hold_cnt ?? 0);
      const followUp = Number(st.follow_up_cnt ?? 0);
      const inProgress = Number(st.in_prog_cnt ?? 0);
      const atRisk = Number(st.at_risk_cnt ?? 0);
      const pending = Math.max(0, assigned - solved - inProgress - hold - followUp);
      const slaMet = Number(st.sla_met_cnt ?? 0);
      const slaBreached = Math.max(0, assigned - slaMet);
      const lagSum = Number(st.lag_sum ?? 0);
      const lagCnt = Number(st.lag_cnt ?? 0);
      const actLagSum = Number(st.act_lag_sum ?? 0);
      const actLagCnt = Number(st.act_lag_cnt ?? 0);

      const tabClauses = [...baseClauses];
      const tabParams: unknown[] = [...baseParams];
      tabParams.push(slaCutoffMs, atRiskCutoffMs);
      const tSlaIdx = tabParams.length - 1;
      const tRiskIdx = tabParams.length;

      if (statusTab === 'solved') {
        tabClauses.push(solvedExpr);
      } else if (statusTab === 'hold') {
        tabClauses.push(holdExpr);
      } else if (statusTab === 'followUp') {
        tabClauses.push(followUpExpr);
      } else if (statusTab === 'inProgress') {
        tabClauses.push(inProgExpr);
      } else if (statusTab === 'pending') {
        tabClauses.push(`(NOT ${solvedExpr} AND NOT ${holdExpr} AND NOT ${inProgExpr} AND NOT ${followUpExpr})`);
      } else if (statusTab === 'atRisk') {
        tabClauses.push(
          atRiskSql.replaceAll('$SLA_CUTOFF', `$${tSlaIdx}`).replaceAll('$AT_RISK_CUTOFF', `$${tRiskIdx}`)
        );
      } else if (statusTab === 'slaBreached') {
        tabClauses.push(`(${slaWithin72hSql.replaceAll('$SLA_CUTOFF', `$${tSlaIdx}`)}) = 0`);
      }

      if (q.trim()) {
        tabParams.push(`%${sanitizePgText(q.trim())}%`);
        const p = `$${tabParams.length}`;
        tabClauses.push(`(n.cid ILIKE ${p} OR n.phone ILIKE ${p} OR n.merchant_id ILIKE ${p} OR n.complain_type ILIKE ${p} OR n.hub_name ILIKE ${p} OR n.agent_name ILIKE ${p})`);
      }

      const filterWhereSql = `WHERE ${tabClauses.join(' AND ')}`;
      const countFilteredRes = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM nfcr_logs n LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid ${filterWhereSql}`,
        tabParams
      );
      const totalFiltered = Number(countFilteredRes.rows[0]?.cnt ?? 0);
      const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
      const safePage = Math.min(Math.max(1, page), totalPages);
      const skip = (safePage - 1) * pageSize;

      const limitIdx = tabParams.length + 1;
      const offsetIdx = tabParams.length + 2;
      const rowsRes = await pool.query(
        `SELECT n.*,
                ia.status_override AS _ia_status_override,
                ia.assigned_ir_override AS _ia_assigned_ir_override,
                ia.follow_up_at AS _ia_follow_up_at,
                ia.action_tag AS _ia_action_tag,
                ia.action_note AS _ia_action_note,
                ia.updated_by AS _ia_updated_by,
                ia.updated_at AS _ia_updated_at
         FROM nfcr_logs n
         LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
         ${filterWhereSql}
         ORDER BY n.ts DESC, n.row_index DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...tabParams, pageSize, skip]
      );

      const rows = rowsRes.rows.map((row) => {
        const n = mapPgNfcrRow(row);
        return {
          ...n,
          slaBreached: n.slaBucket === 'BREACHED_72H' || !n.slaCompliant,
        };
      });

      return {
        resolver: cleanResolver,
        startDate,
        endDate,
        monthKey,
        statusTab: statusTab as ResolverTicketStatusTab,
        summary: {
          assigned,
          solved,
          pending,
          inProgress,
          hold,
          followUp,
          atRisk,
          slaMet,
          slaBreached,
          solvedRate: assigned > 0 ? Number(((solved / assigned) * 100).toFixed(1)) : 0,
          slaRate: assigned > 0 ? Number(((slaMet / assigned) * 100).toFixed(1)) : 100,
          avgHandoffLagMinutes: lagCnt > 0 ? Math.round(lagSum / lagCnt) : 0,
          avgFirstActionLagMinutes: actLagCnt > 0 ? Math.round(actLagSum / actLagCnt) : 0,
        },
        tabCounts: {
          all: assigned,
          solved,
          pending,
          inProgress,
          hold,
          followUp,
          atRisk,
          slaBreached,
        },
        rows,
        totalFiltered,
        page: safePage,
        pageSize,
        totalPages,
      };
    },
    async exportRecordsSlice(targetDb, offset, limit) {
      if (targetDb === 'all') {
        const res = await pool.query('SELECT * FROM all_fcr_logs ORDER BY month_key DESC, ts DESC, id ASC LIMIT $1 OFFSET $2', [limit, offset]);
        return res.rows.map(mapPgAllRow);
      }
      const res = await pool.query('SELECT * FROM nfcr_logs ORDER BY month_key DESC, ts DESC, id ASC LIMIT $1 OFFSET $2', [limit, offset]);
      return res.rows.map(mapPgNfcrRow);
    },
    async getIssueAction(cid) {
      const norm = sanitizePgText(cid.trim().toUpperCase());
      if (!norm) return null;
      const res = await pool.query(
        'SELECT cid, status_override, assigned_ir_override, follow_up_at, action_tag, action_note, updated_by, updated_at FROM issue_actions WHERE cid = $1',
        [norm]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        cid: String(row.cid),
        statusOverride: String(row.status_override ?? '') as CanonicalLifecycleStatus | '',
        assignedIrOverride: String(row.assigned_ir_override ?? ''),
        followUpAt: row.follow_up_at !== null && row.follow_up_at !== undefined && Number(row.follow_up_at) > 0 ? Number(row.follow_up_at) : null,
        actionTag: String(row.action_tag ?? ''),
        actionNote: String(row.action_note ?? ''),
        updatedBy: String(row.updated_by ?? ''),
        updatedAt: Number(row.updated_at) || 0,
      };
    },
    async saveIssueAction(rec) {
      const norm = sanitizePgText(rec.cid.trim().toUpperCase());
      const saved: IssueActionRecord = {
        cid: norm,
        statusOverride: sanitizePgText(rec.statusOverride ?? '') as CanonicalLifecycleStatus | '',
        assignedIrOverride: sanitizePgText(rec.assignedIrOverride ?? ''),
        followUpAt: rec.followUpAt !== null && rec.followUpAt !== undefined && Number(rec.followUpAt) > 0 ? Math.trunc(Number(rec.followUpAt)) : null,
        actionTag: sanitizePgText(rec.actionTag),
        actionNote: sanitizePgText(rec.actionNote),
        updatedBy: sanitizePgText(rec.updatedBy),
        updatedAt: Math.trunc(Number(rec.updatedAt) || Date.now()),
      };
      await pool.query(
        `
          INSERT INTO issue_actions (cid, status_override, assigned_ir_override, follow_up_at, action_tag, action_note, updated_by, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (cid) DO UPDATE SET
            status_override = EXCLUDED.status_override,
            assigned_ir_override = EXCLUDED.assigned_ir_override,
            follow_up_at = EXCLUDED.follow_up_at,
            action_tag = EXCLUDED.action_tag,
            action_note = EXCLUDED.action_note,
            updated_by = EXCLUDED.updated_by,
            updated_at = EXCLUDED.updated_at
        `,
        [
          saved.cid,
          saved.statusOverride ?? '',
          saved.assignedIrOverride ?? '',
          saved.followUpAt ?? null,
          saved.actionTag,
          saved.actionNote,
          saved.updatedBy,
          saved.updatedAt,
        ]
      );
      return saved;
    },
    async markNfcrFirstAction(cid, actionTs) {
      const norm = sanitizePgText(cid.trim().toUpperCase());
      if (!norm) return;
      await pool.query(
        `UPDATE nfcr_logs SET first_action_at = COALESCE(NULLIF(first_action_at, 0), $2) WHERE UPPER(cid) = $1`,
        [norm, Math.trunc(Number(actionTs) || Date.now())]
      );
    },
    async getIssueHistory(cid) {
      const norm = sanitizePgText(cid.trim().toUpperCase());
      if (!norm) return [];
      const res = await pool.query(
        `SELECT id, cid, previous_status, new_status, assigned_ir, changed_by, note, follow_up_at, created_at
         FROM issue_status_history WHERE UPPER(cid) = $1 ORDER BY created_at DESC LIMIT 100`,
        [norm]
      );
      return res.rows.map((row) => ({
        id: String(row.id),
        cid: String(row.cid),
        previousStatus: String(row.previous_status ?? ''),
        newStatus: String(row.new_status ?? ''),
        assignedIr: String(row.assigned_ir ?? ''),
        changedBy: String(row.changed_by ?? ''),
        note: String(row.note ?? ''),
        followUpAt: row.follow_up_at !== null && row.follow_up_at !== undefined && Number(row.follow_up_at) > 0 ? Number(row.follow_up_at) : null,
        createdAt: Number(row.created_at) || 0,
      }));
    },
    async addIssueHistory(rec) {
      const norm = sanitizePgText(rec.cid.trim().toUpperCase());
      const saved: IssueStatusHistoryRecord = { ...rec, cid: norm };
      await pool.query(
        `INSERT INTO issue_status_history (id, cid, previous_status, new_status, assigned_ir, changed_by, note, follow_up_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          sanitizePgText(saved.id),
          saved.cid,
          sanitizePgText(saved.previousStatus),
          sanitizePgText(saved.newStatus),
          sanitizePgText(saved.assignedIr),
          sanitizePgText(saved.changedBy),
          sanitizePgText(saved.note),
          saved.followUpAt !== null && saved.followUpAt !== undefined ? Math.trunc(Number(saved.followUpAt)) : null,
          Math.trunc(Number(saved.createdAt) || Date.now()),
        ]
      );
      return saved;
    },
    async getDistinctResolvers() {
      const res = await pool.query(`
        SELECT DISTINCT TRIM(REGEXP_REPLACE(name, '\\s+', ' ', 'g')) AS r
        FROM (
          SELECT issue_resolver AS name FROM nfcr_logs WHERE issue_resolver <> '' AND issue_resolver <> 'Unassigned'
          UNION
          SELECT assigned_ir_override AS name FROM issue_actions WHERE assigned_ir_override <> '' AND assigned_ir_override <> 'Unassigned'
        ) u
        WHERE TRIM(name) <> ''
      `);
      const map = new Map<string, string>();
      for (const row of res.rows) {
        const clean = normalizeServerDisplayName(String(row.r ?? ''));
        if (clean && clean !== 'Unassigned') {
          const k = normalizeServerAgentKey(clean);
          if (k && !map.has(k)) map.set(k, clean);
        }
      }
      return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    },
    async getParcelRepeatStats(cid, callerPhone): Promise<ParcelRepeatStats> {
      const normCid = sanitizePgText(cid.trim().toUpperCase());
      const digits = (callerPhone ?? '').replace(/\D/g, '');
      const cleanPhone = digits.length >= 10 ? digits.slice(-10) : digits;
      const conds: string[] = [];
      const params: unknown[] = [];
      if (normCid) {
        params.push(normCid);
        conds.push(`UPPER(cid) = $${params.length}`);
      }
      if (cleanPhone) {
        params.push(`%${cleanPhone}%`);
        conds.push(`phone ILIKE $${params.length}`);
      }
      if (conds.length === 0) {
        return { repeatCidCount: 0, repeatPhoneCount: 0, repeatCalls: [] };
      }
      const whereSql = conds.join(' OR ');
      const nfcrWhereSql = conds
        .map((c) => c.replace('UPPER(cid)', 'UPPER(n.cid)').replace('phone ILIKE', 'n.phone ILIKE'))
        .join(' OR ');

      const [allRes, nfcrRes] = await Promise.all([
        pool.query(`SELECT * FROM all_fcr_logs WHERE ${whereSql} ORDER BY ts DESC LIMIT 50`, params),
        pool.query(
          `SELECT n.*,
                  ia.status_override AS _ia_status_override,
                  ia.assigned_ir_override AS _ia_assigned_ir_override,
                  ia.follow_up_at AS _ia_follow_up_at,
                  ia.action_tag AS _ia_action_tag,
                  ia.action_note AS _ia_action_note,
                  ia.updated_by AS _ia_updated_by,
                  ia.updated_at AS _ia_updated_at
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE ${nfcrWhereSql}
           ORDER BY n.ts DESC LIMIT 50`,
          params
        ),
      ]);

      const allHits = allRes.rows.map(mapPgAllRow);
      const nfcrHits = nfcrRes.rows.map(mapPgNfcrRow);

      const seenKeys = new Set<string>();
      const merged: ParcelRepeatCall[] = [];

      for (const n of nfcrHits) {
        const dedupKey = `nfcr::${n.rowHash || n.id}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        merged.push({
          id: n.id,
          source: 'NFCR',
          cid: n.cid,
          callerNumber: n.phone || '—',
          dateTime: n.callDateTime || n.logDate || '—',
          timestamp: n.timestamp,
          status: n.effectiveStatus ?? n.status,
          agent: n.agentName,
          resolver: n.issueResolver,
          hub: n.hubName,
          complainOrCallType: n.complainType || n.queryType || 'Complaint',
        });
      }

      for (const a of allHits) {
        const dedupKey = `all::${a.rowHash || a.id}`;
        if (seenKeys.has(dedupKey)) continue;
        const sameNfcrCall = merged.some(
          (m) =>
            m.source === 'NFCR' &&
            m.cid &&
            a.cid &&
            m.cid.toUpperCase() === a.cid.toUpperCase() &&
            Math.abs((m.timestamp || 0) - (a.timestamp || 0)) <= 2 * 3600 * 1000
        );
        if (sameNfcrCall) continue;
        seenKeys.add(dedupKey);
        merged.push({
          id: a.id,
          source: 'All DB',
          cid: a.cid,
          callerNumber: a.phone || '—',
          dateTime: a.dateTime || a.logDate || '—',
          timestamp: a.timestamp,
          status: a.nfcrEscalated ? 'Escalated' : 'FCR',
          agent: a.agentName,
          resolver: '—',
          hub: a.hubName,
          complainOrCallType: a.complainType || a.callType || 'Inbound Call',
        });
      }

      merged.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      const repeatCidCount = normCid ? merged.filter((m) => m.cid.trim().toUpperCase() === normCid).length : 0;
      const repeatPhoneCount = cleanPhone
        ? merged.filter((m) => m.callerNumber.replace(/\D/g, '').includes(cleanPhone)).length
        : 0;

      return {
        repeatCidCount,
        repeatPhoneCount,
        repeatCalls: merged.slice(0, 25),
      };
    },
    async buildRunningMonthSummary(lastSyncDurationMs = 0) {
      const [counts, distinctMonthsRaw] = await Promise.all([
        storage.getCounts(),
        storage.getDistinctMonths(),
      ]);
      const sortedDistinct = [...distinctMonthsRaw].sort();
      const calCurrentMonth = getDhakaCurrentMonthKey();
      const primaryMonthKey = sortedDistinct.includes(calCurrentMonth)
        ? calCurrentMonth
        : sortedDistinct[sortedDistinct.length - 1] ?? calCurrentMonth;
      const prevMonthKey = sortedDistinct.filter((m) => m < primaryMonthKey).slice(-1)[0];
      const topTwoMonths = prevMonthKey ? [primaryMonthKey, prevMonthKey] : [primaryMonthKey];

      const nowMs = Date.now();
      const slaCutoffMs = nowMs - SLA_WINDOW_MS;
      const atRiskCutoffMs = nowMs - SLA_AT_RISK_WINDOW_MS;
      const effStatusSql = `COALESCE(NULLIF(ia.status_override, ''), n.status)`;
      const effResolverSql = `COALESCE(NULLIF(ia.assigned_ir_override, ''), n.issue_resolver)`;
      const solvedExprSql = `(LOWER(${effStatusSql}) LIKE '%solv%' OR LOWER(${effStatusSql}) LIKE '%clos%' OR LOWER(${effStatusSql}) LIKE '%resolv%' OR LOWER(${effStatusSql}) IN ('done', 'completed'))`;
      const holdExprSql = `(NOT ${solvedExprSql} AND (LOWER(${effStatusSql}) LIKE '%hold%' OR UPPER(${effStatusSql}) = 'HOLD'))`;
      const followUpExprSql = `(NOT ${solvedExprSql} AND NOT ${holdExprSql} AND (LOWER(${effStatusSql}) LIKE '%follow%' OR UPPER(${effStatusSql}) = 'FOLLOW_UP'))`;
      const inProgExprSql = `(NOT ${solvedExprSql} AND NOT ${holdExprSql} AND NOT ${followUpExprSql} AND (LOWER(${effStatusSql}) LIKE '%progress%' OR LOWER(${effStatusSql}) LIKE '%work%' OR LOWER(${effStatusSql}) LIKE '%process%' OR LOWER(${effStatusSql}) LIKE '%escal%' OR UPPER(${effStatusSql}) IN ('IN_PROGRESS', 'ESCALATED')))`;
      const eventTsSql = `(CASE WHEN n.ts > 0 THEN n.ts WHEN n.assign_ts IS NOT NULL AND n.assign_ts > 0 THEN n.assign_ts ELSE 0 END)`;
      const atRiskExprSql = `(NOT ${solvedExprSql} AND ${eventTsSql} > 0 AND ${eventTsSql} >= $2::bigint AND ${eventTsSql} <= $3::bigint)`;

      const slaWithin72hSql = `
        CASE
          WHEN ${solvedExprSql}
            THEN (CASE WHEN n.ts > 0 AND n.assign_ts IS NOT NULL AND n.assign_ts > n.ts AND (n.assign_ts - n.ts) > ${SLA_WINDOW_MS} THEN 0 ELSE 1 END)
          ELSE (
            CASE
              WHEN ${eventTsSql} > 0
                THEN (CASE WHEN (CASE WHEN n.ts > 0 THEN n.ts ELSE n.assign_ts END) >= $2::bigint THEN 1 ELSE 0 END)
              ELSE (CASE WHEN TO_DATE(n.log_date, 'YYYY-MM-DD') >= (TO_TIMESTAMP($2::bigint / 1000.0) AT TIME ZONE 'Asia/Dhaka')::date THEN 1 ELSE 0 END)
            END
          )
        END
      `;

      const makeEmptyShiftBucket = () => ({
        fcr: 0,
        nfcr: 0,
        nfcrSolved: 0,
        nfcrPending: 0,
        nfcrInProgress: 0,
        nfcrFollowUp: 0,
        nfcrHold: 0,
        slaMet: 0,
        lagSum: 0,
        lagCnt: 0,
        agents: {} as Record<string, { fcr: number; nfcr: number; solved: number; pending: number; topCt: Record<string, number> }>,
        resolvers: {} as Record<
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
        >,
      });

      const buildSingleMonthAggregates = async (runningMonthKey: string) => {
        const cubeMap = new Map<string, ServerCube>();
        const getCube = (dateIsoRaw: string): ServerCube => {
          const d = dateIsoRaw || `${runningMonthKey}-01`;
          let c = cubeMap.get(d);
          if (!c) {
            c = {
              dateIso: d,
              monthKey: runningMonthKey,
              totalInboundCalls: 0,
              fcrCount: 0,
              nfcrAllDbFlagged: 0,
              nfcrCount: 0,
              nfcrSolved: 0,
              nfcrPending: 0,
              nfcrInProgress: 0,
              nfcrFollowUp: 0,
              nfcrHold: 0,
              nfcrAtRisk: 0,
              nfcrBreached: 0,
              slaMetCount: 0,
              lagSum: 0,
              lagCount: 0,
              uniqueMerchants: 0,
              merchantHashes: [],
              agents: {},
              resolvers: {},
              hubs: {},
              shifts: {
                Morning: { total: 0, general: 0, complains: 0, nfcr: 0 },
                Evening: { total: 0, general: 0, complains: 0, nfcr: 0 },
                Night: { total: 0, general: 0, complains: 0, nfcr: 0 },
                Other: { total: 0, general: 0, complains: 0, nfcr: 0 },
              },
              byShift: {
                Morning: makeEmptyShiftBucket(),
                Evening: makeEmptyShiftBucket(),
                Night: makeEmptyShiftBucket(),
              },
              callTypes: {},
              complainTypes: {},
            };
            cubeMap.set(d, c);
          }
          return c;
        };

        const [
          fcrDateRes,
          fcrAgentRes,
          fcrHubRes,
          fcrHealthRes,
          nfcrDateRes,
          nfcrAgentRes,
          nfcrShiftRes,
          nfcrResolverRes,
          nfcrHubRes,
          nfcrHealthRes,
          hubListRes,
          fcrCidShiftRes,
          latestDateRes,
        ] = await Promise.all([
        pool.query(
          `SELECT log_date, shift, call_type, query_type, general_query, complain_type,
                  CASE WHEN ts > 0 THEN EXTRACT(HOUR FROM TO_TIMESTAMP(ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int ELSE -1 END AS dhaka_hr,
                  (date_time ~ '[0-9]{1,2}:[0-9]{2}') AS has_time,
                  COUNT(*)::int AS cnt, SUM(CASE WHEN nfcr_escalated THEN 1 ELSE 0 END)::int AS esc_cnt
           FROM all_fcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')
           GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT log_date, LOWER(REGEXP_REPLACE(TRIM(agent_name), '\\s+', ' ', 'g')) AS norm_agent,
                  MIN(TRIM(REGEXP_REPLACE(agent_name, '\\s+', ' ', 'g'))) AS display_agent,
                  shift, call_type, query_type, general_query, complain_type,
                  CASE WHEN ts > 0 THEN EXTRACT(HOUR FROM TO_TIMESTAMP(ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int ELSE -1 END AS dhaka_hr,
                  (date_time ~ '[0-9]{1,2}:[0-9]{2}') AS has_time,
                  COUNT(*)::int AS fcr_cnt
           FROM all_fcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')
             AND NOT nfcr_escalated
           GROUP BY 1, 2, 4, 5, 6, 7, 8, 9, 10`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT log_date, hub_name,
                  COUNT(*) FILTER (WHERE NOT nfcr_escalated)::int AS cnt,
                  COUNT(*) FILTER (WHERE nfcr_escalated)::int AS nfcr_flagged
           FROM all_fcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')
           GROUP BY log_date, hub_name`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS total_cnt,
                  SUM(CASE WHEN cid = '' THEN 1 ELSE 0 END)::int AS missing_cid,
                  SUM(CASE WHEN hub_name = '' OR hub_name = 'Unassigned' THEN 1 ELSE 0 END)::int AS missing_hub,
                  GREATEST(0, COUNT(NULLIF(cid, '')) - COUNT(DISTINCT NULLIF(cid, '')))::int AS dup_cids
           FROM all_fcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT n.log_date, COUNT(*)::int AS cnt,
                  SUM(CASE WHEN ${solvedExprSql} THEN 1 ELSE 0 END)::int AS solved_cnt,
                  SUM(CASE WHEN ${holdExprSql} THEN 1 ELSE 0 END)::int AS hold_cnt,
                  SUM(CASE WHEN ${followUpExprSql} THEN 1 ELSE 0 END)::int AS follow_up_cnt,
                  SUM(CASE WHEN ${inProgExprSql} THEN 1 ELSE 0 END)::int AS in_prog_cnt,
                  SUM(CASE WHEN ${atRiskExprSql} THEN 1 ELSE 0 END)::int AS at_risk_cnt,
                  SUM(${slaWithin72hSql})::int AS sla_met_cnt,
                  COALESCE(SUM(n.handoff_lag_minutes), 0)::bigint AS lag_sum,
                  COUNT(n.handoff_lag_minutes)::int AS lag_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')
           GROUP BY n.log_date`,
          [runningMonthKey, slaCutoffMs, atRiskCutoffMs]
        ),
        pool.query(
          `SELECT n.log_date, LOWER(REGEXP_REPLACE(TRIM(n.agent_name), '\\s+', ' ', 'g')) AS norm_agent,
                  MIN(TRIM(REGEXP_REPLACE(n.agent_name, '\\s+', ' ', 'g'))) AS display_agent,
                  COUNT(*)::int AS nfcr_cnt,
                  SUM(CASE WHEN ${solvedExprSql} THEN 1 ELSE 0 END)::int AS solved_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')
           GROUP BY n.log_date, LOWER(REGEXP_REPLACE(TRIM(n.agent_name), '\\s+', ' ', 'g'))`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT n.log_date,
                  LOWER(REGEXP_REPLACE(TRIM(n.agent_name), '\\s+', ' ', 'g')) AS norm_agent,
                  MIN(TRIM(REGEXP_REPLACE(n.agent_name, '\\s+', ' ', 'g'))) AS display_agent,
                  LOWER(REGEXP_REPLACE(TRIM(${effResolverSql}), '\\s+', ' ', 'g')) AS norm_resolver,
                  MIN(TRIM(REGEXP_REPLACE(${effResolverSql}, '\\s+', ' ', 'g'))) AS display_resolver,
                  n.shift,
                  n.hour,
                  CASE
                    WHEN n.ts > 0 THEN EXTRACT(HOUR FROM TO_TIMESTAMP(n.ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int
                    ELSE -1
                  END AS dhaka_hr,
                  (n.call_date_time ~ '[0-9]{1,2}:[0-9]{2}') AS has_time,
                  CASE
                    WHEN n.assign_ts IS NOT NULL AND n.assign_ts > 0 THEN EXTRACT(HOUR FROM TO_TIMESTAMP(n.assign_ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int
                    ELSE -1
                  END AS dhaka_assign_hr,
                  (n.live_assign_time ~ '[0-9]{1,2}:[0-9]{2}') AS assign_has_time,
                  CASE
                    WHEN COALESCE(NULLIF(LOWER(TRIM(n.shift)), 'other'), '') = ''
                         AND (n.ts <= 0 OR (EXTRACT(HOUR FROM TO_TIMESTAMP(n.ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int = 0 AND NOT (n.call_date_time ~ '[0-9]{1,2}:[0-9]{2}')))
                         AND TRIM(n.hour) = ''
                    THEN n.cid
                    ELSE ''
                  END AS cid_lookup,
                  COUNT(*)::int AS cnt,
                  SUM(CASE WHEN ${solvedExprSql} THEN 1 ELSE 0 END)::int AS solved_cnt,
                  SUM(CASE WHEN ${holdExprSql} THEN 1 ELSE 0 END)::int AS hold_cnt,
                  SUM(CASE WHEN ${followUpExprSql} THEN 1 ELSE 0 END)::int AS follow_up_cnt,
                  SUM(CASE WHEN ${inProgExprSql} THEN 1 ELSE 0 END)::int AS in_prog_cnt,
                  SUM(CASE WHEN ${atRiskExprSql} THEN 1 ELSE 0 END)::int AS at_risk_cnt,
                  SUM(${slaWithin72hSql})::int AS sla_met_cnt,
                  COALESCE(SUM(n.handoff_lag_minutes), 0)::bigint AS lag_sum,
                  COUNT(n.handoff_lag_minutes)::int AS lag_cnt,
                  COALESCE(SUM(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN ROUND((n.first_action_at - n.assign_ts) / 60000.0) ELSE 0 END), 0)::bigint AS act_lag_sum,
                  COUNT(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN 1 END)::int AS act_lag_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')
           GROUP BY 1, 2, 4, 6, 7, 8, 9, 10, 11, 12`,
          [runningMonthKey, slaCutoffMs, atRiskCutoffMs]
        ),
        pool.query(
          `SELECT n.log_date,
                  LOWER(REGEXP_REPLACE(TRIM(${effResolverSql}), '\\s+', ' ', 'g')) AS norm_resolver,
                  MIN(TRIM(REGEXP_REPLACE(${effResolverSql}, '\\s+', ' ', 'g'))) AS display_resolver,
                  COUNT(*)::int AS assigned_cnt,
                  SUM(CASE WHEN ${solvedExprSql} THEN 1 ELSE 0 END)::int AS solved_cnt,
                  SUM(CASE WHEN ${holdExprSql} THEN 1 ELSE 0 END)::int AS hold_cnt,
                  SUM(CASE WHEN ${followUpExprSql} THEN 1 ELSE 0 END)::int AS follow_up_cnt,
                  SUM(CASE WHEN ${inProgExprSql} THEN 1 ELSE 0 END)::int AS in_prog_cnt,
                  SUM(CASE WHEN ${atRiskExprSql} THEN 1 ELSE 0 END)::int AS at_risk_cnt,
                  SUM(${slaWithin72hSql})::int AS sla_met_cnt,
                  COALESCE(SUM(n.handoff_lag_minutes), 0)::bigint AS lag_sum,
                  COUNT(n.handoff_lag_minutes)::int AS lag_cnt,
                  COALESCE(SUM(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN ROUND((n.first_action_at - n.assign_ts) / 60000.0) ELSE 0 END), 0)::bigint AS act_lag_sum,
                  COUNT(CASE WHEN n.first_action_at IS NOT NULL AND n.assign_ts IS NOT NULL AND n.first_action_at >= n.assign_ts THEN 1 END)::int AS act_lag_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')
           GROUP BY n.log_date, LOWER(REGEXP_REPLACE(TRIM(${effResolverSql}), '\\s+', ' ', 'g'))`,
          [runningMonthKey, slaCutoffMs, atRiskCutoffMs]
        ),
        pool.query(
          `SELECT n.log_date, n.hub_name, MAX(NULLIF(n.division, '—')) AS division,
                  COALESCE(STRING_AGG(DISTINCT NULLIF(TRIM(n.zone), ''), ', ' ORDER BY NULLIF(TRIM(n.zone), '')), '') AS zones,
                  n.complain_type,
                  COUNT(*)::int AS cnt,
                  SUM(CASE WHEN ${solvedExprSql} THEN 1 ELSE 0 END)::int AS solved_cnt,
                  SUM(${slaWithin72hSql})::int AS sla_met_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')
           GROUP BY n.log_date, n.hub_name, n.complain_type`,
          [runningMonthKey, slaCutoffMs]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS total_cnt,
                  SUM(CASE WHEN n.cid = '' THEN 1 ELSE 0 END)::int AS missing_cid,
                  SUM(CASE WHEN n.hub_name = '' OR n.hub_name = 'Unassigned' THEN 1 ELSE 0 END)::int AS missing_hub,
                  SUM(CASE WHEN COALESCE(NULLIF(ia.assigned_ir_override, ''), n.issue_resolver) IN ('', 'Unassigned') THEN 1 ELSE 0 END)::int AS unassigned_cnt
           FROM nfcr_logs n
           LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid
           WHERE n.month_key = $1 AND n.log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND n.log_date LIKE ($1 || '-%')`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT DISTINCT hub_name FROM all_fcr_logs WHERE month_key = $1 AND log_date LIKE ($1 || '-%') AND hub_name <> '' AND hub_name <> 'Unassigned'
           UNION
           SELECT DISTINCT hub_name FROM nfcr_logs WHERE month_key = $1 AND log_date LIKE ($1 || '-%') AND hub_name <> '' AND hub_name <> 'Unassigned'`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT f.log_date, f.cid, f.shift,
                  CASE WHEN f.ts > 0 THEN EXTRACT(HOUR FROM TO_TIMESTAMP(f.ts / 1000.0) AT TIME ZONE 'Asia/Dhaka')::int ELSE -1 END AS dhaka_hr,
                  (f.date_time ~ '[0-9]{1,2}:[0-9]{2}') AS has_time,
                  f.agent_name
           FROM all_fcr_logs f
           WHERE f.month_key = $1 AND f.log_date LIKE ($1 || '-%') AND f.cid <> ''
             AND EXISTS (SELECT 1 FROM nfcr_logs n WHERE n.month_key = $1 AND n.log_date LIKE ($1 || '-%') AND n.cid = f.cid)`,
          [runningMonthKey]
        ),
        pool.query(
          `SELECT GREATEST(
             COALESCE((SELECT MAX(log_date) FROM all_fcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')), ''),
             COALESCE((SELECT MAX(log_date) FROM nfcr_logs WHERE month_key = $1 AND log_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND log_date LIKE ($1 || '-%')), '')
           ) AS latest_date`,
          [runningMonthKey]
        ),
      ]);

      const agentDisplayByNorm = new Map<string, string>();
      const registerAgent = (cube: ServerCube, normRaw: unknown, displayRaw: unknown) => {
        const norm = String(normRaw ?? '').trim() || 'unassigned';
        let display = agentDisplayByNorm.get(norm);
        if (!display) {
          display = normalizeServerAgentName(String(displayRaw ?? ''), 'Unassigned');
          agentDisplayByNorm.set(norm, display);
        }
        let ag = cube.agents[display];
        if (!ag) {
          ag = {
            total: 0,
            general: 0,
            complains: 0,
            nfcr: 0,
            nfcrSolved: 0,
            nfcrPending: 0,
            callTypes: {},
            shifts: { Morning: 0, Evening: 0, Night: 0 },
          };
          cube.agents[display] = ag;
        }
        return ag;
      };

      const agentDateShiftCounts = new Map<string, { Morning: number; Evening: number; Night: number }>();
      const agentMonthShiftCounts = new Map<string, { Morning: number; Evening: number; Night: number }>();
      const dateDominantShiftCounts = new Map<string, { Morning: number; Evening: number; Night: number }>();

      const bumpDateShift = (d: string, sk: 'Morning' | 'Evening' | 'Night', cnt: number) => {
        let ds = dateDominantShiftCounts.get(d);
        if (!ds) {
          ds = { Morning: 0, Evening: 0, Night: 0 };
          dateDominantShiftCounts.set(d, ds);
        }
        ds[sk] += cnt;
      };

      const pickTopShift = (countsObj?: { Morning: number; Evening: number; Night: number }): 'Morning' | 'Evening' | 'Night' | '' => {
        if (!countsObj) return '';
        let best: 'Morning' | 'Evening' | 'Night' | '' = '';
        let max = 0;
        for (const s of ['Morning', 'Evening', 'Night'] as const) {
          if (countsObj[s] > max) {
            max = countsObj[s];
            best = s;
          }
        }
        return best;
      };

      for (const r of fcrAgentRes.rows) {
        const dateIso = String(r.log_date ?? '');
        const c = getCube(dateIso);
        const ag = registerAgent(c, r.norm_agent, r.display_agent);
        const cnt = Number(r.fcr_cnt ?? 0);
        const ct = resolveEffectiveServerFcrCallType(
          String(r.call_type ?? ''),
          String(r.query_type ?? ''),
          String(r.general_query ?? ''),
          String(r.complain_type ?? '')
        );
        const normAg = String(r.norm_agent ?? '').trim() || 'unassigned';
        const resolvedFcrShift = resolveCanonicalServerShift({
          explicitShift: String(r.shift ?? ''),
          dhakaHour: Number(r.dhaka_hr ?? -1),
          dateTimeText: r.has_time ? '00:00' : '',
          agentName: String(r.display_agent ?? ''),
        });
        ag.general += cnt;
        ag.total += cnt;
        ag.callTypes[ct] = (ag.callTypes[ct] ?? 0) + cnt;
        ag.shifts[resolvedFcrShift] += cnt;
        bumpDateShift(dateIso, resolvedFcrShift, cnt);
        if (c.byShift) {
          const sb = c.byShift[resolvedFcrShift];
          sb.fcr += cnt;
          const agDisplay = agentDisplayByNorm.get(normAg) || normalizeServerAgentName(String(r.display_agent ?? ''), 'Unassigned');
          let sag = sb.agents[agDisplay];
          if (!sag) {
            sag = { fcr: 0, nfcr: 0, solved: 0, pending: 0, topCt: {} };
            sb.agents[agDisplay] = sag;
          }
          sag.fcr += cnt;
          sag.topCt[ct] = (sag.topCt[ct] ?? 0) + cnt;
        }
        if (normAg !== 'unassigned') {
          const dk = `${dateIso}::${normAg}`;
          let dc = agentDateShiftCounts.get(dk);
          if (!dc) {
            dc = { Morning: 0, Evening: 0, Night: 0 };
            agentDateShiftCounts.set(dk, dc);
          }
          dc[resolvedFcrShift] += cnt;

          let mc = agentMonthShiftCounts.get(normAg);
          if (!mc) {
            mc = { Morning: 0, Evening: 0, Night: 0 };
            agentMonthShiftCounts.set(normAg, mc);
          }
          mc[resolvedFcrShift] += cnt;
        }
      }

      for (const r of fcrDateRes.rows) {
        const dateIso = String(r.log_date ?? '');
        const c = getCube(dateIso);
        const cnt = Number(r.cnt ?? 0);
        const esc = Number(r.esc_cnt ?? 0);
        const fcrCnt = Math.max(0, cnt - esc);
        const ct = resolveEffectiveServerFcrCallType(
          String(r.call_type ?? ''),
          String(r.query_type ?? ''),
          String(r.general_query ?? ''),
          String(r.complain_type ?? '')
        );
        const sk = resolveCanonicalServerShift({
          explicitShift: String(r.shift ?? ''),
          dhakaHour: Number(r.dhaka_hr ?? -1),
          dateTimeText: r.has_time ? '00:00' : '',
          fallbackShift: pickTopShift(dateDominantShiftCounts.get(dateIso)) || 'Morning',
        });
        c.fcrCount += fcrCnt;
        c.totalInboundCalls += fcrCnt;
        c.nfcrAllDbFlagged += esc;
        c.callTypes[ct] = (c.callTypes[ct] ?? 0) + fcrCnt;
        c.shifts[sk].total += fcrCnt;
        c.shifts[sk].general += fcrCnt;
      }

      const cidDateShiftMap = new Map<string, 'Morning' | 'Evening' | 'Night'>();
      const cidMonthShiftMap = new Map<string, 'Morning' | 'Evening' | 'Night'>();
      for (const r of fcrCidShiftRes.rows) {
        const ucid = String(r.cid ?? '').trim().toUpperCase();
        if (!ucid) continue;
        const d = String(r.log_date ?? '');
        const normAg = normalizeServerAgentName(String(r.agent_name ?? ''), 'Unassigned').toLowerCase();
        const sk = resolveCanonicalServerShift({
          explicitShift: String(r.shift ?? ''),
          dhakaHour: Number(r.dhaka_hr ?? -1),
          dateTimeText: r.has_time ? '00:00' : '',
          agentShift: pickTopShift(agentDateShiftCounts.get(`${d}::${normAg}`)) || pickTopShift(agentMonthShiftCounts.get(normAg)),
          agentName: String(r.agent_name ?? ''),
          fallbackShift: pickTopShift(dateDominantShiftCounts.get(d)) || 'Morning',
        });
        if (d) cidDateShiftMap.set(`${d}::${ucid}`, sk);
        cidMonthShiftMap.set(ucid, sk);
      }

      for (const r of fcrHubRes.rows) {
        const c = getCube(String(r.log_date ?? ''));
        const hbName = String(r.hub_name || 'Unassigned');
        let hb = c.hubs[hbName];
        if (!hb) {
          hb = {
            division: '—',
            zone: '—',
            inbound: 0,
            nfcrAllDbFlagged: 0,
            total: 0,
            solved: 0,
            pending: 0,
            slaMet: 0,
            complains: {},
          };
          c.hubs[hbName] = hb;
        }
        hb.inbound += Number(r.cnt ?? 0);
        hb.nfcrAllDbFlagged = (hb.nfcrAllDbFlagged ?? 0) + Number(r.nfcr_flagged ?? 0);
      }

      for (const r of nfcrDateRes.rows) {
        const c = getCube(String(r.log_date ?? ''));
        const cnt = Number(r.cnt ?? 0);
        const solved = Number(r.solved_cnt ?? 0);
        const hold = Number(r.hold_cnt ?? 0);
        const followUp = Number(r.follow_up_cnt ?? 0);
        const inProg = Number(r.in_prog_cnt ?? 0);
        const pendingOnly = Math.max(0, cnt - solved - hold - followUp - inProg);
        const atRisk = Number(r.at_risk_cnt ?? 0);
        const slaMet = Number(r.sla_met_cnt ?? 0);
        c.nfcrCount += cnt;
        c.nfcrSolved += solved;
        c.nfcrPending += pendingOnly;
        c.nfcrInProgress = (c.nfcrInProgress ?? 0) + inProg;
        c.nfcrHold = (c.nfcrHold ?? 0) + hold;
        c.nfcrFollowUp = (c.nfcrFollowUp ?? 0) + followUp;
        c.nfcrAtRisk = (c.nfcrAtRisk ?? 0) + atRisk;
        c.nfcrBreached = (c.nfcrBreached ?? 0) + Math.max(0, cnt - slaMet);
        c.slaMetCount += slaMet;
        c.lagSum += Number(r.lag_sum ?? 0);
        c.lagCount += Number(r.lag_cnt ?? 0);
        c.totalInboundCalls += cnt;
      }

      for (const r of nfcrAgentRes.rows) {
        const c = getCube(String(r.log_date ?? ''));
        const ag = registerAgent(c, r.norm_agent, r.display_agent);
        const cnt = Number(r.nfcr_cnt ?? 0);
        const solved = Number(r.solved_cnt ?? 0);
        const pending = Math.max(0, cnt - solved);
        ag.nfcr += cnt;
        ag.complains += cnt;
        ag.nfcrSolved += solved;
        ag.nfcrPending += pending;
        ag.total += cnt;
      }

      const resolverDisplayByNorm = new Map<string, string>();
      for (const r of nfcrShiftRes.rows) {
        const dateIso = String(r.log_date ?? '');
        const c = getCube(dateIso);
        const cnt = Number(r.cnt ?? 0);
        if (cnt <= 0) continue;
        const normAg = String(r.norm_agent ?? '').trim() || 'unassigned';
        const cidLookup = String(r.cid_lookup ?? '').trim().toUpperCase();
        const cidShift = cidLookup
          ? cidDateShiftMap.get(`${dateIso}::${cidLookup}`) || cidMonthShiftMap.get(cidLookup) || ''
          : '';
        const agentShift =
          normAg !== 'unassigned'
            ? pickTopShift(agentDateShiftCounts.get(`${dateIso}::${normAg}`)) ||
              pickTopShift(agentMonthShiftCounts.get(normAg))
            : '';

        const finalSk = resolveCanonicalServerShift({
          explicitShift: String(r.shift ?? ''),
          dhakaHour: Number(r.dhaka_hr ?? -1),
          dateTimeText: r.has_time ? '00:00' : '',
          hourText: String(r.hour ?? ''),
          cidShift,
          agentShift,
          agentName: String(r.display_agent ?? ''),
          dhakaAssignHour: Number(r.dhaka_assign_hr ?? -1),
          assignTimeText: r.assign_has_time ? '00:00' : '',
          fallbackShift: pickTopShift(dateDominantShiftCounts.get(dateIso)) || 'Morning',
        });

        c.shifts[finalSk].total += cnt;
        c.shifts[finalSk].nfcr += cnt;
        c.shifts[finalSk].complains += cnt;
        const ag = registerAgent(c, r.norm_agent, r.display_agent);
        ag.shifts[finalSk] += cnt;

        if (c.byShift) {
          const sb = c.byShift[finalSk];
          const solved = Number(r.solved_cnt ?? 0);
          const hold = Number(r.hold_cnt ?? 0);
          const followUp = Number(r.follow_up_cnt ?? 0);
          const inProg = Number(r.in_prog_cnt ?? 0);
          const atRisk = Number(r.at_risk_cnt ?? 0);
          const pending = Math.max(0, cnt - solved - inProg - hold - followUp);
          const slaMet = Number(r.sla_met_cnt ?? 0);
          const lagS = Number(r.lag_sum ?? 0);
          const lagC = Number(r.lag_cnt ?? 0);
          const actS = Number(r.act_lag_sum ?? 0);
          const actC = Number(r.act_lag_cnt ?? 0);

          sb.nfcr += cnt;
          sb.nfcrSolved += solved;
          sb.nfcrPending += pending;
          sb.nfcrInProgress = (sb.nfcrInProgress ?? 0) + inProg;
          sb.nfcrFollowUp += followUp;
          sb.nfcrHold += hold;
          sb.slaMet += slaMet;
          sb.lagSum += lagS;
          sb.lagCnt += lagC;

          const agDisplay = agentDisplayByNorm.get(normAg) || normalizeServerAgentName(String(r.display_agent ?? ''), 'Unassigned');
          let sag = sb.agents[agDisplay];
          if (!sag) {
            sag = { fcr: 0, nfcr: 0, solved: 0, pending: 0, topCt: {} };
            sb.agents[agDisplay] = sag;
          }
          sag.nfcr += cnt;
          sag.solved += solved;
          sag.pending += Math.max(0, cnt - solved);

          const normRes = String(r.norm_resolver ?? '').trim() || 'unassigned';
          let irName = resolverDisplayByNorm.get(normRes);
          if (!irName) {
            irName = normalizeServerAgentName(String(r.display_resolver ?? ''), 'Unassigned');
            resolverDisplayByNorm.set(normRes, irName);
          }
          let sir = sb.resolvers[irName];
          if (!sir) {
            sir = { assigned: 0, solved: 0, pending: 0, inProgress: 0, hold: 0, followUp: 0, atRisk: 0, slaMet: 0, lagSum: 0, lagCnt: 0, actLagSum: 0, actLagCnt: 0 };
            sb.resolvers[irName] = sir;
          }
          sir.assigned += cnt;
          sir.solved += solved;
          sir.inProgress += inProg;
          sir.hold += hold;
          sir.followUp += followUp;
          sir.atRisk += atRisk;
          sir.pending += pending;
          sir.slaMet += slaMet;
          sir.lagSum += lagS;
          sir.lagCnt += lagC;
          sir.actLagSum += actS;
          sir.actLagCnt += actC;
        }
      }

      for (const r of nfcrResolverRes.rows) {
        const c = getCube(String(r.log_date ?? ''));
        const normRes = String(r.norm_resolver ?? '').trim() || 'unassigned';
        let irName = resolverDisplayByNorm.get(normRes);
        if (!irName) {
          irName = normalizeServerAgentName(String(r.display_resolver ?? ''), 'Unassigned');
          resolverDisplayByNorm.set(normRes, irName);
        }
        const assigned = Number(r.assigned_cnt ?? 0);
        const solved = Number(r.solved_cnt ?? 0);
        const hold = Number(r.hold_cnt ?? 0);
        const followUp = Number(r.follow_up_cnt ?? 0);
        const inProg = Number(r.in_prog_cnt ?? 0);
        const atRisk = Number(r.at_risk_cnt ?? 0);
        const pending = Math.max(0, assigned - solved - inProg - hold - followUp);
        let ir = c.resolvers[irName];
        if (!ir) {
          ir = { assigned: 0, solved: 0, pending: 0, inProgress: 0, hold: 0, followUp: 0, atRisk: 0, slaMet: 0, lagSum: 0, lagCnt: 0, actLagSum: 0, actLagCnt: 0 };
          c.resolvers[irName] = ir;
        }
        ir.assigned += assigned;
        ir.solved += solved;
        ir.inProgress += inProg;
        ir.hold = (ir.hold ?? 0) + hold;
        ir.followUp = (ir.followUp ?? 0) + followUp;
        ir.atRisk = (ir.atRisk ?? 0) + atRisk;
        ir.pending += pending;
        ir.slaMet += Number(r.sla_met_cnt ?? 0);
        ir.lagSum += Number(r.lag_sum ?? 0);
        ir.lagCnt += Number(r.lag_cnt ?? 0);
        ir.actLagSum = (ir.actLagSum ?? 0) + Number(r.act_lag_sum ?? 0);
        ir.actLagCnt = (ir.actLagCnt ?? 0) + Number(r.act_lag_cnt ?? 0);
      }

      for (const r of nfcrHubRes.rows) {
        const c = getCube(String(r.log_date ?? ''));
        const hbName = String(r.hub_name || 'Unassigned');
        const comp = String(r.complain_type || 'Unspecified');
        const cnt = Number(r.cnt ?? 0);
        const solved = Number(r.solved_cnt ?? 0);
        const div = r.division ? String(r.division) : '—';
        const zones = String(r.zones ?? '')
          .split(',')
          .map((zone) => zone.trim())
          .filter(Boolean);
        c.complainTypes[comp] = (c.complainTypes[comp] ?? 0) + cnt;
        let hb = c.hubs[hbName];
        if (!hb) {
          hb = {
            division: div,
            zone: zones.join(', ') || '—',
            inbound: 0,
            nfcrAllDbFlagged: 0,
            total: 0,
            solved: 0,
            pending: 0,
            slaMet: 0,
            complains: {},
          };
          c.hubs[hbName] = hb;
        }
        if (hb.division === '—' && div !== '—') hb.division = div;
        if (zones.length > 0) {
          const knownZones = new Set((hb.zone === '—' ? [] : String(hb.zone ?? '').split(', ')).filter(Boolean));
          zones.forEach((zone) => knownZones.add(zone));
          hb.zone = Array.from(knownZones).join(', ');
        }
        hb.total += cnt;
        hb.solved += solved;
        hb.pending += Math.max(0, cnt - solved);
        hb.slaMet += Number(r.sla_met_cnt ?? 0);
        hb.complains[comp] = (hb.complains[comp] ?? 0) + cnt;
      }

      const cubes = Array.from(cubeMap.values()).sort((a, b) => a.dateIso.localeCompare(b.dateIso));
      const rawLatest = String(latestDateRes.rows[0]?.latest_date ?? '').trim();
      const latestDateIso =
        rawLatest && /^\d{4}-\d{2}-\d{2}$/.test(rawLatest)
          ? rawLatest
          : cubes.length > 0
            ? cubes[cubes.length - 1].dateIso
            : `${runningMonthKey}-01`;
      const { startIso: monthStart } = getServerMonthStartEndIso(runningMonthKey);
      const todayIso = toDhakaIsoDate(new Date());
      const dailyAnchor =
        latestDateIso && latestDateIso.startsWith(runningMonthKey)
          ? latestDateIso
          : todayIso.startsWith(runningMonthKey)
            ? todayIso
            : monthStart;
      const wk = getServerClampedSatFriWeek(dailyAnchor, runningMonthKey);

      const countDistinctMerchantsRange = async (startDate: string, endDate: string): Promise<number> => {
        const res = await pool.query(
          `SELECT COUNT(DISTINCT merchant_id)::int AS cnt FROM (
             SELECT merchant_id FROM all_fcr_logs WHERE month_key = $1 AND log_date BETWEEN $2 AND $3 AND merchant_id <> ''
             UNION
             SELECT merchant_id FROM nfcr_logs WHERE month_key = $1 AND log_date BETWEEN $2 AND $3 AND merchant_id <> ''
           ) m`,
          [runningMonthKey, startDate, endDate]
        );
        return Number(res.rows[0]?.cnt ?? 0);
      };

      const [uniqDaily, uniqWeekly, uniqMonthly] = await Promise.all([
        countDistinctMerchantsRange(dailyAnchor, dailyAnchor),
        countDistinctMerchantsRange(wk.startIso, wk.endIso),
        countDistinctMerchantsRange(monthStart, latestDateIso || `${runningMonthKey}-31`),
      ]);

        const fcrH = fcrHealthRes.rows[0] ?? {};
        const nfcrH = nfcrHealthRes.rows[0] ?? {};
        const availableHubs = hubListRes.rows
          .map((r: { hub_name?: unknown }) => String(r.hub_name ?? ''))
          .filter(Boolean)
          .sort();
        const dataHealth = {
          missingCidAllDb: Number(fcrH.missing_cid ?? 0),
          missingCidNfcr: Number(nfcrH.missing_cid ?? 0),
          missingHubCount: Number(fcrH.missing_hub ?? 0) + Number(nfcrH.missing_hub ?? 0),
          unassignedNfcrCount: Number(nfcrH.unassigned_cnt ?? 0),
          duplicateRowsDetected: Number(fcrH.dup_cids ?? 0),
          lastSyncDurationMs,
        };
        const periodUniqueMerchants = {
          daily: uniqDaily,
          weekly: uniqWeekly,
          monthly: uniqMonthly,
        };
        const allDbCount = Number(fcrH.total_cnt ?? 0);
        const nfcrCount = Number(nfcrH.total_cnt ?? 0);

        return {
          monthKey: runningMonthKey,
          latestDateIso,
          cubes,
          allDbCount,
          nfcrCount,
          dataHealth,
          availableHubs,
          periodUniqueMerchants,
          snapshot: buildSingleMonthSnapshot({
            monthKey: runningMonthKey,
            latestDateIso,
            cubes,
            allDbCount,
            nfcrCount,
            dataHealth,
            periodUniqueMerchants,
          }),
        };
      };

      const builtMonths = [];
      for (const mk of topTwoMonths) {
        builtMonths.push(await buildSingleMonthAggregates(mk));
      }

      const primary = builtMonths[0];
      const hubUnion = new Set<string>(primary.availableHubs);
      for (const bm of builtMonths) {
        for (const h of bm.availableHubs) hubUnion.add(h);
      }

      let combined2MUniqueMerchants = primary.periodUniqueMerchants.monthly;
      if (topTwoMonths.length >= 2) {
        const uniq2MRes = await pool.query(
          `SELECT COUNT(DISTINCT merchant_id)::int AS cnt FROM (
             SELECT merchant_id FROM all_fcr_logs WHERE month_key = ANY($1::text[]) AND merchant_id <> ''
             UNION
             SELECT merchant_id FROM nfcr_logs WHERE month_key = ANY($1::text[]) AND merchant_id <> ''
           ) m`,
          [topTwoMonths]
        );
        combined2MUniqueMerchants = Number(uniq2MRes.rows[0]?.cnt ?? 0);
      }

      return assembleRunningMonthSummary({
        runningMonthKey: primary.monthKey,
        latestDateIso: primary.latestDateIso,
        cubes: primary.cubes,
        distinctMonths: sortedDistinct,
        allCount4M: counts.allCount,
        nfcrCount4M: counts.nfcrCount,
        allDbRunning: primary.allDbCount,
        nfcrRunning: primary.nfcrCount,
        dataHealth: primary.dataHealth,
        availableHubs: Array.from(hubUnion).sort(),
        periodUniqueMerchants: primary.periodUniqueMerchants,
        recentMonths: builtMonths.map((b) => b.snapshot),
        combined2MUniqueMerchants,
      });
    },
  };
  return storage;
}
