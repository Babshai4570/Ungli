import fs from 'fs';
import os from 'os';
import path from 'path';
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
  applyEffectiveNfcrAction,
  computeServerSlaAssessment,
  isServerSolvedStatus,
  normalizeCanonicalLifecycleStatus,
  normalizeServerAgentKey,
  normalizeServerAgentName,
  normalizeServerDisplayName,
  normalizeServerStatus,
  resolveCanonicalServerShift,
  resolveEffectiveServerFcrCallType,
  toDisplayLifecycleStatus,
} from './sheetMapper.ts';
import {
  DHAKA_OFFSET_MS,
  getDhakaCurrentMonthKey,
  getServerClampedSatFriWeek,
  getServerMonthStartEndIso,
  parseServerFlexibleDateTime,
  toDhakaIsoDate,
} from './dateUtils.ts';
import { assembleRunningMonthSummary, buildSingleMonthSnapshot } from './summaryAggregator.ts';

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint } | undefined;
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

export interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
}

const CACHE_DIR = (() => {
  const dir = path.join(os.tmpdir(), 'terminal-cache');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
})();

const SQLITE_DB_PATH = path.join(os.tmpdir(), 'terminal_v2.db');

function fnvHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildRepeatStatsFromLists(
  cid: string,
  callerPhone: string,
  allRows: AllFcrLogRecord[],
  nfcrRows: NfcrLogRecord[],
  actionsMap: Map<string, IssueActionRecord>
): ParcelRepeatStats {
  const normCid = cid.trim().toUpperCase();
  const cleanPhone = callerPhone.trim();
  const validPhone = cleanPhone && cleanPhone !== '—' && cleanPhone.replace(/\D/g, '').length >= 6 ? cleanPhone : '';

  const merged: ParcelRepeatCall[] = [];
  const seenKeys = new Set<string>();

  for (const rawN of nfcrRows) {
    const ucid = rawN.cid.trim().toUpperCase();
    const n = applyEffectiveNfcrAction(rawN, ucid ? actionsMap.get(ucid) : undefined);
    const dedupKey = `nfcr::${n.rowHash || n.id}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    merged.push({
      id: n.id,
      source: 'NFCR',
      cid: n.cid,
      callerNumber: n.phone || '—',
      dateTime: n.callDateTime || n.dateIso || '—',
      timestamp: n.timestamp,
      status: n.effectiveStatus || n.status,
      agent: n.agentName,
      resolver: n.issueResolver,
      hub: n.hubName,
      complainOrCallType: n.complainType || n.callType || 'NFCR Escalation',
    });
  }

  for (const r of allRows) {
    const dedupKey = `all::${r.rowHash || r.id}`;
    if (seenKeys.has(dedupKey)) continue;
    const sameNfcrCall = merged.some(
      (m) =>
        m.source === 'NFCR' &&
        m.cid &&
        r.cid &&
        m.cid.toUpperCase() === r.cid.toUpperCase() &&
        Math.abs((m.timestamp || 0) - (r.timestamp || 0)) <= 2 * 3600 * 1000
    );
    if (sameNfcrCall) continue;
    seenKeys.add(dedupKey);
    merged.push({
      id: r.id,
      source: 'All DB',
      cid: r.cid,
      callerNumber: r.phone || '—',
      dateTime: r.dateTime || r.dateIso || '—',
      timestamp: r.timestamp,
      status: r.nfcrEscalated ? 'Escalated' : 'FCR',
      agent: r.agentName,
      resolver: '—',
      hub: r.hubName,
      complainOrCallType: r.complainType || r.callType || 'General Query',
    });
  }

  merged.sort((a, b) => b.timestamp - a.timestamp);
  const repeatCidCount = normCid ? merged.filter((m) => m.cid.trim().toUpperCase() === normCid).length : 0;
  const repeatPhoneCount = validPhone
    ? merged.filter((m) => m.callerNumber.trim() === validPhone).length
    : 0;

  return {
    repeatCidCount,
    repeatPhoneCount,
    repeatCalls: merged.slice(0, 25),
  };
}

function getSheetEventTimestamp(n: NfcrLogRecord): number {
  const solveParsed = n.solveTime ? parseServerFlexibleDateTime(n.solveTime, n.monthKey) : { timestamp: 0 };
  return Math.max(Number(n.timestamp) || 0, Number(n.assignTimestamp) || 0, Number(solveParsed.timestamp) || 0);
}

async function buildMonthPayloadFromIterators(params: {
  monthKey: string;
  readRunningAll: (monthKey: string) => Promise<AllFcrLogRecord[]>;
  readRunningNfcr: (monthKey: string) => Promise<NfcrLogRecord[]>;
  actionsMap?: Map<string, IssueActionRecord>;
  lastSyncDurationMs: number;
}) {
  const { monthKey: runningMonthKey, readRunningAll, readRunningNfcr, actionsMap, lastSyncDurationMs } = params;
  const [allRows, nfcrRows] = await Promise.all([
    readRunningAll(runningMonthKey),
    readRunningNfcr(runningMonthKey),
  ]);

  const cubeMap = new Map<string, ServerCube>();
  const merchantSets = new Map<string, Set<number>>();
  const hubSet = new Set<string>();
  const seenCids = new Set<string>();
  const agentDisplayByNorm = new Map<string, string>();
  let latestDateIso = '';
  let missingCidAllDb = 0;
  let missingCidNfcr = 0;
  let missingHubCount = 0;
  let unassignedNfcrCount = 0;
  let duplicateRowsDetected = 0;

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

  const getCube = (dateIsoRaw: string): ServerCube => {
    const d = dateIsoRaw || `${runningMonthKey}-01`;
    if (d > latestDateIso) latestDateIso = d;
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
      merchantSets.set(d, new Set<number>());
    }
    return c;
  };

  const getAgentEntry = (cube: ServerCube, rawAgent: string) => {
    const clean = normalizeServerAgentName(rawAgent, 'Unassigned');
    const norm = clean.toLowerCase();
    let display = agentDisplayByNorm.get(norm);
    if (!display) {
      display = clean;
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
  const cidDateShiftMap = new Map<string, 'Morning' | 'Evening' | 'Night'>();
  const cidMonthShiftMap = new Map<string, 'Morning' | 'Evening' | 'Night'>();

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

  let allDbMonthCount = 0;
  let nfcrMonthCount = 0;

  for (const r of allRows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.logDate) || !r.logDate.startsWith(`${runningMonthKey}-`)) continue;
    allDbMonthCount++;
    if (!r.cid) missingCidAllDb++;
    else if (seenCids.has(r.cid)) duplicateRowsDetected++;
    else seenCids.add(r.cid);

    if (!r.hubName || r.hubName === 'Unassigned') missingHubCount++;
    else hubSet.add(r.hubName);

    const c = getCube(r.logDate);
    if (r.merchantId) merchantSets.get(c.dateIso)!.add(fnvHash(r.merchantId));
    const isFcr = !r.nfcrEscalated;
    if (isFcr) {
      c.fcrCount++;
      c.totalInboundCalls++;
    } else {
      c.nfcrAllDbFlagged++;
    }

    const ct = resolveEffectiveServerFcrCallType(r.callType, r.queryType, r.generalQuery, r.complainType);
    if (isFcr) c.callTypes[ct] = (c.callTypes[ct] ?? 0) + 1;
    const sk = resolveCanonicalServerShift({
      explicitShift: r.shift,
      dhakaHour: r.timestamp > 0 ? new Date(r.timestamp + DHAKA_OFFSET_MS).getUTCHours() : -1,
      dateTimeText: r.dateTime,
      agentName: r.agentName,
      fallbackShift: pickTopShift(dateDominantShiftCounts.get(r.logDate)) || 'Morning',
    });
    if (isFcr) {
      c.shifts[sk].total++;
      c.shifts[sk].general++;
    }

    let ds = dateDominantShiftCounts.get(r.logDate);
    if (!ds) {
      ds = { Morning: 0, Evening: 0, Night: 0 };
      dateDominantShiftCounts.set(r.logDate, ds);
    }
    ds[sk]++;

    if (r.cid) {
      const ucid = r.cid.trim().toUpperCase();
      if (ucid) {
        cidDateShiftMap.set(`${r.logDate}::${ucid}`, sk);
        cidMonthShiftMap.set(ucid, sk);
      }
    }

    if (isFcr) {
      const ag = getAgentEntry(c, r.agentName);
      ag.general++;
      ag.total++;
      ag.callTypes[ct] = (ag.callTypes[ct] ?? 0) + 1;
      ag.shifts[sk]++;
      if (c.byShift) {
        const sb = c.byShift[sk];
        sb.fcr++;
        const agDisp = normalizeServerAgentName(r.agentName, 'Unassigned');
        const disp = agentDisplayByNorm.get(agDisp.toLowerCase()) || agDisp;
        let sag = sb.agents[disp];
        if (!sag) {
          sag = { fcr: 0, nfcr: 0, solved: 0, pending: 0, topCt: {} };
          sb.agents[disp] = sag;
        }
        sag.fcr++;
        sag.topCt[ct] = (sag.topCt[ct] ?? 0) + 1;
      }
    }
    const normAg = normalizeServerAgentName(r.agentName, 'Unassigned').toLowerCase();
    if (normAg !== 'unassigned') {
      const dk = `${r.logDate}::${normAg}`;
      let dc = agentDateShiftCounts.get(dk);
      if (!dc) {
        dc = { Morning: 0, Evening: 0, Night: 0 };
        agentDateShiftCounts.set(dk, dc);
      }
      dc[sk]++;

      let mc = agentMonthShiftCounts.get(normAg);
      if (!mc) {
        mc = { Morning: 0, Evening: 0, Night: 0 };
        agentMonthShiftCounts.set(normAg, mc);
      }
      mc[sk]++;
    }

    const hbName = r.hubName || 'Unassigned';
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
    if (isFcr) hb.inbound++;
    else hb.nfcrAllDbFlagged = (hb.nfcrAllDbFlagged ?? 0) + 1;
  }

  const nowMs = Date.now();
  const resolverDisplayByNorm = new Map<string, string>();
  for (const rawN of nfcrRows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawN.logDate) || !rawN.logDate.startsWith(`${runningMonthKey}-`)) continue;
    const ucid = (rawN.cid ?? '').trim().toUpperCase();
    const n = applyEffectiveNfcrAction(rawN, ucid && actionsMap ? actionsMap.get(ucid) : undefined, nowMs);
    nfcrMonthCount++;
    if (!n.cid) missingCidNfcr++;
    if (!n.hubName || n.hubName === 'Unassigned') missingHubCount++;
    else hubSet.add(n.hubName);
    const irName = normalizeServerAgentName(n.issueResolver, 'Unassigned');
    if (irName === 'Unassigned') unassignedNfcrCount++;

    const c = getCube(n.logDate);
    if (n.merchantId) merchantSets.get(c.dateIso)!.add(fnvHash(n.merchantId));
    const canonical = n.canonicalStatus ?? normalizeCanonicalLifecycleStatus(n.status, irName);
    const solved = canonical === 'SOLVED';
    const hold = canonical === 'HOLD';
    const followUp = canonical === 'FOLLOW_UP';
    const inProgress = canonical === 'IN_PROGRESS' || canonical === 'ESCALATED';
    const sla = computeServerSlaAssessment(
      {
        status: n.effectiveStatus || n.status,
        timestamp: n.timestamp,
        assignTimestamp: n.assignTimestamp,
        solveTime: n.solveTime,
        logDate: n.logDate,
      },
      nowMs
    );
    const within72h = sla.within72h;
    const isAtRisk = sla.slaBucket === 'AT_RISK_48_72H';
    c.nfcrCount++;
    c.totalInboundCalls++;
    if (solved) c.nfcrSolved++;
    else if (hold) c.nfcrHold = (c.nfcrHold ?? 0) + 1;
    else if (followUp) c.nfcrFollowUp = (c.nfcrFollowUp ?? 0) + 1;
    else if (inProgress) c.nfcrInProgress = (c.nfcrInProgress ?? 0) + 1;
    else c.nfcrPending++;
    if (isAtRisk) c.nfcrAtRisk = (c.nfcrAtRisk ?? 0) + 1;
    if (!within72h) c.nfcrBreached = (c.nfcrBreached ?? 0) + 1;
    if (within72h) c.slaMetCount++;
    if (n.handoffLagMinutes !== null) {
      c.lagSum += n.handoffLagMinutes;
      c.lagCount++;
    }
    c.complainTypes[n.complainType] = (c.complainTypes[n.complainType] ?? 0) + 1;

    const normAg = normalizeServerAgentName(n.agentName, 'Unassigned').toLowerCase();
    const cidShift = ucid ? cidDateShiftMap.get(`${n.logDate}::${ucid}`) || cidMonthShiftMap.get(ucid) || '' : '';
    const agentShift =
      normAg !== 'unassigned'
        ? pickTopShift(agentDateShiftCounts.get(`${n.logDate}::${normAg}`)) ||
          pickTopShift(agentMonthShiftCounts.get(normAg))
        : '';

    const finalSk = resolveCanonicalServerShift({
      explicitShift: n.shift ?? '',
      dhakaHour: n.timestamp > 0 ? new Date(n.timestamp + DHAKA_OFFSET_MS).getUTCHours() : -1,
      dateTimeText: n.callDateTime,
      hourText: n.hour ?? '',
      cidShift,
      agentShift,
      agentName: n.agentName,
      dhakaAssignHour:
        n.assignTimestamp && n.assignTimestamp > 0
          ? new Date(n.assignTimestamp + DHAKA_OFFSET_MS).getUTCHours()
          : -1,
      assignTimeText: n.liveAssignTime,
      fallbackShift: pickTopShift(dateDominantShiftCounts.get(n.logDate)) || 'Morning',
    });
    c.shifts[finalSk].total++;
    c.shifts[finalSk].nfcr++;
    c.shifts[finalSk].complains++;

    const ag = getAgentEntry(c, n.agentName);
    ag.nfcr++;
    ag.complains++;
    ag.total++;
    if (solved) ag.nfcrSolved++;
    else ag.nfcrPending++;
    ag.shifts[finalSk]++;

    const resolverKey = normalizeServerAgentKey(irName);
    let displayResolver = resolverDisplayByNorm.get(resolverKey);
    if (!displayResolver) {
      displayResolver = irName;
      resolverDisplayByNorm.set(resolverKey, displayResolver);
    }
    let ir = c.resolvers[displayResolver];
    if (!ir) {
      ir = { assigned: 0, solved: 0, pending: 0, inProgress: 0, hold: 0, followUp: 0, atRisk: 0, slaMet: 0, lagSum: 0, lagCnt: 0, actLagSum: 0, actLagCnt: 0 };
      c.resolvers[displayResolver] = ir;
    }
    ir.assigned++;
    if (solved) ir.solved++;
    else if (hold) ir.hold = (ir.hold ?? 0) + 1;
    else if (followUp) ir.followUp = (ir.followUp ?? 0) + 1;
    else if (inProgress) ir.inProgress++;
    else ir.pending++;
    if (isAtRisk) ir.atRisk = (ir.atRisk ?? 0) + 1;
    if (within72h) ir.slaMet++;
    if (n.handoffLagMinutes !== null) {
      ir.lagSum += n.handoffLagMinutes;
      ir.lagCnt++;
    }
    if (n.firstActionLagMinutes !== null && n.firstActionLagMinutes !== undefined) {
      ir.actLagSum = (ir.actLagSum ?? 0) + n.firstActionLagMinutes;
      ir.actLagCnt = (ir.actLagCnt ?? 0) + 1;
    }

    if (c.byShift) {
      const sb = c.byShift[finalSk];
      sb.nfcr++;
      if (solved) sb.nfcrSolved++;
      else if (hold) sb.nfcrHold++;
      else if (followUp) sb.nfcrFollowUp++;
      else if (inProgress) sb.nfcrInProgress = (sb.nfcrInProgress ?? 0) + 1;
      else sb.nfcrPending++;
      if (within72h) sb.slaMet++;
      if (n.handoffLagMinutes !== null) {
        sb.lagSum += n.handoffLagMinutes;
        sb.lagCnt++;
      }
      const agDisp = normalizeServerAgentName(n.agentName, 'Unassigned');
      const disp = agentDisplayByNorm.get(agDisp.toLowerCase()) || agDisp;
      let sag = sb.agents[disp];
      if (!sag) {
        sag = { fcr: 0, nfcr: 0, solved: 0, pending: 0, topCt: {} };
        sb.agents[disp] = sag;
      }
      sag.nfcr++;
      if (solved) sag.solved++;
      else sag.pending++;

      let sir = sb.resolvers[displayResolver];
      if (!sir) {
        sir = { assigned: 0, solved: 0, pending: 0, inProgress: 0, hold: 0, followUp: 0, atRisk: 0, slaMet: 0, lagSum: 0, lagCnt: 0, actLagSum: 0, actLagCnt: 0 };
        sb.resolvers[displayResolver] = sir;
      }
      sir.assigned++;
      if (solved) sir.solved++;
      else if (hold) sir.hold++;
      else if (followUp) sir.followUp++;
      else if (inProgress) sir.inProgress++;
      else sir.pending++;
      if (isAtRisk) sir.atRisk++;
      if (within72h) sir.slaMet++;
      if (n.handoffLagMinutes !== null) {
        sir.lagSum += n.handoffLagMinutes;
        sir.lagCnt++;
      }
      if (n.firstActionLagMinutes !== null && n.firstActionLagMinutes !== undefined) {
        sir.actLagSum += n.firstActionLagMinutes;
        sir.actLagCnt++;
      }
    }

    const hbName = n.hubName || 'Unassigned';
    let hb = c.hubs[hbName];
    if (!hb) {
      hb = {
        division: n.division || '—',
        zone: n.zone || '—',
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
    if (hb.division === '—' && n.division && n.division !== '—') hb.division = n.division;
    if (n.zone && n.zone !== '—') {
      const zones = new Set((hb.zone === '—' ? [] : String(hb.zone ?? '').split(', ')).filter(Boolean));
      zones.add(n.zone);
      hb.zone = Array.from(zones).join(', ');
    }
    hb.total++;
    if (solved) hb.solved++;
    else hb.pending++;
    if (within72h) hb.slaMet++;
    hb.complains[n.complainType] = (hb.complains[n.complainType] ?? 0) + 1;
  }

  const cubes: ServerCube[] = [];
  for (const [dateIso, cube] of cubeMap.entries()) {
    const mHashes = Array.from(merchantSets.get(dateIso) ?? []);
    cube.merchantHashes = mHashes;
    cube.uniqueMerchants = mHashes.length;
    cubes.push(cube);
  }
  cubes.sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  const effLatest = latestDateIso || `${runningMonthKey}-01`;
  const { startIso: monthStart } = getServerMonthStartEndIso(runningMonthKey);
  const todayIso = toDhakaIsoDate(new Date());
  const dailyAnchor =
    effLatest.startsWith(runningMonthKey) ? effLatest : todayIso.startsWith(runningMonthKey) ? todayIso : monthStart;
  const wk = getServerClampedSatFriWeek(dailyAnchor, runningMonthKey);

  const uniqRange = (sIso: string, eIso: string) => {
    const s = new Set<number>();
    for (const c of cubes) {
      if (c.dateIso >= sIso && c.dateIso <= eIso) {
        for (const h of c.merchantHashes) s.add(h);
      }
    }
    return s.size;
  };

  const dataHealth = {
    missingCidAllDb,
    missingCidNfcr,
    missingHubCount,
    unassignedNfcrCount,
    duplicateRowsDetected,
    lastSyncDurationMs,
  };
  const periodUniqueMerchants = {
    daily: uniqRange(dailyAnchor, dailyAnchor),
    weekly: uniqRange(wk.startIso, wk.endIso),
    monthly: uniqRange(monthStart, effLatest),
  };

  return {
    monthKey: runningMonthKey,
    latestDateIso: effLatest,
    cubes,
    allDbCount: allDbMonthCount,
    nfcrCount: nfcrMonthCount,
    dataHealth,
    availableHubs: Array.from(hubSet).sort(),
    periodUniqueMerchants,
    snapshot: buildSingleMonthSnapshot({
      monthKey: runningMonthKey,
      latestDateIso: effLatest,
      cubes,
      allDbCount: allDbMonthCount,
      nfcrCount: nfcrMonthCount,
      dataHealth,
      periodUniqueMerchants,
    }),
  };
}

export async function buildSummaryFromIterators(params: {
  allCount4M: number;
  nfcrCount4M: number;
  distinctMonths: string[];
  readRunningAll: (runningMonthKey: string) => Promise<AllFcrLogRecord[]>;
  readRunningNfcr: (runningMonthKey: string) => Promise<NfcrLogRecord[]>;
  actionsMap?: Map<string, IssueActionRecord>;
  lastSyncDurationMs: number;
}): Promise<Record<string, unknown>> {
  const { allCount4M, nfcrCount4M, distinctMonths, readRunningAll, readRunningNfcr, actionsMap, lastSyncDurationMs } = params;
  const calCurrentMonth = getDhakaCurrentMonthKey();
  const sortedDistinct = [...distinctMonths].sort();
  const runningMonthKey = sortedDistinct.includes(calCurrentMonth)
    ? calCurrentMonth
    : sortedDistinct[sortedDistinct.length - 1] ?? calCurrentMonth;
  const prevMonthKey = sortedDistinct.filter((m) => m < runningMonthKey).slice(-1)[0];
  const topTwoMonths = prevMonthKey ? [runningMonthKey, prevMonthKey] : [runningMonthKey];

  const builtPayloads = [];
  for (const mk of topTwoMonths) {
    builtPayloads.push(
      await buildMonthPayloadFromIterators({
        monthKey: mk,
        readRunningAll,
        readRunningNfcr,
        actionsMap,
        lastSyncDurationMs,
      })
    );
  }

  const primary = builtPayloads[0];
  const combinedMerchantSet = new Set<number>();
  const combinedHubSet = new Set<string>(primary.availableHubs);
  for (const p of builtPayloads) {
    for (const h of p.availableHubs) combinedHubSet.add(h);
    for (const c of p.cubes) {
      for (const mh of c.merchantHashes) combinedMerchantSet.add(mh);
    }
  }

  return assembleRunningMonthSummary({
    runningMonthKey: primary.monthKey,
    latestDateIso: primary.latestDateIso,
    cubes: primary.cubes,
    distinctMonths: sortedDistinct,
    allCount4M,
    nfcrCount4M,
    allDbRunning: primary.allDbCount,
    nfcrRunning: primary.nfcrCount,
    dataHealth: primary.dataHealth,
    availableHubs: Array.from(combinedHubSet).sort(),
    periodUniqueMerchants: primary.periodUniqueMerchants,
    recentMonths: builtPayloads.map((p) => p.snapshot),
    combined2MUniqueMerchants: combinedMerchantSet.size,
  });
}

function buildResolverTicketsFromList(
  rowsInput: NfcrLogRecord[],
  params: {
    resolver: string;
    startDate?: string;
    endDate?: string;
    monthKey?: string;
    statusTab?: ResolverTicketStatusTab;
    q?: string;
    page: number;
    pageSize: number;
  },
  actionsMap?: Map<string, IssueActionRecord>
): ResolverTicketsResult {
  const cleanResolver = normalizeServerAgentName(params.resolver, 'Unassigned');
  const resolverKey = normalizeServerAgentKey(cleanResolver);
  const startDate = params.startDate ?? '';
  const endDate = params.endDate ?? '';
  const monthKey = params.monthKey ?? '';
  const statusTab: ResolverTicketStatusTab = params.statusTab ?? 'all';
  const qLow = (params.q ?? '').trim().toLowerCase();
  const nowMs = Date.now();

  const scoped: NfcrLogRecord[] = [];
  for (const rawN of rowsInput) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawN.logDate)) continue;
    if (monthKey && (rawN.monthKey !== monthKey || !rawN.logDate.startsWith(`${monthKey}-`))) continue;
    if (startDate && rawN.logDate < startDate) continue;
    if (endDate && rawN.logDate > endDate) continue;
    const ucid = (rawN.cid ?? '').trim().toUpperCase();
    const effectiveRow = actionsMap
      ? applyEffectiveNfcrAction(rawN, ucid ? actionsMap.get(ucid) : undefined, nowMs)
      : rawN;
    if (normalizeServerAgentKey(effectiveRow.issueResolver) !== resolverKey) continue;
    scoped.push(effectiveRow);
  }

  scoped.sort((a, b) => b.timestamp - a.timestamp || b.rowIndex - a.rowIndex);

  let solved = 0;
  let hold = 0;
  let inProgress = 0;
  let followUp = 0;
  let pending = 0;
  let atRisk = 0;
  let slaMet = 0;
  let lagSum = 0;
  let lagCnt = 0;
  let actLagSum = 0;
  let actLagCnt = 0;

  const enriched: Array<NfcrLogRecord & { slaBreached: boolean; _cat: 'solved' | 'hold' | 'inProgress' | 'followUp' | 'pending' }> = [];
  for (const n of scoped) {
    const canonical = n.canonicalStatus ?? normalizeCanonicalLifecycleStatus(n.status, n.issueResolver);
    const cat: 'solved' | 'hold' | 'inProgress' | 'followUp' | 'pending' =
      canonical === 'SOLVED'
        ? 'solved'
        : canonical === 'HOLD'
          ? 'hold'
          : canonical === 'FOLLOW_UP'
            ? 'followUp'
            : canonical === 'IN_PROGRESS' || canonical === 'ESCALATED'
              ? 'inProgress'
              : 'pending';
    const sla = computeServerSlaAssessment(
      {
        status: n.effectiveStatus || n.status,
        timestamp: n.timestamp,
        assignTimestamp: n.assignTimestamp,
        solveTime: n.solveTime,
        logDate: n.logDate,
      },
      nowMs
    );
    const within72h = sla.within72h;
    if (cat === 'solved') solved++;
    else if (cat === 'hold') hold++;
    else if (cat === 'followUp') followUp++;
    else if (cat === 'inProgress') inProgress++;
    else pending++;
    if (sla.slaBucket === 'AT_RISK_48_72H') atRisk++;
    if (within72h) slaMet++;
    if (n.handoffLagMinutes !== null) {
      lagSum += n.handoffLagMinutes;
      lagCnt++;
    }
    if (n.firstActionLagMinutes !== null && n.firstActionLagMinutes !== undefined) {
      actLagSum += n.firstActionLagMinutes;
      actLagCnt++;
    }
    enriched.push({
      ...n,
      slaCompliant: within72h,
      slaBucket: sla.slaBucket,
      elapsedHours: sla.elapsedHours,
      slaBreached: !within72h,
      _cat: cat,
    });
  }

  const assigned = enriched.length;
  const slaBreached = Math.max(0, assigned - slaMet);

  const filtered = enriched.filter((item) => {
    if (statusTab === 'solved' && item._cat !== 'solved') return false;
    if (statusTab === 'hold' && item._cat !== 'hold') return false;
    if (statusTab === 'pending' && item._cat !== 'pending') return false;
    if (statusTab === 'inProgress' && item._cat !== 'inProgress') return false;
    if (statusTab === 'followUp' && item._cat !== 'followUp') return false;
    if (statusTab === 'atRisk' && item.slaBucket !== 'AT_RISK_48_72H') return false;
    if (statusTab === 'slaBreached' && !item.slaBreached) return false;
    if (qLow) {
      const hay = `${item.cid} ${item.phone} ${item.merchantId} ${item.complainType} ${item.hubName} ${item.agentName}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / params.pageSize));
  const safePage = Math.min(Math.max(1, params.page), totalPages);
  const skip = (safePage - 1) * params.pageSize;
  const rows = filtered.slice(skip, skip + params.pageSize).map(({ _cat, ...rest }) => rest);

  return {
    resolver: cleanResolver,
    startDate,
    endDate,
    monthKey,
    statusTab,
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
    pageSize: params.pageSize,
    totalPages,
  };
}

