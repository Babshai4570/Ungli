import type {
  DailyMetricCube,
  DateSummaryRow,
  HubOpsRow,
  IbAgentRow,
  IrResolverRow,
  KpiBucket,
  PeriodMode,
  PeriodSummary,
  ShiftBreakdownRow,
} from '../types/ops';
import { getDayLabel, getPeriodBounds } from './datePeriod';

export type ShiftFilter = 'All' | 'Morning' | 'Evening' | 'Night';

/**
 * Merges server-computed DailyMetricCubes (<=31 days) into a PeriodSummary.
 * Never touches raw rows in browser memory.
 *
 * IB Operations merges FCR (`all_fcr_logs`) + NFCR (`nfcr_logs`) by normalized agent key:
 *   Total Calls = FCR + NFCR
 *   FCR % = ROUND(FCR * 100 / (FCR + NFCR))
 */
export function mergeDailyCubesToPeriodSummary(
  cubes: DailyMetricCube[],
  period: PeriodMode,
  runningMonthKey: string,
  latestDateIso: string,
  shiftFilter: ShiftFilter = 'All'
): PeriodSummary {
  const { startIso, endIso, label } = getPeriodBounds(period, runningMonthKey, latestDateIso);
  const enforceMonthPrefix = Boolean(runningMonthKey && runningMonthKey !== 'combined_2m');
  const filtered = cubes.filter(
    (c) =>
      (!enforceMonthPrefix || c.dateIso.startsWith(`${runningMonthKey}-`)) &&
      c.dateIso >= startIso &&
      c.dateIso <= endIso
  );

  const uniqueMerchantHashes = new Set<number>();
  let uniqueMerchantCountSum = 0;
  let totalInbound = 0;
  let fcrCount = 0;
  let nfcrAllDbFlagged = 0;
  let nfcrTotal = 0;
  let nfcrSolved = 0;
  let nfcrPending = 0;
  let nfcrInProgress = 0;
  let nfcrFollowUp = 0;
  let nfcrHold = 0;
  let nfcrAtRisk = 0;
  let nfcrBreached = 0;
  let slaMetCount = 0;
  let lagSum = 0;
  let lagCount = 0;

  const agentMap = new Map<
    string,
    {
      displayAgent: string;
      total: number;
      general: number;
      complains: number;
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
      displayResolver: string;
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
  const dates: DateSummaryRow[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const c = filtered[i];
    const sb = shiftFilter !== 'All' ? c.byShift?.[shiftFilter] : undefined;

    if (shiftFilter !== 'All' && sb) {
      const dayCalls = sb.fcr + sb.nfcr;
      totalInbound += dayCalls;
      fcrCount += sb.fcr;
      nfcrTotal += sb.nfcr;
      nfcrSolved += sb.nfcrSolved;
      nfcrPending += sb.nfcrPending;
      nfcrInProgress += sb.nfcrInProgress ?? 0;
      nfcrFollowUp += sb.nfcrFollowUp;
      nfcrHold += sb.nfcrHold;
      slaMetCount += sb.slaMet;
      lagSum += sb.lagSum;
      lagCount += sb.lagCnt;

      if (shiftFilter === 'Morning') {
        shiftMap.Morning.total += dayCalls;
        shiftMap.Morning.general += sb.fcr;
        shiftMap.Morning.complains += sb.nfcr;
        shiftMap.Morning.nfcr += sb.nfcr;
      } else if (shiftFilter === 'Evening') {
        shiftMap.Evening.total += dayCalls;
        shiftMap.Evening.general += sb.fcr;
        shiftMap.Evening.complains += sb.nfcr;
        shiftMap.Evening.nfcr += sb.nfcr;
      } else {
        shiftMap.Night.total += dayCalls;
        shiftMap.Night.general += sb.fcr;
        shiftMap.Night.complains += sb.nfcr;
        shiftMap.Night.nfcr += sb.nfcr;
      }

      for (const [agNameRaw, src] of Object.entries(sb.agents ?? {})) {
        const displayAgent = agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned';
        const normKey = displayAgent.toLowerCase();
        let ag = agentMap.get(normKey);
        if (!ag) {
          ag = {
            displayAgent,
            total: 0,
            general: 0,
            complains: 0,
            fcr: 0,
            nfcr: 0,
            nfcrSolved: 0,
            nfcrPending: 0,
            callTypes: new Map(),
            shifts: { Morning: 0, Evening: 0, Night: 0 },
          };
          agentMap.set(normKey, ag);
        }
        ag.fcr += src.fcr;
        ag.nfcr += src.nfcr;
        ag.total = ag.fcr + ag.nfcr;
        ag.general += src.fcr;
        ag.complains += src.nfcr;
        ag.nfcrSolved += src.solved;
        ag.nfcrPending += src.pending;
        ag.shifts[shiftFilter] += src.fcr + src.nfcr;
        for (const [ct, cnt] of Object.entries(src.topCt ?? {})) {
          ag.callTypes.set(ct, (ag.callTypes.get(ct) ?? 0) + cnt);
          callTypeMap.set(ct, (callTypeMap.get(ct) ?? 0) + cnt);
        }
      }

      for (const [irNameRaw, src] of Object.entries(sb.resolvers ?? {})) {
        const irName = irNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned';
        const irKey = irName.toLowerCase();
        let ir = irMap.get(irKey);
        if (!ir) {
          ir = {
            displayResolver: irName,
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
        nfcrAtRisk += src.atRisk ?? 0;
      }

      dates.push({
        dateIso: c.dateIso,
        dayLabel: getDayLabel(c.dateIso),
        totalCalls: dayCalls,
        fcrCount: sb.fcr,
        fcrRate: dayCalls > 0 ? Number(((sb.fcr / dayCalls) * 100).toFixed(1)) : 0,
        nfcrCount: sb.nfcr,
        nfcrRate: dayCalls > 0 ? Number(((sb.nfcr / dayCalls) * 100).toFixed(1)) : 0,
        nfcrSolved: sb.nfcrSolved,
        nfcrPending: sb.nfcrPending,
        slaRate: sb.nfcr > 0 ? Number(((sb.slaMet / sb.nfcr) * 100).toFixed(1)) : dayCalls > 0 ? 100 : 0,
        morningCalls: shiftFilter === 'Morning' ? dayCalls : 0,
        eveningCalls: shiftFilter === 'Evening' ? dayCalls : 0,
        nightCalls: shiftFilter === 'Night' ? dayCalls : 0,
      });
      continue;
    }

    if (shiftFilter !== 'All' && !sb) {
      // Graceful fallback for cached cubes without `byShift` breakdown
      const shiftStats = c.shifts[shiftFilter];
      const dayCalls = shiftStats?.total ?? 0;
      const dayNfcr = shiftStats?.nfcr ?? 0;
      const dayFcr = Math.max(0, dayCalls - dayNfcr);
      totalInbound += dayCalls;
      fcrCount += dayFcr;
      nfcrTotal += dayNfcr;
      shiftMap[shiftFilter].total += dayCalls;
      shiftMap[shiftFilter].general += shiftStats?.general ?? 0;
      shiftMap[shiftFilter].complains += shiftStats?.complains ?? 0;
      shiftMap[shiftFilter].nfcr += dayNfcr;

      for (const [agNameRaw, src] of Object.entries(c.agents)) {
        const shiftAgentCalls = src.shifts[shiftFilter] ?? 0;
        if (shiftAgentCalls <= 0) continue;
        const displayAgent = agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned';
        const normKey = displayAgent.toLowerCase();
        let ag = agentMap.get(normKey);
        if (!ag) {
          ag = {
            displayAgent,
            total: 0,
            general: 0,
            complains: 0,
            fcr: 0,
            nfcr: 0,
            nfcrSolved: 0,
            nfcrPending: 0,
            callTypes: new Map(),
            shifts: { Morning: 0, Evening: 0, Night: 0 },
          };
          agentMap.set(normKey, ag);
        }
        const totalAgent = Math.max(1, (src.fcr ?? Math.max(0, src.total - src.nfcr)) + src.nfcr);
        const estNfcr = Math.min(shiftAgentCalls, Math.round((src.nfcr / totalAgent) * shiftAgentCalls));
        const estFcr = Math.max(0, shiftAgentCalls - estNfcr);
        ag.fcr += estFcr;
        ag.nfcr += estNfcr;
        ag.total = ag.fcr + ag.nfcr;
        ag.general += estFcr;
        ag.complains += estNfcr;
        ag.shifts[shiftFilter] += shiftAgentCalls;
        for (const [ct, cnt] of Object.entries(src.callTypes ?? {})) {
          ag.callTypes.set(ct, (ag.callTypes.get(ct) ?? 0) + cnt);
        }
      }

      dates.push({
        dateIso: c.dateIso,
        dayLabel: getDayLabel(c.dateIso),
        totalCalls: dayCalls,
        fcrCount: dayFcr,
        fcrRate: dayCalls > 0 ? Number(((dayFcr / dayCalls) * 100).toFixed(1)) : 0,
        nfcrCount: dayNfcr,
        nfcrRate: dayCalls > 0 ? Number(((dayNfcr / dayCalls) * 100).toFixed(1)) : 0,
        nfcrSolved: 0,
        nfcrPending: 0,
        slaRate: dayCalls > 0 ? 100 : 0,
        morningCalls: shiftFilter === 'Morning' ? dayCalls : 0,
        eveningCalls: shiftFilter === 'Evening' ? dayCalls : 0,
        nightCalls: shiftFilter === 'Night' ? dayCalls : 0,
      });
      continue;
    }

    totalInbound += c.totalInboundCalls;
    fcrCount += c.fcrCount;
    nfcrAllDbFlagged += c.nfcrAllDbFlagged;
    const effectiveNfcr = Math.max(c.nfcrCount, c.nfcrAllDbFlagged);
    nfcrTotal += effectiveNfcr;
    nfcrSolved += c.nfcrSolved;
    nfcrPending += c.nfcrPending + Math.max(0, c.nfcrAllDbFlagged - c.nfcrCount);
    nfcrInProgress += c.nfcrInProgress ?? 0;
    nfcrFollowUp += c.nfcrFollowUp ?? 0;
    nfcrHold += c.nfcrHold ?? 0;
    nfcrAtRisk += c.nfcrAtRisk ?? 0;
    nfcrBreached += c.nfcrBreached ?? Math.max(0, effectiveNfcr - c.slaMetCount);
    slaMetCount += c.slaMetCount;
    lagSum += c.lagSum;
    lagCount += c.lagCount;

    if (Array.isArray(c.merchantHashes) && c.merchantHashes.length > 0) {
      for (let j = 0; j < c.merchantHashes.length; j++) {
        uniqueMerchantHashes.add(c.merchantHashes[j]);
      }
    } else if (c.uniqueMerchants) {
      uniqueMerchantCountSum = Math.max(uniqueMerchantCountSum, c.uniqueMerchants);
    }

    for (const sk of ['Morning', 'Evening', 'Night', 'Other'] as const) {
      const src = c.shifts[sk];
      if (!src) continue;
      shiftMap[sk].total += src.total;
      shiftMap[sk].general += src.general;
      shiftMap[sk].complains += src.complains;
      shiftMap[sk].nfcr += src.nfcr;
    }

    for (const [ct, cnt] of Object.entries(c.callTypes)) {
      callTypeMap.set(ct, (callTypeMap.get(ct) ?? 0) + cnt);
    }

    for (const [cp, cnt] of Object.entries(c.complainTypes)) {
      complainMap.set(cp, (complainMap.get(cp) ?? 0) + cnt);
    }

    for (const [agNameRaw, src] of Object.entries(c.agents)) {
      const displayAgent = agNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned';
      const normKey = displayAgent.toLowerCase();
      let ag = agentMap.get(normKey);
      if (!ag) {
        ag = {
          displayAgent,
          total: 0,
          general: 0,
          complains: 0,
          fcr: 0,
          nfcr: 0,
          nfcrSolved: 0,
          nfcrPending: 0,
          callTypes: new Map(),
          shifts: { Morning: 0, Evening: 0, Night: 0 },
        };
        agentMap.set(normKey, ag);
      }
      const fcrVal = src.fcr ?? Math.max(0, src.total - src.nfcr);
      ag.fcr += fcrVal;
      ag.nfcr += src.nfcr;
      ag.total = ag.fcr + ag.nfcr;
      ag.general += src.general;
      ag.complains += src.complains;
      ag.nfcrSolved += src.nfcrSolved ?? 0;
      ag.nfcrPending += src.nfcrPending ?? 0;
      ag.shifts.Morning += src.shifts.Morning;
      ag.shifts.Evening += src.shifts.Evening;
      ag.shifts.Night += src.shifts.Night;
      for (const [ct, cnt] of Object.entries(src.callTypes ?? {})) {
        ag.callTypes.set(ct, (ag.callTypes.get(ct) ?? 0) + cnt);
      }
    }

    for (const [irNameRaw, src] of Object.entries(c.resolvers)) {
      const irName = irNameRaw.trim().replace(/\s+/g, ' ') || 'Unassigned';
      const irKey = irName.toLowerCase();
      let ir = irMap.get(irKey);
      if (!ir) {
        ir = {
          displayResolver: irName,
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
      for (const [cp, cnt] of Object.entries(src.complains ?? {})) {
        hb.complains.set(cp, (hb.complains.get(cp) ?? 0) + cnt);
      }
    }

    const effNfcr = Math.max(c.nfcrCount, c.nfcrAllDbFlagged);
    const effFcr = c.fcrCount > 0 || c.nfcrCount > 0 ? c.fcrCount : Math.max(0, c.totalInboundCalls - effNfcr);
    const effTotal = effFcr + effNfcr;

    dates.push({
      dateIso: c.dateIso,
      dayLabel: getDayLabel(c.dateIso),
      totalCalls: effTotal,
      fcrCount: effFcr,
      fcrRate: effTotal > 0 ? Number(((effFcr / effTotal) * 100).toFixed(1)) : 0,
      nfcrCount: effNfcr,
      nfcrRate: effTotal > 0 ? Number(((effNfcr / effTotal) * 100).toFixed(1)) : 0,
      nfcrSolved: c.nfcrSolved,
      nfcrPending: c.nfcrPending + Math.max(0, c.nfcrAllDbFlagged - c.nfcrCount),
      nfcrHold: c.nfcrHold ?? 0,
      slaRate: effNfcr > 0 ? Number(((c.slaMetCount / effNfcr) * 100).toFixed(1)) : effTotal > 0 ? 100 : 0,
      morningCalls: c.shifts.Morning.total,
      eveningCalls: c.shifts.Evening.total,
      nightCalls: c.shifts.Night.total,
    });
  }

  dates.sort((a, b) => b.dateIso.localeCompare(a.dateIso));

  const combinedCalls = fcrCount + nfcrTotal;
  const effTotalCalls = combinedCalls > 0 ? combinedCalls : totalInbound;
  const effNfcrCount = nfcrTotal > 0 ? nfcrTotal : nfcrAllDbFlagged;
  const effectiveFcrCount = fcrCount > 0 ? fcrCount : Math.max(0, effTotalCalls - effNfcrCount);
  const fcrRate = effTotalCalls > 0 ? Number(((effectiveFcrCount / effTotalCalls) * 100).toFixed(1)) : 0;
  const slaComplianceRate =
    nfcrTotal > 0 ? Number(((slaMetCount / nfcrTotal) * 100).toFixed(1)) : effTotalCalls > 0 ? 100 : 0;

  const solvedRate =
    effNfcrCount > 0 ? Number(((nfcrSolved / effNfcrCount) * 100).toFixed(1)) : 0;

  let totalActLagSum = 0;
  let totalActLagCnt = 0;
  for (const r of irMap.values()) {
    totalActLagSum += r.actLagSum;
    totalActLagCnt += r.actLagCnt;
  }

  const kpi: KpiBucket = {
    totalInboundCalls: effTotalCalls,
    uniqueMerchants: uniqueMerchantHashes.size || uniqueMerchantCountSum,
    fcrCount: effectiveFcrCount,
    fcrRate,
    nfcrEscalations: effNfcrCount,
    nfcrAllDbFlagged,
    nfcrSolved,
    nfcrPending,
    nfcrInProgress,
    nfcrHold,
    nfcrFollowUp,
    nfcrAtRisk,
    nfcrBreached,
    solvedRate,
    slaMetCount,
    slaComplianceRate,
    avgHandoffLagMinutes: lagCount > 0 ? Math.round(lagSum / lagCount) : 0,
    avgFirstActionLagMinutes: totalActLagCnt > 0 ? Math.round(totalActLagSum / totalActLagCnt) : 0,
  };

  const isStaticDir = (val: string) => {
    const low = val.trim().toLowerCase();
    return !low || low === '—' || low === 'inbound' || low === 'outbound' || low === 'in bound' || low === 'out bound';
  };

  const ibAgents: IbAgentRow[] = Array.from(agentMap.values())
    .map((v) => {
      let topCallType = '—';
      let maxCt = 0;
      for (const [k, cnt] of v.callTypes.entries()) {
        if (isStaticDir(k)) continue;
        if (cnt > maxCt) {
          maxCt = cnt;
          topCallType = k;
        }
      }
      if (topCallType === '—') {
        for (const [k, cnt] of v.callTypes.entries()) {
          if (k && k !== '—' && cnt > maxCt) {
            maxCt = cnt;
            topCallType = k;
          }
        }
      }
      const totalCalls = v.fcr + v.nfcr;
      return {
        agent: v.displayAgent,
        totalCalls,
        generalQuery: v.general,
        complains: v.complains,
        fcrCount: v.fcr,
        nfcrEscalated: v.nfcr,
        nfcrSolved: v.nfcrSolved,
        nfcrPending: v.nfcrPending,
        fcrRate: totalCalls > 0 ? Number(((v.fcr / totalCalls) * 100).toFixed(1)) : 0,
        topCallType,
        shifts: v.shifts,
      };
    })
    .sort((a, b) => b.totalCalls - a.totalCalls);

  const irResolvers: IrResolverRow[] = Array.from(irMap.values())
    .map((v) => ({
      resolver: v.displayResolver,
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
    .sort((a, b) => b.assigned - a.assigned);

  const hubs: HubOpsRow[] = Array.from(hubMap.entries())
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
    .sort((a, b) => b.pending - a.pending || b.totalNfcr - a.totalNfcr);

  if (shiftMap.Other.total > 0 || shiftMap.Other.nfcr > 0) {
    const dom = (['Morning', 'Evening', 'Night'] as const).reduce(
      (best, cur) => (shiftMap[cur].total > shiftMap[best].total ? cur : best),
      'Morning' as 'Morning' | 'Evening' | 'Night'
    );
    shiftMap[dom].total += shiftMap.Other.total;
    shiftMap[dom].general += shiftMap.Other.general;
    shiftMap[dom].complains += shiftMap.Other.complains;
    shiftMap[dom].nfcr += shiftMap.Other.nfcr;
  }

  const shifts: ShiftBreakdownRow[] = (['Morning', 'Evening', 'Night'] as const).map((shift) => {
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

  const sortedComplains = Array.from(complainMap.entries()).sort((a, b) => b[1] - a[1]);
  const topComplainTypes = sortedComplains.slice(0, 6).map(([name, count]) => ({ name, count }));
  const restComplainSum = sortedComplains.slice(6).reduce((acc, [, cnt]) => acc + cnt, 0);
  if (restComplainSum > 0) {
    const existingOthers = topComplainTypes.find((x) => x.name.toLowerCase() === 'others');
    if (existingOthers) {
      existingOthers.count += restComplainSum;
    } else {
      topComplainTypes.push({ name: 'Others', count: restComplainSum });
    }
  }

  const topCallTypes = Array.from(callTypeMap.entries())
    .filter(([name]) => !isStaticDir(name))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));

  return {
    period,
    startDateIso: startIso,
    endDateIso: endIso,
    label: shiftFilter !== 'All' ? `${label} · ${shiftFilter} Shift` : label,
    kpi,
    ibAgents,
    irResolvers,
    hubs,
    shifts,
    dates,
    topComplainTypes,
    topCallTypes,
  };
}
