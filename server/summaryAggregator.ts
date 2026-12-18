import type { ServerCube } from './types.ts';
import {
  formatServerMonthLabel,
  getDhakaLastNMonthKeys,
  getServerClampedSatFriWeek,
  getServerDayLabel,
  getServerMonthStartEndIso,
  toDhakaIsoDate,
} from './dateUtils.ts';
import { isStaticServerCallDirection, normalizeServerAgentName } from './sheetMapper.ts';

export function buildPeriodSummaryFromCubes(
  cubes: ServerCube[],
  period: 'daily' | 'weekly' | 'monthly',
  runningMonthKey: string,
  latestDateIso: string,
  exactPeriodUniqueMerchants?: number
) {
  const { startIso: monthStart, endIso: monthEnd } = getServerMonthStartEndIso(runningMonthKey);
  const todayIso = toDhakaIsoDate(new Date());
  const anchorIso =
    latestDateIso && latestDateIso.startsWith(runningMonthKey)
      ? latestDateIso
      : todayIso.startsWith(runningMonthKey)
        ? todayIso
        : monthStart;

  let startIso = monthStart;
  let endIso = latestDateIso && latestDateIso.startsWith(runningMonthKey) ? latestDateIso : monthEnd;
  let label = `Full Month (${formatServerMonthLabel(runningMonthKey)})`;
  if (period === 'daily') {
    startIso = anchorIso;
    endIso = anchorIso;
    label = `Daily (${anchorIso})`;
  } else if (period === 'weekly') {
    const wk = getServerClampedSatFriWeek(anchorIso, runningMonthKey);
    startIso = wk.startIso;
    endIso = wk.endIso;
    label = `Sat–Fri (${wk.startIso.slice(5)} → ${wk.endIso.slice(5)})`;
  }

  const filtered = cubes.filter((c) => c.dateIso >= startIso && c.dateIso <= endIso);
  const uniqMerch = new Set<number>();
  let fallbackUniqueMerchants = 0;
  let totalFcrRows = 0;
  let nfcrAllDbFlagged = 0;
  let nfcrTotal = 0;
  let nfcrSolved = 0;
  let nfcrPending = 0;
  let nfcrInProgress = 0;
  let nfcrHold = 0;
  let nfcrFollowUp = 0;
  let nfcrAtRisk = 0;
  let nfcrBreached = 0;
  let slaMetCount = 0;
  let lagSum = 0;
  let lagCount = 0;

  const agentMap = new Map<
    string,
    {
      display: string;
      fcr: number;
      nfcr: number;
      nfcrSolved: number;
      nfcrPending: number;
      callTypes: Map<string, number>;
      shifts: { Morning: number; Evening: number; Night: number };
    }
  >();
  const irMap = new Map<
    string,
    {
      display: string;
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
  >();
  const hubMap = new Map<
    string,
    {
      division: string;
      zone: string;
      inbound: number;
      nfcrAllDbFlagged: number;
      total: number;
      solved: number;
      pending: number;
      slaMet: number;
      complains: Map<string, number>;
    }
  >();
  const shiftMap: Record<'Morning' | 'Evening' | 'Night' | 'Other', { total: number; general: number; complains: number; nfcr: number }> = {
    Morning: { total: 0, general: 0, complains: 0, nfcr: 0 },
    Evening: { total: 0, general: 0, complains: 0, nfcr: 0 },
    Night: { total: 0, general: 0, complains: 0, nfcr: 0 },
    Other: { total: 0, general: 0, complains: 0, nfcr: 0 },
  };
  const callTypeMap = new Map<string, number>();
  const complainMap = new Map<string, number>();
  const dates: Array<Record<string, unknown>> = [];

  for (const c of filtered) {
    totalFcrRows += c.fcrCount;
    nfcrAllDbFlagged += c.nfcrAllDbFlagged;
    const effectiveNfcr = Math.max(c.nfcrCount, c.nfcrAllDbFlagged);
    nfcrTotal += effectiveNfcr;
    nfcrSolved += c.nfcrSolved;
    nfcrPending += c.nfcrPending + Math.max(0, c.nfcrAllDbFlagged - c.nfcrCount);
    nfcrInProgress += c.nfcrInProgress ?? 0;
    nfcrHold += c.nfcrHold ?? 0;
    nfcrFollowUp += c.nfcrFollowUp ?? 0;
    nfcrAtRisk += c.nfcrAtRisk ?? 0;
    nfcrBreached += c.nfcrBreached ?? Math.max(0, effectiveNfcr - c.slaMetCount);
    slaMetCount += c.slaMetCount;
    lagSum += c.lagSum;
    lagCount += c.lagCount;
    if (c.merchantHashes.length > 0) {
      for (const h of c.merchantHashes) uniqMerch.add(h);
    } else {
      fallbackUniqueMerchants = Math.max(fallbackUniqueMerchants, c.uniqueMerchants || 0);
    }

    for (const sk of ['Morning', 'Evening', 'Night', 'Other'] as const) {
      const src = c.shifts[sk];
      if (!src) continue;
      shiftMap[sk].total += src.total;
      shiftMap[sk].general += src.general;
      shiftMap[sk].complains += src.complains;
      shiftMap[sk].nfcr += src.nfcr;
    }
    for (const [k, v] of Object.entries(c.callTypes)) callTypeMap.set(k, (callTypeMap.get(k) ?? 0) + v);
    for (const [k, v] of Object.entries(c.complainTypes)) complainMap.set(k, (complainMap.get(k) ?? 0) + v);

    for (const [agNameRaw, src] of Object.entries(c.agents)) {
      const cleanName = normalizeServerAgentName(agNameRaw, 'Unassigned');
      const normKey = cleanName.toLowerCase();
      let ag = agentMap.get(normKey);
      if (!ag) {
        ag = {
          display: cleanName,
          fcr: 0,
          nfcr: 0,
          nfcrSolved: 0,
          nfcrPending: 0,
          callTypes: new Map(),
          shifts: { Morning: 0, Evening: 0, Night: 0 },
        };
        agentMap.set(normKey, ag);
      }
      const fcrAdd = src.general ?? Math.max(0, src.total - src.nfcr);
      const nfcrAdd = src.nfcr ?? src.complains ?? 0;
      ag.fcr += fcrAdd;
      ag.nfcr += nfcrAdd;
      ag.nfcrSolved += src.nfcrSolved ?? 0;
      ag.nfcrPending += src.nfcrPending ?? 0;
      ag.shifts.Morning += src.shifts.Morning;
      ag.shifts.Evening += src.shifts.Evening;
      ag.shifts.Night += src.shifts.Night;
      for (const [ct, cnt] of Object.entries(src.callTypes)) ag.callTypes.set(ct, (ag.callTypes.get(ct) ?? 0) + cnt);
    }

    for (const [irNameRaw, src] of Object.entries(c.resolvers)) {
      const irName = normalizeServerAgentName(irNameRaw, 'Unassigned');
      const irKey = irName.toLowerCase();
      let ir = irMap.get(irKey);
      if (!ir) {
        ir = {
          display: irName,
          assigned: 0,
          solved: 0,
          pending: 0,
          inProgress: 0,
          hold: 0,
          followUp: 0,
          atRisk: 0,
          slaMet: 0,
          lagSum: 0,
          lagCnt: 0,
          actLagSum: 0,
          actLagCnt: 0,
        };
        irMap.set(irKey, ir);
      }
      ir.assigned += src.assigned;
      ir.solved += src.solved;
      ir.pending += src.pending;
      ir.inProgress += src.inProgress ?? 0;
      ir.hold += src.hold ?? 0;
      ir.followUp += src.followUp ?? 0;
      ir.atRisk += src.atRisk ?? 0;
      ir.slaMet += src.slaMet;
      ir.lagSum += src.lagSum;
      ir.lagCnt += src.lagCnt;
      ir.actLagSum += src.actLagSum ?? 0;
      ir.actLagCnt += src.actLagCnt ?? 0;
    }

    for (const [hbName, src] of Object.entries(c.hubs)) {
      let hb = hubMap.get(hbName);
      if (!hb) {
        hb = {
          division: src.division || '—',
          zone: src.zone || '—',
          inbound: 0,
          nfcrAllDbFlagged: 0,
          total: 0,
          solved: 0,
          pending: 0,
          slaMet: 0,
          complains: new Map(),
        };
        hubMap.set(hbName, hb);
      }
      if (hb.division === '—' && src.division && src.division !== '—') hb.division = src.division;
      if (src.zone && src.zone !== '—') {
        const zones = new Set((hb.zone === '—' ? [] : hb.zone.split(', ')).filter(Boolean));
        src.zone.split(',').map((zone) => zone.trim()).filter(Boolean).forEach((zone) => zones.add(zone));
        hb.zone = Array.from(zones).join(', ');
      }
      hb.inbound += src.inbound;
      hb.nfcrAllDbFlagged += src.nfcrAllDbFlagged ?? 0;
      hb.total += src.total;
      hb.solved += src.solved;
      hb.pending += src.pending;
      hb.slaMet += src.slaMet;
      for (const [cp, cnt] of Object.entries(src.complains)) hb.complains.set(cp, (hb.complains.get(cp) ?? 0) + cnt);
    }

    const dayNfcr = Math.max(c.nfcrCount, c.nfcrAllDbFlagged);
    const dayFcr = c.fcrCount;
    const dayCombined = dayFcr + dayNfcr;
    dates.push({
      dateIso: c.dateIso,
      dayLabel: getServerDayLabel(c.dateIso),
      totalCalls: dayCombined,
      fcrCount: dayFcr,
      fcrRate: dayCombined > 0 ? Number(((dayFcr / dayCombined) * 100).toFixed(1)) : 0,
      nfcrCount: dayNfcr,
      nfcrRate: dayCombined > 0 ? Number(((dayNfcr / dayCombined) * 100).toFixed(1)) : 0,
      nfcrSolved: c.nfcrSolved,
      nfcrPending: c.nfcrPending + Math.max(0, c.nfcrAllDbFlagged - c.nfcrCount),
      nfcrHold: c.nfcrHold ?? 0,
      slaRate: dayNfcr > 0 ? Number(((c.slaMetCount / dayNfcr) * 100).toFixed(1)) : dayCombined > 0 ? 100 : 0,
      morningCalls: c.shifts.Morning.total,
      eveningCalls: c.shifts.Evening.total,
      nightCalls: c.shifts.Night.total,
    });
  }

  dates.sort((a, b) => String(b.dateIso).localeCompare(String(a.dateIso)));
  const totalCombinedCalls = totalFcrRows + nfcrTotal;
  const uniqueMerchants =
    exactPeriodUniqueMerchants !== undefined
      ? exactPeriodUniqueMerchants
      : uniqMerch.size > 0
        ? uniqMerch.size
        : fallbackUniqueMerchants;

  const sortedComplains = Array.from(complainMap.entries()).sort((a, b) => b[1] - a[1]);
  const topSixComplains = sortedComplains.slice(0, 6).map(([name, count]) => ({ name, count }));
  const restComplainSum = sortedComplains.slice(6).reduce((acc, [, cnt]) => acc + cnt, 0);
  if (restComplainSum > 0) {
    const existingOthers = topSixComplains.find((x) => x.name.toLowerCase() === 'others');
    if (existingOthers) {
      existingOthers.count += restComplainSum;
    } else {
      topSixComplains.push({ name: 'Others', count: restComplainSum });
    }
  }

  return {
    period,
    startDateIso: startIso,
    endDateIso: endIso,
    label,
    kpi: {
      totalInboundCalls: totalCombinedCalls,
      uniqueMerchants,
      fcrCount: totalFcrRows,
      fcrRate: totalCombinedCalls > 0 ? Number(((totalFcrRows / totalCombinedCalls) * 100).toFixed(1)) : 0,
      nfcrEscalations: nfcrTotal,
      nfcrAllDbFlagged,
      nfcrSolved,
      nfcrPending,
      nfcrInProgress,
      nfcrHold,
      nfcrFollowUp,
      nfcrAtRisk,
      nfcrBreached,
      solvedRate: nfcrTotal > 0 ? Number(((nfcrSolved / nfcrTotal) * 100).toFixed(1)) : 0,
      slaMetCount,
      slaComplianceRate: nfcrTotal > 0 ? Number(((slaMetCount / nfcrTotal) * 100).toFixed(1)) : totalCombinedCalls > 0 ? 100 : 0,
      avgHandoffLagMinutes: lagCount > 0 ? Math.round(lagSum / lagCount) : 0,
    },
    ibAgents: Array.from(agentMap.values())
      .map((v) => {
        let topCallType = '—';
        let maxCt = 0;
        for (const [k, cnt] of v.callTypes.entries()) {
          if (isStaticServerCallDirection(k)) continue;
          if (cnt > maxCt) {
            maxCt = cnt;
            topCallType = k;
          }
        }
        if (topCallType === '—' && v.callTypes.size > 0) {
          topCallType = 'General Query';
        }
        const total = v.fcr + v.nfcr;
        return {
          agent: v.display,
          totalCalls: total,
          generalQuery: v.fcr,
          complains: v.nfcr,
          fcrCount: v.fcr,
          nfcrEscalated: v.nfcr,
          nfcrSolved: v.nfcrSolved,
          nfcrPending: v.nfcrPending,
          fcrRate: total > 0 ? Number(((v.fcr / total) * 100).toFixed(1)) : 0,
          topCallType,
          shifts: v.shifts,
        };
      })
      .sort((a, b) => b.totalCalls - a.totalCalls),
    irResolvers: Array.from(irMap.values())
      .map((v) => ({
        resolver: v.display,
        assigned: v.assigned,
        solved: v.solved,
        pending: v.pending,
        inProgress: v.inProgress,
        hold: v.hold,
        followUp: v.followUp,
        atRisk: v.atRisk,
        solvedRate: v.assigned > 0 ? Number(((v.solved / v.assigned) * 100).toFixed(1)) : 0,
        slaMet: v.slaMet,
        slaRate: v.assigned > 0 ? Number(((v.slaMet / v.assigned) * 100).toFixed(1)) : 100,
        avgHandoffLagMinutes: v.lagCnt > 0 ? Math.round(v.lagSum / v.lagCnt) : 0,
        avgFirstActionLagMinutes: v.actLagCnt > 0 ? Math.round(v.actLagSum / v.actLagCnt) : 0,
      }))
      .sort((a, b) => b.assigned - a.assigned),
    hubs: Array.from(hubMap.entries())
      .filter(([, v]) => Math.max(v.total, v.nfcrAllDbFlagged) > 0)
      .map(([hub, v]) => {
        let topComplainType = '—';
        let maxC = 0;
        for (const [k, cnt] of v.complains.entries()) {
          if (cnt > maxC) {
            maxC = cnt;
            topComplainType = k;
          }
        }
        const totalNfcr = Math.max(v.total, v.nfcrAllDbFlagged);
        return {
          hub,
          division: v.division,
          zone: v.zone,
          inboundCalls: v.inbound,
          totalNfcr,
          solved: v.solved,
          pending: v.pending + Math.max(0, v.nfcrAllDbFlagged - v.total),
          solvedRate: totalNfcr > 0 ? Number(((v.solved / totalNfcr) * 100).toFixed(1)) : 0,
          slaRate: totalNfcr > 0 ? Number(((v.slaMet / totalNfcr) * 100).toFixed(1)) : 100,
          topComplainType,
        };
      })
      .sort((a, b) => b.pending - a.pending || b.totalNfcr - a.totalNfcr),
    shifts: (() => {
      if (shiftMap.Other.total > 0 || shiftMap.Other.nfcr > 0) {
        const dom = (['Morning', 'Evening', 'Night'] as const).reduce((best, cur) =>
          shiftMap[cur].total > shiftMap[best].total ? cur : best
        , 'Morning' as 'Morning' | 'Evening' | 'Night');
        shiftMap[dom].total += shiftMap.Other.total;
        shiftMap[dom].general += shiftMap.Other.general;
        shiftMap[dom].complains += shiftMap.Other.complains;
        shiftMap[dom].nfcr += shiftMap.Other.nfcr;
      }
      return (['Morning', 'Evening', 'Night'] as const).map((shift) => {
        const s = shiftMap[shift];
        const fcr = Math.max(0, s.total - s.nfcr);
        return {
          shift,
          totalCalls: s.total,
          generalQuery: s.general,
          complains: s.complains,
          nfcrEscalated: s.nfcr,
          fcrRate: s.total > 0 ? Number(((fcr / s.total) * 100).toFixed(1)) : 0,
        };
      });
    })(),
    dates,
    topComplainTypes: topSixComplains,
    topCallTypes: Array.from(callTypeMap.entries())
      .filter(([name]) => !isStaticServerCallDirection(name))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, count })),
  };
}