export function createDiskJsonStorage(): RecordStorageBackend {
  const allFile = path.join(CACHE_DIR, 'all_fcr_logs.ndjson');
  const nfcrFile = path.join(CACHE_DIR, 'nfcr_logs.ndjson');
  const actionsFile = path.join(CACHE_DIR, 'issue_actions.json');
  const historyFile = path.join(CACHE_DIR, 'issue_status_history.json');
  const tabStateFile = path.join(CACHE_DIR, 'sync_tab_state.json');

  const readJsonMap = <T,>(filePath: string): Record<string, T> => {
    try {
      if (!fs.existsSync(filePath)) return {};
      const raw = fs.readFileSync(filePath, 'utf-8');
      return raw ? (JSON.parse(raw) as Record<string, T>) : {};
    } catch {
      return {};
    }
  };

  const readJsonArray = <T,>(filePath: string): T[] => {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  };

  const readFileRecords = <T extends { rowHash: string; timestamp: number }>(filePath: string): T[] => {
    try {
      if (!fs.existsSync(filePath)) return [];
      const content = fs.readFileSync(filePath, 'utf-8');
      if (!content.trim()) return [];
      const out: T[] = [];
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as T);
        } catch {
          // ignore
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  const writeFileRecords = <T extends { timestamp: number }>(filePath: string, list: T[]) => {
    list.sort((a, b) => b.timestamp - a.timestamp);
    fs.writeFileSync(filePath, list.map((r) => JSON.stringify(r)).join('\n'), 'utf-8');
  };

  const loadActionsMap = (): Map<string, IssueActionRecord> => {
    const raw = readJsonMap<IssueActionRecord>(actionsFile);
    const map = new Map<string, IssueActionRecord>();
    for (const [k, v] of Object.entries(raw)) {
      if (v && k) map.set(k.trim().toUpperCase(), v);
    }
    return map;
  };

  return {
    engineName: 'disk-json',
    async clearAll() {
      for (const f of [allFile, nfcrFile, tabStateFile]) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    },
    async deleteByScope({ db, monthKey, sourceTabKey, deleteWholeMonth }) {
      const target = db === 'all' ? allFile : nfcrFile;
      const existing = readFileRecords<AllFcrLogRecord | NfcrLogRecord>(target);
      const kept: Array<AllFcrLogRecord | NfcrLogRecord> = [];
      let deleted = 0;
      for (const rec of existing) {
        const matchM = rec.monthKey === monthKey;
        const matchT = Boolean(deleteWholeMonth) || !sourceTabKey || rec.sourceTabKey === sourceTabKey || !rec.sourceTabKey;
        if (matchM && matchT) deleted++;
        else kept.push(rec);
      }
      if (deleted > 0) writeFileRecords(target, kept);
      return deleted;
    },
    async pruneMonths(keepMonths) {
      const keepSet = new Set(keepMonths);
      let deleted = 0;
      for (const target of [allFile, nfcrFile]) {
        const existing = readFileRecords<AllFcrLogRecord | NfcrLogRecord>(target);
        const kept = existing.filter((r) => keepSet.has(r.monthKey));
        const rem = existing.length - kept.length;
        if (rem > 0) {
          deleted += rem;
          writeFileRecords(target, kept);
        }
      }
      return deleted;
    },
    async upsertBatch(db, records, deleteIds = []) {
      const target = db === 'all' ? allFile : nfcrFile;
      const existing = readFileRecords<AllFcrLogRecord | NfcrLogRecord>(target);
      const delSet = new Set(deleteIds);
      const map = new Map<string, AllFcrLogRecord | NfcrLogRecord>();
      for (const r of existing) {
        if (!delSet.has(r.id)) map.set(r.rowHash, r);
      }
      for (const r of records) {
        if (r && r.rowHash) {
          if (db === 'nfcr') {
            const prev = map.get(r.rowHash) as NfcrLogRecord | undefined;
            const nxt = r as NfcrLogRecord;
            if (prev?.firstActionAt && prev.firstActionAt > 0) {
              map.set(r.rowHash, { ...nxt, firstActionAt: prev.firstActionAt });
              continue;
            }
          }
          map.set(r.rowHash, r);
        }
      }
      writeFileRecords(target, Array.from(map.values()));

      if (db === 'nfcr' && records.length > 0) {
        const actionsRaw = readJsonMap<IssueActionRecord>(actionsFile);
        let actionsDirty = false;
        const histEntries: IssueStatusHistoryRecord[] = [];
        for (const rec of records as NfcrLogRecord[]) {
          if (!rec || !rec.cid) continue;
          const normCid = rec.cid.trim().toUpperCase();
          const existingAction = actionsRaw[normCid];
          if (!existingAction || !existingAction.statusOverride) continue;
          const prevCanonical = normalizeCanonicalLifecycleStatus(existingAction.statusOverride);
          const sheetCanonical = normalizeCanonicalLifecycleStatus(rec.status);
          const sheetEventTs = getSheetEventTimestamp(rec);
          if (prevCanonical !== 'SOLVED' && sheetCanonical === 'SOLVED' && sheetEventTs > (existingAction.updatedAt || 0)) {
            const prevDisplay = toDisplayLifecycleStatus(prevCanonical);
            actionsRaw[normCid] = {
              ...existingAction,
              cid: normCid,
              statusOverride: 'SOLVED',
              updatedBy: 'sheet-sync',
              updatedAt: sheetEventTs,
            };
            actionsDirty = true;
            histEntries.push({
              id: crypto.randomUUID(),
              cid: normCid,
              previousStatus: prevDisplay,
              newStatus: 'Solved',
              assignedIr: existingAction.assignedIrOverride || rec.issueResolver || 'Unassigned',
              changedBy: 'sheet-sync',
              note: 'Auto-resolved via Sheet Sync',
              followUpAt: existingAction.followUpAt ?? null,
              createdAt: Date.now(),
            });
          }
        }
        if (actionsDirty) {
          fs.writeFileSync(actionsFile, JSON.stringify(actionsRaw), 'utf-8');
        }
        if (histEntries.length > 0) {
          const prevHist = readJsonArray<IssueStatusHistoryRecord>(historyFile);
          fs.writeFileSync(historyFile, JSON.stringify([...histEntries, ...prevHist].slice(0, 10000)), 'utf-8');
        }
      }
    },
    async getCounts() {
      return {
        allCount: readFileRecords<AllFcrLogRecord>(allFile).length,
        nfcrCount: readFileRecords<NfcrLogRecord>(nfcrFile).length,
      };
    },
    async getDistinctMonths() {
      const months = new Set<string>();
      for (const r of [...readFileRecords<AllFcrLogRecord>(allFile), ...readFileRecords<NfcrLogRecord>(nfcrFile)]) {
        if (r.monthKey && /^\d{4}-\d{2}$/.test(r.monthKey)) months.add(r.monthKey);
      }
      return Array.from(months).sort();
    },
    async getSyncTabState(sourceTabKey) {
      return readJsonMap<SyncTabStateRecord>(tabStateFile)[sourceTabKey] ?? null;
    },
    async saveSyncTabState(rec) {
      const map = readJsonMap<SyncTabStateRecord>(tabStateFile);
      map[rec.sourceTabKey] = rec;
      fs.writeFileSync(tabStateFile, JSON.stringify(map), 'utf-8');
    },
    async deleteSyncTabState(params) {
      if (!params) {
        if (fs.existsSync(tabStateFile)) fs.unlinkSync(tabStateFile);
        return;
      }
      const map = readJsonMap<SyncTabStateRecord>(tabStateFile);
      if (params.sourceTabKey) delete map[params.sourceTabKey];
      else if (params.monthKey) {
        for (const k of Object.keys(map)) {
          if (k.endsWith(`::${params.monthKey}`)) delete map[k];
        }
      }
      fs.writeFileSync(tabStateFile, JSON.stringify(map), 'utf-8');
    },
    async getByCid(cid, includeAll, includeNfcr) {
      const norm = cid.trim().toUpperCase();
      const actionsMap = includeNfcr ? loadActionsMap() : new Map<string, IssueActionRecord>();
      return {
        all: includeAll ? readFileRecords<AllFcrLogRecord>(allFile).filter((r) => r.cid.toUpperCase() === norm) : [],
        nfcr: includeNfcr
          ? readFileRecords<NfcrLogRecord>(nfcrFile)
              .filter((n) => n.cid.toUpperCase() === norm)
              .map((n) => applyEffectiveNfcrAction(n, actionsMap.get(norm)))
          : [],
      };
    },
    async getByCids(cids, includeAll, includeNfcr) {
      const set = new Set(cids.map((c) => c.trim().toUpperCase()).filter(Boolean));
      if (set.size === 0) return { all: [], nfcr: [] };
      const actionsMap = includeNfcr ? loadActionsMap() : new Map<string, IssueActionRecord>();
      return {
        all: includeAll ? readFileRecords<AllFcrLogRecord>(allFile).filter((r) => set.has(r.cid.toUpperCase())) : [],
        nfcr: includeNfcr
          ? readFileRecords<NfcrLogRecord>(nfcrFile)
              .filter((n) => set.has(n.cid.toUpperCase()))
              .map((n) => applyEffectiveNfcrAction(n, actionsMap.get(n.cid.trim().toUpperCase())))
          : [],
      };
    },
    async getIssueAction(cid) {
      const norm = cid.trim().toUpperCase();
      return norm ? readJsonMap<IssueActionRecord>(actionsFile)[norm] ?? null : null;
    },
    async saveIssueAction(rec) {
      const norm = rec.cid.trim().toUpperCase();
      const map = readJsonMap<IssueActionRecord>(actionsFile);
      const saved: IssueActionRecord = {
        cid: norm,
        statusOverride: rec.statusOverride ?? '',
        assignedIrOverride: rec.assignedIrOverride ?? '',
        followUpAt: rec.followUpAt ?? null,
        actionTag: rec.actionTag ?? '',
        actionNote: rec.actionNote ?? '',
        updatedBy: rec.updatedBy ?? '',
        updatedAt: Number(rec.updatedAt) || Date.now(),
      };
      map[norm] = saved;
      fs.writeFileSync(actionsFile, JSON.stringify(map), 'utf-8');
      return saved;
    },
    async markNfcrFirstAction(cid, actionTs) {
      const norm = cid.trim().toUpperCase();
      if (!norm) return;
      const existing = readFileRecords<NfcrLogRecord>(nfcrFile);
      let changed = false;
      const updated = existing.map((rec) => {
        if (rec.cid.trim().toUpperCase() === norm && !(rec.firstActionAt && rec.firstActionAt > 0)) {
          changed = true;
          return { ...rec, firstActionAt: Math.trunc(Number(actionTs) || Date.now()) };
        }
        return rec;
      });
      if (changed) writeFileRecords(nfcrFile, updated);
    },
    async getIssueHistory(cid) {
      const norm = cid.trim().toUpperCase();
      if (!norm) return [];
      return readJsonArray<IssueStatusHistoryRecord>(historyFile)
        .filter((h) => String(h.cid ?? '').trim().toUpperCase() === norm)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 100);
    },
    async addIssueHistory(rec) {
      const norm = rec.cid.trim().toUpperCase();
      const saved: IssueStatusHistoryRecord = { ...rec, cid: norm };
      const existing = readJsonArray<IssueStatusHistoryRecord>(historyFile);
      const next = [saved, ...existing].slice(0, 10000);
      fs.writeFileSync(historyFile, JSON.stringify(next), 'utf-8');
      return saved;
    },
    async getDistinctResolvers() {
      const set = new Set<string>();
      const map = new Map<string, string>();
      for (const n of readFileRecords<NfcrLogRecord>(nfcrFile)) {
        const clean = normalizeServerDisplayName(n.issueResolver);
        if (clean && clean !== 'Unassigned') {
          const k = normalizeServerAgentKey(clean);
          if (k && !map.has(k)) map.set(k, clean);
        }
      }
      for (const a of loadActionsMap().values()) {
        const clean = normalizeServerDisplayName(a.assignedIrOverride ?? '');
        if (clean && clean !== 'Unassigned') {
          const k = normalizeServerAgentKey(clean);
          if (k && !map.has(k)) map.set(k, clean);
        }
      }
      for (const v of map.values()) set.add(v);
      return Array.from(set).sort((a, b) => a.localeCompare(b));
    },
    async getParcelRepeatStats(cid, callerPhone) {
      const normCid = cid.trim().toUpperCase();
      const digits = (callerPhone ?? '').replace(/\D/g, '');
      const cleanPhone = digits.length >= 10 ? digits.slice(-10) : digits;
      const allHits = readFileRecords<AllFcrLogRecord>(allFile)
        .filter((r) => (normCid && r.cid.trim().toUpperCase() === normCid) || (cleanPhone && r.phone.replace(/\D/g, '').includes(cleanPhone)))
        .slice(0, 50);
      const actionsMap = loadActionsMap();
      const nfcrHits = readFileRecords<NfcrLogRecord>(nfcrFile)
        .filter((n) => (normCid && n.cid.trim().toUpperCase() === normCid) || (cleanPhone && n.phone.replace(/\D/g, '').includes(cleanPhone)))
        .slice(0, 50);
      return buildRepeatStatsFromLists(normCid, callerPhone ?? '', allHits, nfcrHits, actionsMap);
    },
    async searchRecords({ tokens, mode, includeAll, includeNfcr }) {
      const toks = tokens.map((t) => t.toLowerCase());
      const actionsMap = includeNfcr ? loadActionsMap() : new Map<string, IssueActionRecord>();
      const match = (cid: string, phone: string, merchant: string, hub: string, agent: string) =>
        toks.some((t) =>
          mode === 'cid'
            ? cid.toLowerCase().includes(t)
            : mode === 'phone'
              ? phone.toLowerCase().includes(t)
              : mode === 'merchant'
                ? merchant.toLowerCase().includes(t)
                : mode === 'hub'
                  ? hub.toLowerCase().includes(t)
                  : mode === 'agent'
                    ? agent.toLowerCase().includes(t)
                    : cid.toLowerCase().includes(t) ||
                      phone.toLowerCase().includes(t) ||
                      merchant.toLowerCase().includes(t) ||
                      hub.toLowerCase().includes(t) ||
                      agent.toLowerCase().includes(t)
        );
      return {
        all: includeAll
          ? readFileRecords<AllFcrLogRecord>(allFile).filter((r) => match(r.cid, r.phone, r.merchantId, r.hubName, r.agentName)).slice(0, 50)
          : [],
        nfcr: includeNfcr
          ? readFileRecords<NfcrLogRecord>(nfcrFile)
              .map((n) => applyEffectiveNfcrAction(n, actionsMap.get(n.cid.trim().toUpperCase())))
              .filter((n) => match(n.cid, n.phone, n.merchantId, n.hubName, `${n.agentName} ${n.issueResolver}`))
              .slice(0, 50)
          : [],
      };
    },
    async getPage({ db, page, pageSize, monthKey, dateIso, startDate, endDate, hub, status, agent, resolver, qFilter }) {
      const qLow = qFilter.toLowerCase();
      const normAgentTarget = agent ? normalizeServerAgentKey(agent) : '';
      const normResolverTarget = resolver && db === 'nfcr' ? normalizeServerAgentKey(resolver) : '';
      const actionsMap = db === 'nfcr' ? loadActionsMap() : new Map<string, IssueActionRecord>();
      const rawList =
        db === 'all'
          ? readFileRecords<AllFcrLogRecord>(allFile)
          : readFileRecords<NfcrLogRecord>(nfcrFile).map((n) => applyEffectiveNfcrAction(n, actionsMap.get(n.cid.trim().toUpperCase())));

      const wantAtRisk = status === 'AT_RISK_48_72H' || status === 'At Risk';
      const statusTargetCanonical = status && !wantAtRisk && db === 'nfcr' ? normalizeCanonicalLifecycleStatus(status) : null;

      const filtered = rawList.filter((item) => {
        if (monthKey && item.monthKey !== monthKey) return false;
        if (startDate && item.logDate < startDate) return false;
        if (endDate && item.logDate > endDate) return false;
        if (!startDate && !endDate && dateIso && item.logDate !== dateIso) return false;
        if (hub && item.hubName !== hub) return false;
        if (normAgentTarget && normalizeServerAgentKey(item.agentName) !== normAgentTarget) {
          return false;
        }
        if (normResolverTarget && normalizeServerAgentKey((item as NfcrLogRecord).issueResolver) !== normResolverTarget) {
          return false;
        }
        if (status) {
          if (db === 'all') {
            const r = item as AllFcrLogRecord;
            if (status === 'Escalated' && !r.nfcrEscalated) return false;
            if (status === 'FCR' && r.nfcrEscalated) return false;
          } else {
            const nf = item as NfcrLogRecord;
            if (wantAtRisk) {
              if (nf.slaBucket !== 'AT_RISK_48_72H') return false;
            } else if (statusTargetCanonical) {
              const effCan = nf.canonicalStatus ?? normalizeCanonicalLifecycleStatus(nf.effectiveStatus ?? nf.status);
              if (effCan !== statusTargetCanonical) return false;
            }
          }
        }
        if (qLow) {
          const hay =
            db === 'all'
              ? `${item.cid} ${item.merchantId} ${item.phone} ${item.agentName} ${item.hubName}`
              : `${item.cid} ${item.merchantId} ${item.phone} ${item.agentName} ${(item as NfcrLogRecord).issueResolver} ${item.hubName}`;
          if (!hay.toLowerCase().includes(qLow)) return false;
        }
        return true;
      });
      const skip = (page - 1) * pageSize;
      return { rows: filtered.slice(skip, skip + pageSize), totalFiltered: filtered.length };
    },
    async getResolverTickets(params) {
      return buildResolverTicketsFromList(readFileRecords<NfcrLogRecord>(nfcrFile), params, loadActionsMap());
    },
    async exportRecordsSlice(db, offset, limit) {
      const list = db === 'all' ? readFileRecords<AllFcrLogRecord>(allFile) : readFileRecords<NfcrLogRecord>(nfcrFile);
      return list.slice(offset, offset + limit);
    },
    async buildRunningMonthSummary(lastSyncDurationMs = 0) {
      const [counts, distinctMonths] = await Promise.all([this.getCounts(), this.getDistinctMonths()]);
      const actionsMap = loadActionsMap();
      return buildSummaryFromIterators({
        allCount4M: counts.allCount,
        nfcrCount4M: counts.nfcrCount,
        distinctMonths,
        readRunningAll: async (mk) => readFileRecords<AllFcrLogRecord>(allFile).filter((r) => r.monthKey === mk),
        readRunningNfcr: async (mk) => readFileRecords<NfcrLogRecord>(nfcrFile).filter((r) => r.monthKey === mk),
        actionsMap,
        lastSyncDurationMs,
      });
    },
  };
}

export function createSqliteStorage(DatabaseSyncCtor: new (filePath: string) => SqliteDatabase): RecordStorageBackend {
  const db = new DatabaseSyncCtor(SQLITE_DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -16000;
    DROP TABLE IF EXISTS all_db;
    DROP TABLE IF EXISTS nfcr_db;
    CREATE TABLE IF NOT EXISTS all_fcr_logs (
      id TEXT PRIMARY KEY,
      row_hash TEXT UNIQUE NOT NULL,
      month_key TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      log_date TEXT NOT NULL,
      ts INTEGER NOT NULL,
      cid TEXT NOT NULL,
      merchant_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      hub_name TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      nfcr_escalated INTEGER NOT NULL,
      source_tab_key TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fcr_cid ON all_fcr_logs(cid);
    CREATE INDEX IF NOT EXISTS idx_fcr_cid_upper ON all_fcr_logs(UPPER(cid));
    CREATE INDEX IF NOT EXISTS idx_fcr_phone ON all_fcr_logs(phone);
    CREATE INDEX IF NOT EXISTS idx_fcr_merchant ON all_fcr_logs(merchant_id);
    CREATE INDEX IF NOT EXISTS idx_fcr_agent ON all_fcr_logs(agent_name);
    CREATE INDEX IF NOT EXISTS idx_fcr_hub ON all_fcr_logs(hub_name);
    CREATE INDEX IF NOT EXISTS idx_fcr_month ON all_fcr_logs(month_key);
    CREATE INDEX IF NOT EXISTS idx_fcr_date ON all_fcr_logs(log_date);
    CREATE INDEX IF NOT EXISTS idx_fcr_ts ON all_fcr_logs(ts DESC);

    CREATE TABLE IF NOT EXISTS nfcr_logs (
      id TEXT PRIMARY KEY,
      row_hash TEXT UNIQUE NOT NULL,
      month_key TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      log_date TEXT NOT NULL,
      ts INTEGER NOT NULL,
      cid TEXT NOT NULL,
      merchant_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      hub_name TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      issue_resolver TEXT NOT NULL,
      status TEXT NOT NULL,
      source_tab_key TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nfcr_cid ON nfcr_logs(cid);
    CREATE INDEX IF NOT EXISTS idx_nfcr_cid_upper ON nfcr_logs(UPPER(cid));
    CREATE INDEX IF NOT EXISTS idx_nfcr_phone ON nfcr_logs(phone);
    CREATE INDEX IF NOT EXISTS idx_nfcr_merchant ON nfcr_logs(merchant_id);
    CREATE INDEX IF NOT EXISTS idx_nfcr_agent ON nfcr_logs(agent_name);
    CREATE INDEX IF NOT EXISTS idx_nfcr_resolver ON nfcr_logs(issue_resolver);
    CREATE INDEX IF NOT EXISTS idx_nfcr_hub ON nfcr_logs(hub_name);
    CREATE INDEX IF NOT EXISTS idx_nfcr_month ON nfcr_logs(month_key);
    CREATE INDEX IF NOT EXISTS idx_nfcr_date ON nfcr_logs(log_date);
    CREATE INDEX IF NOT EXISTS idx_nfcr_ts ON nfcr_logs(ts DESC);

    CREATE TABLE IF NOT EXISTS sync_tab_state (
      source_tab_key TEXT PRIMARY KEY,
      last_synced_row INTEGER NOT NULL DEFAULT 1,
      total_rows INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      tail_hash TEXT NOT NULL DEFAULT '',
      last_checked_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS issue_actions (
      cid TEXT PRIMARY KEY,
      status_override TEXT NOT NULL DEFAULT '',
      assigned_ir_override TEXT NOT NULL DEFAULT '',
      follow_up_at INTEGER,
      actionTag TEXT NOT NULL DEFAULT '',
      actionNote TEXT NOT NULL DEFAULT '',
      updatedBy TEXT NOT NULL DEFAULT '',
      updatedAt INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS issue_status_history (
      id TEXT PRIMARY KEY,
      cid TEXT NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL DEFAULT '',
      assigned_ir TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      follow_up_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hist_cid_created ON issue_status_history(UPPER(cid), created_at DESC);

    CREATE TABLE IF NOT EXISTS ops_meta (
      id TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  const migrations = [
    `ALTER TABLE sync_tab_state ADD COLUMN tail_hash TEXT NOT NULL DEFAULT '';`,
    `ALTER TABLE sync_tab_state ADD COLUMN last_checked_at INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE issue_actions ADD COLUMN status_override TEXT NOT NULL DEFAULT '';`,
    `ALTER TABLE issue_actions ADD COLUMN assigned_ir_override TEXT NOT NULL DEFAULT '';`,
    `ALTER TABLE issue_actions ADD COLUMN follow_up_at INTEGER;`,
  ];
  for (const sql of migrations) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }
  try {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_issue_actions_followup ON issue_actions(follow_up_at);`);
  } catch {
    // ignore
  }
  try {
    const dirtyRows = db
      .prepare(
        `SELECT id, status, payload FROM nfcr_logs
         WHERE status NOT IN ('Pending', 'In Progress', 'Hold', 'Follow-up', 'Escalated', 'Solved', 'Unassigned')`
      )
      .all();
    if (dirtyRows.length > 0) {
      const updNfcr = db.prepare(`UPDATE nfcr_logs SET status = ?, payload = ? WHERE id = ?`);
      db.exec('BEGIN');
      try {
        for (const r of dirtyRows) {
          const id = String(r.id);
          const normStatus = normalizeServerStatus(String(r.status ?? ''));
          let payloadStr = String(r.payload ?? '');
          try {
            const parsed = JSON.parse(payloadStr) as NfcrLogRecord;
            parsed.status = normStatus;
            parsed.currentStatus = normStatus;
            payloadStr = JSON.stringify(parsed);
          } catch {
            // keep payloadStr
          }
          updNfcr.run(normStatus, payloadStr, id);
        }
        db.exec('COMMIT');
      } catch (normErr) {
        db.exec('ROLLBACK');
        throw normErr;
      }
    }
  } catch {
    // ignore startup normalization errors
  }

  const rowToIssueAction = (row: Record<string, unknown>): IssueActionRecord => ({
    cid: String(row.cid ?? '').trim().toUpperCase(),
    statusOverride: String(row.status_override ?? '') as CanonicalLifecycleStatus | '',
    assignedIrOverride: String(row.assigned_ir_override ?? ''),
    followUpAt: row.follow_up_at !== null && row.follow_up_at !== undefined && Number(row.follow_up_at) > 0 ? Number(row.follow_up_at) : null,
    actionTag: String(row.actionTag ?? ''),
    actionNote: String(row.actionNote ?? ''),
    updatedBy: String(row.updatedBy ?? ''),
    updatedAt: Number(row.updatedAt) || 0,
  });

  const loadSqliteActionsMap = (): Map<string, IssueActionRecord> => {
    const map = new Map<string, IssueActionRecord>();
    const rows = db
      .prepare('SELECT cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt FROM issue_actions')
      .all();
    for (const row of rows) {
      const rec = rowToIssueAction(row);
      if (rec.cid) map.set(rec.cid, rec);
    }
    return map;
  };

  const insertAllStmt = db.prepare(`
    INSERT INTO all_fcr_logs
      (id, row_hash, month_key, row_index, log_date, ts, cid, merchant_id, phone, hub_name, agent_name, nfcr_escalated, source_tab_key, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(row_hash) DO UPDATE SET
      month_key=excluded.month_key, row_index=excluded.row_index, log_date=excluded.log_date, ts=excluded.ts,
      cid=excluded.cid, merchant_id=excluded.merchant_id, phone=excluded.phone, hub_name=excluded.hub_name,
      agent_name=excluded.agent_name, nfcr_escalated=excluded.nfcr_escalated, source_tab_key=excluded.source_tab_key, payload=excluded.payload
  `);
  const insertNfcrStmt = db.prepare(`
    INSERT INTO nfcr_logs
      (id, row_hash, month_key, row_index, log_date, ts, cid, merchant_id, phone, hub_name, agent_name, issue_resolver, status, source_tab_key, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(row_hash) DO UPDATE SET
      month_key=excluded.month_key, row_index=excluded.row_index, log_date=excluded.log_date, ts=excluded.ts,
      cid=excluded.cid, merchant_id=excluded.merchant_id, phone=excluded.phone, hub_name=excluded.hub_name,
      agent_name=excluded.agent_name, issue_resolver=excluded.issue_resolver, status=excluded.status,
      source_tab_key=excluded.source_tab_key, payload=excluded.payload
  `);
  const selectActionStmt = db.prepare(
    'SELECT cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt FROM issue_actions WHERE cid = ?'
  );
  const updateAutoSolvedStmt = db.prepare(
    `UPDATE issue_actions SET status_override = 'SOLVED', updatedBy = 'sheet-sync', updatedAt = ? WHERE cid = ?`
  );
  const insertHistStmt = db.prepare(`
    INSERT INTO issue_status_history (id, cid, previous_status, new_status, assigned_ir, changed_by, note, follow_up_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  return {
    engineName: 'node:sqlite',
    async clearAll() {
      db.exec('DELETE FROM all_fcr_logs; DELETE FROM nfcr_logs; DELETE FROM sync_tab_state;');
    },
    async deleteByScope({ db: targetDb, monthKey, sourceTabKey, deleteWholeMonth }) {
      const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';
      if (deleteWholeMonth || !sourceTabKey) {
        return Number(db.prepare(`DELETE FROM ${table} WHERE month_key = ?`).run(monthKey)?.changes ?? 0);
      }
      return Number(
        db
          .prepare(`DELETE FROM ${table} WHERE month_key = ? AND (source_tab_key = ? OR source_tab_key = '')`)
          .run(monthKey, sourceTabKey)?.changes ?? 0
      );
    },
    async pruneMonths(keepMonths) {
      if (keepMonths.length === 0) return 0;
      const ph = keepMonths.map(() => '?').join(', ');
      const d1 = db.prepare(`DELETE FROM all_fcr_logs WHERE month_key NOT IN (${ph})`).run(...keepMonths);
      const d2 = db.prepare(`DELETE FROM nfcr_logs WHERE month_key NOT IN (${ph})`).run(...keepMonths);
      return Number(d1?.changes ?? 0) + Number(d2?.changes ?? 0);
    },
    async upsertBatch(targetDb, records, deleteIds = []) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';
        const delStmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
        for (const id of deleteIds) delStmt.run(id);
        for (const rec of records) {
          if (!rec || !rec.rowHash) continue;
          if (targetDb === 'all') {
            const r = rec as AllFcrLogRecord;
            insertAllStmt.run(
              r.id, r.rowHash, r.monthKey, r.rowIndex, r.logDate, r.timestamp, r.cid, r.merchantId,
              r.phone, r.hubName, r.agentName, r.nfcrEscalated ? 1 : 0, r.sourceTabKey, JSON.stringify(r)
            );
          } else {
            const n = rec as NfcrLogRecord;
            const prevRow = db.prepare('SELECT payload FROM nfcr_logs WHERE row_hash = ?').get(n.rowHash);
            let mergedNfcr = n;
            if (prevRow?.payload) {
              try {
                const prevParsed = JSON.parse(String(prevRow.payload)) as NfcrLogRecord;
                if (prevParsed.firstActionAt && prevParsed.firstActionAt > 0) {
                  mergedNfcr = { ...n, firstActionAt: prevParsed.firstActionAt };
                }
              } catch {
                // ignore parse error
              }
            }
            insertNfcrStmt.run(
              mergedNfcr.id, mergedNfcr.rowHash, mergedNfcr.monthKey, mergedNfcr.rowIndex, mergedNfcr.logDate, mergedNfcr.timestamp, mergedNfcr.cid, mergedNfcr.merchantId,
              mergedNfcr.phone, mergedNfcr.hubName, mergedNfcr.agentName, mergedNfcr.issueResolver, mergedNfcr.status, mergedNfcr.sourceTabKey, JSON.stringify(mergedNfcr)
            );
            const normCid = n.cid.trim().toUpperCase();
            if (normCid && normalizeCanonicalLifecycleStatus(n.status) === 'SOLVED') {
              const existingRow = selectActionStmt.get(normCid);
              if (existingRow) {
                const existingAction = rowToIssueAction(existingRow);
                const prevCan = existingAction.statusOverride
                  ? normalizeCanonicalLifecycleStatus(existingAction.statusOverride)
                  : null;
                const sheetEventTs = getSheetEventTimestamp(n);
                if (prevCan && prevCan !== 'SOLVED' && sheetEventTs > (existingAction.updatedAt || 0)) {
                  updateAutoSolvedStmt.run(sheetEventTs, normCid);
                  insertHistStmt.run(
                    crypto.randomUUID(),
                    normCid,
                    toDisplayLifecycleStatus(prevCan),
                    'Solved',
                    existingAction.assignedIrOverride || n.issueResolver || 'Unassigned',
                    'sheet-sync',
                    'Auto-resolved via Sheet Sync',
                    existingAction.followUpAt ?? null,
                    Date.now()
                  );
                }
              }
            }
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async getCounts() {
      return {
        allCount: Number(db.prepare('SELECT COUNT(*) AS cnt FROM all_fcr_logs').get()?.cnt ?? 0),
        nfcrCount: Number(db.prepare('SELECT COUNT(*) AS cnt FROM nfcr_logs').get()?.cnt ?? 0),
      };
    },
    async getDistinctMonths() {
      const months = new Set<string>();
      for (const t of ['all_fcr_logs', 'nfcr_logs']) {
        for (const row of db.prepare(`SELECT DISTINCT month_key FROM ${t}`).all()) {
          const mk = String(row.month_key ?? '');
          if (/^\d{4}-\d{2}$/.test(mk)) months.add(mk);
        }
      }
      return Array.from(months).sort();
    },
    async getSyncTabState(sourceTabKey) {
      const row = db
        .prepare('SELECT source_tab_key, last_synced_row, total_rows, updated_at, tail_hash, last_checked_at FROM sync_tab_state WHERE source_tab_key = ?')
        .get(sourceTabKey);
      if (!row) return null;
      return {
        sourceTabKey: String(row.source_tab_key),
        lastSyncedRow: Number(row.last_synced_row) || 1,
        totalRows: Number(row.total_rows) || 0,
        updatedAt: Number(row.updated_at) || 0,
        tailHash: row.tail_hash ? String(row.tail_hash) : '',
        lastCheckedAt: Number(row.last_checked_at) || 0,
      };
    },
    async saveSyncTabState(rec) {
      db.prepare(
        `INSERT OR REPLACE INTO sync_tab_state (source_tab_key, last_synced_row, total_rows, updated_at, tail_hash, last_checked_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        rec.sourceTabKey,
        rec.lastSyncedRow,
        rec.totalRows,
        rec.updatedAt,
        rec.tailHash ?? '',
        rec.lastCheckedAt ?? rec.updatedAt ?? Date.now()
      );
    },
    async deleteSyncTabState(params) {
      if (!params) db.exec('DELETE FROM sync_tab_state');
      else if (params.sourceTabKey) db.prepare('DELETE FROM sync_tab_state WHERE source_tab_key = ?').run(params.sourceTabKey);
      else if (params.monthKey) db.prepare('DELETE FROM sync_tab_state WHERE source_tab_key LIKE ?').run(`%::${params.monthKey}`);
    },
    async getByCid(cid, includeAll, includeNfcr) {
      const norm = cid.trim().toUpperCase();
      const action = includeNfcr && norm ? await this.getIssueAction(norm) : null;
      return {
        all: includeAll
          ? (db.prepare('SELECT payload FROM all_fcr_logs WHERE UPPER(cid) = ? ORDER BY ts DESC').all(norm).map((r) => JSON.parse(String(r.payload))) as AllFcrLogRecord[])
          : [],
        nfcr: includeNfcr
          ? (db
              .prepare('SELECT payload FROM nfcr_logs WHERE UPPER(cid) = ? ORDER BY ts DESC')
              .all(norm)
              .map((r) => applyEffectiveNfcrAction(JSON.parse(String(r.payload)) as NfcrLogRecord, action)))
          : [],
      };
    },
    async getByCids(cids, includeAll, includeNfcr) {
      const clean = Array.from(new Set(cids.map((c) => c.trim().toUpperCase()).filter(Boolean))).slice(0, 100);
      if (clean.length === 0) return { all: [], nfcr: [] };
      const ph = clean.map(() => '?').join(', ');
      const actionsMap = new Map<string, IssueActionRecord>();
      if (includeNfcr) {
        const aRows = db
          .prepare(`SELECT cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt FROM issue_actions WHERE cid IN (${ph})`)
          .all(...clean);
        for (const row of aRows) {
          const rec = rowToIssueAction(row);
          if (rec.cid) actionsMap.set(rec.cid, rec);
        }
      }
      return {
        all: includeAll
          ? (db.prepare(`SELECT payload FROM all_fcr_logs WHERE UPPER(cid) IN (${ph}) ORDER BY ts DESC LIMIT 400`).all(...clean).map((r) => JSON.parse(String(r.payload))) as AllFcrLogRecord[])
          : [],
        nfcr: includeNfcr
          ? (db
              .prepare(`SELECT payload FROM nfcr_logs WHERE UPPER(cid) IN (${ph}) ORDER BY ts DESC LIMIT 400`)
              .all(...clean)
              .map((r) => {
                const parsed = JSON.parse(String(r.payload)) as NfcrLogRecord;
                return applyEffectiveNfcrAction(parsed, actionsMap.get(parsed.cid.trim().toUpperCase()));
              }))
          : [],
      };
    },
    async searchRecords({ tokens, mode, includeAll, includeNfcr }) {
      const buildWhere = (table: 'all_fcr_logs' | 'nfcr_logs') => {
        const orClauses: string[] = [];
        const params: unknown[] = [];
        for (const tok of tokens) {
          const like = `%${tok}%`;
          if (mode === 'cid') {
            orClauses.push('cid LIKE ?');
            params.push(like);
          } else if (mode === 'phone') {
            orClauses.push('phone LIKE ?');
            params.push(like);
          } else if (mode === 'merchant') {
            orClauses.push('merchant_id LIKE ?');
            params.push(like);
          } else if (mode === 'hub') {
            orClauses.push('hub_name LIKE ?');
            params.push(like);
          } else if (mode === 'agent') {
            if (table === 'all_fcr_logs') {
              orClauses.push('agent_name LIKE ?');
              params.push(like);
            } else {
              orClauses.push('(agent_name LIKE ? OR issue_resolver LIKE ? OR UPPER(cid) IN (SELECT cid FROM issue_actions WHERE assigned_ir_override LIKE ?))');
              params.push(like, like, like);
            }
          } else if (table === 'all_fcr_logs') {
            orClauses.push('(cid LIKE ? OR phone LIKE ? OR merchant_id LIKE ? OR hub_name LIKE ? OR agent_name LIKE ?)');
            params.push(like, like, like, like, like);
          } else {
            orClauses.push('(cid LIKE ? OR phone LIKE ? OR merchant_id LIKE ? OR hub_name LIKE ? OR agent_name LIKE ? OR issue_resolver LIKE ?)');
            params.push(like, like, like, like, like, like);
          }
        }
        return { sql: orClauses.join(' OR '), params };
      };
      const allHits =
        includeAll && tokens.length > 0
          ? (() => {
              const w = buildWhere('all_fcr_logs');
              return db.prepare(`SELECT payload FROM all_fcr_logs WHERE ${w.sql} ORDER BY ts DESC LIMIT 50`).all(...w.params).map((r) => JSON.parse(String(r.payload))) as AllFcrLogRecord[];
            })()
          : [];
      let nfcrHits: NfcrLogRecord[] = [];
      if (includeNfcr && tokens.length > 0) {
        const w = buildWhere('nfcr_logs');
        const rawHits = db
          .prepare(`SELECT payload FROM nfcr_logs WHERE ${w.sql} ORDER BY ts DESC LIMIT 50`)
          .all(...w.params)
          .map((r) => JSON.parse(String(r.payload)) as NfcrLogRecord);
        const cids = Array.from(new Set(rawHits.map((n) => n.cid.trim().toUpperCase()).filter(Boolean)));
        const actionsMap = new Map<string, IssueActionRecord>();
        if (cids.length > 0) {
          const ph = cids.map(() => '?').join(', ');
          const aRows = db
            .prepare(`SELECT cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt FROM issue_actions WHERE cid IN (${ph})`)
            .all(...cids);
          for (const row of aRows) {
            const rec = rowToIssueAction(row);
            if (rec.cid) actionsMap.set(rec.cid, rec);
          }
        }
        nfcrHits = rawHits.map((n) => applyEffectiveNfcrAction(n, actionsMap.get(n.cid.trim().toUpperCase())));
      }
      return { all: allHits, nfcr: nfcrHits };
    },
    async getPage({ db: targetDb, page, pageSize, monthKey, dateIso, startDate, endDate, hub, status, agent, resolver, qFilter }) {
      const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';
      const alias = targetDb === 'all' ? 'all_fcr_logs' : 'n';
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (monthKey) {
        clauses.push(`${alias}.month_key = ? AND ${alias}.log_date LIKE ?`);
        params.push(monthKey, `${monthKey}-%`);
      }
      if (startDate && endDate) {
        clauses.push(`${alias}.log_date BETWEEN ? AND ?`);
        params.push(startDate, endDate);
      } else if (startDate) {
        clauses.push(`${alias}.log_date >= ?`);
        params.push(startDate);
      } else if (endDate) {
        clauses.push(`${alias}.log_date <= ?`);
        params.push(endDate);
      } else if (dateIso) {
        clauses.push(`${alias}.log_date = ?`);
        params.push(dateIso);
      }
      if (hub) {
        clauses.push(`${alias}.hub_name = ?`);
        params.push(hub);
      }
      if (status && targetDb === 'all') {
        clauses.push('nfcr_escalated = ?');
        params.push(status === 'Escalated' ? 1 : 0);
      }
      if (qFilter) {
        const like = `%${qFilter}%`;
        if (targetDb === 'all') {
          clauses.push('(cid LIKE ? OR merchant_id LIKE ? OR phone LIKE ? OR agent_name LIKE ? OR hub_name LIKE ?)');
          params.push(like, like, like, like, like);
        } else {
          clauses.push('(n.cid LIKE ? OR n.merchant_id LIKE ? OR n.phone LIKE ? OR n.agent_name LIKE ? OR n.issue_resolver LIKE ? OR ia.assigned_ir_override LIKE ? OR n.hub_name LIKE ?)');
          params.push(like, like, like, like, like, like, like);
        }
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const skip = (page - 1) * pageSize;

      if (targetDb === 'all') {
        if (agent) {
          const targetAgKey = normalizeServerAgentKey(agent);
          const allMatching = db
            .prepare(`SELECT payload FROM all_fcr_logs ${whereSql} ORDER BY ts DESC, row_index DESC`)
            .all(...params)
            .map((r) => JSON.parse(String(r.payload)) as AllFcrLogRecord)
            .filter((item) => normalizeServerAgentKey(item.agentName) === targetAgKey);
          return { rows: allMatching.slice(skip, skip + pageSize), totalFiltered: allMatching.length };
        }
        const totalFiltered = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM all_fcr_logs ${whereSql}`).get(...params)?.cnt ?? 0);
        const rows = db
          .prepare(`SELECT payload FROM all_fcr_logs ${whereSql} ORDER BY ts DESC, row_index DESC LIMIT ? OFFSET ?`)
          .all(...params, pageSize, skip)
          .map((r) => JSON.parse(String(r.payload))) as AllFcrLogRecord[];
        return { rows, totalFiltered };
      }

      // NFCR page: enrich with issue_actions
      const actionsMap = loadSqliteActionsMap();
      const wantAtRisk = status === 'AT_RISK_48_72H' || status === 'At Risk';
      const statusTargetCanonical = status && !wantAtRisk ? normalizeCanonicalLifecycleStatus(status) : null;
      const needsJsFilter = Boolean(agent || resolver || status);

      if (needsJsFilter) {
        const targetAgKey = agent ? normalizeServerAgentKey(agent) : '';
        const targetResKey = resolver ? normalizeServerAgentKey(resolver) : '';
        const matching = db
          .prepare(
            `SELECT n.payload FROM nfcr_logs n LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid ${whereSql} ORDER BY n.ts DESC, n.row_index DESC`
          )
          .all(...params)
          .map((r) => {
            const parsed = JSON.parse(String(r.payload)) as NfcrLogRecord;
            return applyEffectiveNfcrAction(parsed, actionsMap.get(parsed.cid.trim().toUpperCase()));
          })
          .filter((item) => {
            if (targetAgKey && normalizeServerAgentKey(item.agentName) !== targetAgKey) return false;
            if (targetResKey && normalizeServerAgentKey(item.issueResolver) !== targetResKey) return false;
            if (wantAtRisk && item.slaBucket !== 'AT_RISK_48_72H') return false;
            if (statusTargetCanonical) {
              const effCan = item.canonicalStatus ?? normalizeCanonicalLifecycleStatus(item.effectiveStatus ?? item.status);
              if (effCan !== statusTargetCanonical) return false;
            }
            return true;
          });
        return { rows: matching.slice(skip, skip + pageSize), totalFiltered: matching.length };
      }

      const totalFiltered = Number(
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM nfcr_logs n LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid ${whereSql}`)
          .get(...params)?.cnt ?? 0
      );
      const rows = db
        .prepare(
          `SELECT n.payload FROM nfcr_logs n LEFT JOIN issue_actions ia ON UPPER(n.cid) = ia.cid ${whereSql} ORDER BY n.ts DESC, n.row_index DESC LIMIT ? OFFSET ?`
        )
        .all(...params, pageSize, skip)
        .map((r) => {
          const parsed = JSON.parse(String(r.payload)) as NfcrLogRecord;
          return applyEffectiveNfcrAction(parsed, actionsMap.get(parsed.cid.trim().toUpperCase()));
        });
      return { rows, totalFiltered };
    },
    async getResolverTickets(params) {
      const clauses: string[] = [];
      const sqlParams: unknown[] = [];
      if (params.monthKey) {
        clauses.push('month_key = ? AND log_date LIKE ?');
        sqlParams.push(params.monthKey, `${params.monthKey}-%`);
      }
      if (params.startDate && params.endDate) {
        clauses.push('log_date BETWEEN ? AND ?');
        sqlParams.push(params.startDate, params.endDate);
      } else if (params.startDate) {
        clauses.push('log_date >= ?');
        sqlParams.push(params.startDate);
      } else if (params.endDate) {
        clauses.push('log_date <= ?');
        sqlParams.push(params.endDate);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT payload FROM nfcr_logs ${whereSql} ORDER BY ts DESC, row_index DESC`)
        .all(...sqlParams)
        .map((r) => JSON.parse(String(r.payload)) as NfcrLogRecord);
      return buildResolverTicketsFromList(rows, params, loadSqliteActionsMap());
    },
    async exportRecordsSlice(targetDb, offset, limit) {
      const table = targetDb === 'all' ? 'all_fcr_logs' : 'nfcr_logs';
      return db
        .prepare(`SELECT payload FROM ${table} ORDER BY month_key DESC, ts DESC, id ASC LIMIT ? OFFSET ?`)
        .all(limit, offset)
        .map((r) => JSON.parse(String(r.payload))) as Array<AllFcrLogRecord | NfcrLogRecord>;
    },
    async getIssueAction(cid) {
      const norm = cid.trim().toUpperCase();
      if (!norm) return null;
      const row = selectActionStmt.get(norm);
      return row ? rowToIssueAction(row) : null;
    },
    async saveIssueAction(rec) {
      const norm = rec.cid.trim().toUpperCase();
      const saved: IssueActionRecord = {
        cid: norm,
        statusOverride: rec.statusOverride ?? '',
        assignedIrOverride: rec.assignedIrOverride ?? '',
        followUpAt: rec.followUpAt ?? null,
        actionTag: rec.actionTag ?? '',
        actionNote: rec.actionNote ?? '',
        updatedBy: rec.updatedBy ?? '',
        updatedAt: Number(rec.updatedAt) || Date.now(),
      };
      db.prepare(
        `INSERT OR REPLACE INTO issue_actions (cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        saved.cid,
        saved.statusOverride ?? '',
        saved.assignedIrOverride ?? '',
        saved.followUpAt ?? null,
        saved.actionTag,
        saved.actionNote,
        saved.updatedBy,
        saved.updatedAt
      );
      return saved;
    },
    async markNfcrFirstAction(cid, actionTs) {
      const norm = cid.trim().toUpperCase();
      if (!norm) return;
      const rows = db.prepare('SELECT id, payload FROM nfcr_logs WHERE UPPER(cid) = ?').all(norm);
      const upd = db.prepare('UPDATE nfcr_logs SET payload = ? WHERE id = ?');
      const stamp = Math.trunc(Number(actionTs) || Date.now());
      for (const r of rows) {
        try {
          const parsed = JSON.parse(String(r.payload)) as NfcrLogRecord;
          if (!(parsed.firstActionAt && parsed.firstActionAt > 0)) {
            parsed.firstActionAt = stamp;
            upd.run(JSON.stringify(parsed), String(r.id));
          }
        } catch {
          // ignore
        }
      }
    },
    async getIssueHistory(cid) {
      const norm = cid.trim().toUpperCase();
      if (!norm) return [];
      const rows = db
        .prepare(
          `SELECT id, cid, previous_status, new_status, assigned_ir, changed_by, note, follow_up_at, created_at
           FROM issue_status_history WHERE UPPER(cid) = ? ORDER BY created_at DESC LIMIT 100`
        )
        .all(norm);
      return rows.map((row) => ({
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
      const norm = rec.cid.trim().toUpperCase();
      const saved: IssueStatusHistoryRecord = { ...rec, cid: norm };
      insertHistStmt.run(
        saved.id,
        saved.cid,
        saved.previousStatus,
        saved.newStatus,
        saved.assignedIr,
        saved.changedBy,
        saved.note,
        saved.followUpAt ?? null,
        saved.createdAt
      );
      return saved;
    },
    async getDistinctResolvers() {
      const map = new Map<string, string>();
      for (const row of db.prepare(`SELECT DISTINCT issue_resolver AS r FROM nfcr_logs WHERE issue_resolver != ''`).all()) {
        const clean = normalizeServerDisplayName(String(row.r ?? ''));
        if (clean && clean !== 'Unassigned') {
          const k = normalizeServerAgentKey(clean);
          if (k && !map.has(k)) map.set(k, clean);
        }
      }
      for (const row of db.prepare(`SELECT DISTINCT assigned_ir_override AS r FROM issue_actions WHERE assigned_ir_override != ''`).all()) {
        const clean = normalizeServerDisplayName(String(row.r ?? ''));
        if (clean && clean !== 'Unassigned') {
          const k = normalizeServerAgentKey(clean);
          if (k && !map.has(k)) map.set(k, clean);
        }
      }
      return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    },
    async getParcelRepeatStats(cid, callerPhone) {
      const normCid = cid.trim().toUpperCase();
      const digits = (callerPhone ?? '').replace(/\D/g, '');
      const cleanPhone = digits.length >= 10 ? digits.slice(-10) : digits;
      const allClauses: string[] = [];
      const allParams: unknown[] = [];
      if (normCid) {
        allClauses.push('UPPER(cid) = ?');
        allParams.push(normCid);
      }
      if (cleanPhone) {
        allClauses.push('phone LIKE ?');
        allParams.push(`%${cleanPhone}%`);
      }
      if (allClauses.length === 0) return buildRepeatStatsFromLists(normCid, callerPhone ?? '', [], [], new Map());

      const whereSql = allClauses.join(' OR ');
      const allHits = db
        .prepare(`SELECT payload FROM all_fcr_logs WHERE ${whereSql} ORDER BY ts DESC LIMIT 50`)
        .all(...allParams)
        .map((r) => JSON.parse(String(r.payload)) as AllFcrLogRecord);

      const rawNfcrHits = db
        .prepare(`SELECT payload FROM nfcr_logs WHERE ${whereSql} ORDER BY ts DESC LIMIT 50`)
        .all(...allParams)
        .map((r) => JSON.parse(String(r.payload)) as NfcrLogRecord);

      const hitCids = Array.from(new Set(rawNfcrHits.map((n) => n.cid.trim().toUpperCase()).filter(Boolean)));
      const actionsMap = new Map<string, IssueActionRecord>();
      if (hitCids.length > 0) {
        const ph = hitCids.map(() => '?').join(', ');
        const aRows = db
          .prepare(`SELECT cid, status_override, assigned_ir_override, follow_up_at, actionTag, actionNote, updatedBy, updatedAt FROM issue_actions WHERE cid IN (${ph})`)
          .all(...hitCids);
        for (const row of aRows) {
          const rec = rowToIssueAction(row);
          if (rec.cid) actionsMap.set(rec.cid, rec);
        }
      }
      return buildRepeatStatsFromLists(normCid, callerPhone ?? '', allHits, rawNfcrHits, actionsMap);
    },
    async buildRunningMonthSummary(lastSyncDurationMs = 0) {
      const [counts, distinctMonths] = await Promise.all([this.getCounts(), this.getDistinctMonths()]);
      const actionsMap = loadSqliteActionsMap();
      return buildSummaryFromIterators({
        allCount4M: counts.allCount,
        nfcrCount4M: counts.nfcrCount,
        distinctMonths,
        readRunningAll: async (mk) =>
          db.prepare('SELECT payload FROM all_fcr_logs WHERE month_key = ?').all(mk).map((r) => JSON.parse(String(r.payload))) as AllFcrLogRecord[],
        readRunningNfcr: async (mk) =>
          db.prepare('SELECT payload FROM nfcr_logs WHERE month_key = ?').all(mk).map((r) => JSON.parse(String(r.payload))) as NfcrLogRecord[],
        actionsMap,
        lastSyncDurationMs,
      });
    },
    async loadMeta() {
      const row = db.prepare("SELECT value_json FROM ops_meta WHERE id = 'global_v1'").get();
      if (!row || !row.value_json) return null;
      try {
        return JSON.parse(String(row.value_json)) as Record<string, unknown>;
      } catch {
        return null;
      }
    },
    async saveMeta(meta) {
      db.prepare(
        "INSERT OR REPLACE INTO ops_meta (id, value_json, updated_at) VALUES ('global_v1', ?, ?)"
      ).run(JSON.stringify(meta), Date.now());
    },
  };
}