export function buildSingleMonthSnapshot(params: {
  monthKey: string;
  latestDateIso: string;
  cubes: ServerCube[];
  allDbCount: number;
  nfcrCount: number;
  dataHealth: {
    missingCidAllDb: number;
    missingCidNfcr: number;
    missingHubCount: number;
    unassignedNfcrCount: number;
    duplicateRowsDetected: number;
    lastSyncDurationMs: number;
  };
  periodUniqueMerchants?: { daily: number; weekly: number; monthly: number };
}) {
  const { monthKey, latestDateIso, cubes, allDbCount, nfcrCount, dataHealth, periodUniqueMerchants } = params;
  const anchorIso =
    latestDateIso && latestDateIso.startsWith(monthKey)
      ? latestDateIso
      : toDhakaIsoDate(new Date());
  const wk = getServerClampedSatFriWeek(anchorIso, monthKey);
  const cubeByDate = new Map(cubes.map((c) => [c.dateIso, c]));
  const weeklyTrend = wk.days.map((d) => {
    const c = cubeByDate.get(d.dateIso);
    const fcr = c?.fcrCount ?? 0;
    const effNfcr = c ? Math.max(c.nfcrCount, c.nfcrAllDbFlagged) : 0;
    const total = fcr + effNfcr;
    const slaRate = c && effNfcr > 0 ? Number(((c.slaMetCount / effNfcr) * 100).toFixed(1)) : total > 0 ? 100 : 0;
    return {
      dateIso: d.dateIso,
      dayName: d.dayName,
      totalCalls: total,
      fcrCount: fcr,
      nfcrCount: effNfcr,
      fcrPct: total > 0 ? Number(((fcr / total) * 100).toFixed(1)) : 0,
      nfcrPct: total > 0 ? Number(((effNfcr / total) * 100).toFixed(1)) : 0,
      inMonth: d.inMonth,
      nfcrPending: c ? c.nfcrPending + Math.max(0, c.nfcrAllDbFlagged - c.nfcrCount) : 0,
      nfcrHold: c?.nfcrHold ?? 0,
      slaRate,
    };
  });

  return {
    monthKey,
    monthLabel: formatServerMonthLabel(monthKey),
    latestDateIso: latestDateIso || `${monthKey}-01`,
    allDbCount,
    nfcrCount,
    dailyCubes: cubes,
    periods: {
      daily: buildPeriodSummaryFromCubes(cubes, 'daily', monthKey, latestDateIso, periodUniqueMerchants?.daily),
      weekly: buildPeriodSummaryFromCubes(cubes, 'weekly', monthKey, latestDateIso, periodUniqueMerchants?.weekly),
      monthly: buildPeriodSummaryFromCubes(cubes, 'monthly', monthKey, latestDateIso, periodUniqueMerchants?.monthly),
    },
    weeklyTrend,
    dataHealth,
  };
}

export function assembleRunningMonthSummary(params: {
  runningMonthKey: string;
  latestDateIso: string;
  cubes: ServerCube[];
  distinctMonths: string[];
  allCount4M: number;
  nfcrCount4M: number;
  allDbRunning: number;
  nfcrRunning: number;
  dataHealth: {
    missingCidAllDb: number;
    missingCidNfcr: number;
    missingHubCount: number;
    unassignedNfcrCount: number;
    duplicateRowsDetected: number;
    lastSyncDurationMs: number;
  };
  availableHubs: string[];
  periodUniqueMerchants?: { daily: number; weekly: number; monthly: number };
  recentMonths?: Array<ReturnType<typeof buildSingleMonthSnapshot>>;
  combined2MUniqueMerchants?: number;
}): Record<string, unknown> {
  const {
    runningMonthKey,
    latestDateIso,
    cubes,
    distinctMonths,
    allCount4M,
    nfcrCount4M,
    allDbRunning,
    nfcrRunning,
    dataHealth,
    availableHubs,
    periodUniqueMerchants,
    recentMonths,
    combined2MUniqueMerchants,
  } = params;

  const primarySnap = buildSingleMonthSnapshot({
    monthKey: runningMonthKey,
    latestDateIso,
    cubes,
    allDbCount: allDbRunning,
    nfcrCount: nfcrRunning,
    dataHealth,
    periodUniqueMerchants,
  });

  const keep4M = getDhakaLastNMonthKeys(runningMonthKey, 4);
  const lockedMonths = distinctMonths.filter((m) => m !== runningMonthKey && keep4M.includes(m));
  const monthsStored = distinctMonths.length > 0 ? distinctMonths : [runningMonthKey];
  const normalizedRecent =
    Array.isArray(recentMonths) && recentMonths.length > 0 ? recentMonths.slice(0, 2) : [primarySnap];

  return {
    runningMonthKey,
    runningMonthLabel: formatServerMonthLabel(runningMonthKey),
    latestDateIso: primarySnap.latestDateIso,
    lastUpdatedAt: Date.now(),
    dailyCubes: cubes,
    periods: primarySnap.periods,
    weeklyTrend: primarySnap.weeklyTrend,
    globalCounts: {
      allDb4M: allCount4M,
      nfcr4M: nfcrCount4M,
      allDbRunning,
      nfcrRunning,
      monthsStored,
      lockedMonths,
    },
    dataHealth,
    availableHubs,
    availableMonths: monthsStored,
    recentMonths: normalizedRecent,
    ...(combined2MUniqueMerchants !== undefined ? { combined2MUniqueMerchants } : {}),
  };
}
