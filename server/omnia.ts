interface CompactPeriodSummary {
  label?: string;
  kpi?: {
    totalInboundCalls?: number;
    uniqueMerchants?: number;
    fcrCount?: number;
    fcrRate?: number;
    nfcrEscalations?: number;
    nfcrSolved?: number;
    nfcrPending?: number;
    slaMetCount?: number;
    slaComplianceRate?: number;
    avgHandoffLagMinutes?: number;
  };
  shifts?: Array<{
    shift: string;
    totalCalls: number;
    nfcrEscalated: number;
    fcrRate: number;
  }>;
  hubs?: Array<{
    hub: string;
    totalNfcr?: number;
    totalCalls?: number;
    pending: number;
    slaRate: number;
    topComplainType?: string;
  }>;
  irResolvers?: Array<{
    resolver: string;
    assigned: number;
    solved: number;
    pending: number;
    slaRate: number;
  }>;
  ibAgents?: Array<{
    agent: string;
    totalCalls: number;
    fcrRate: number;
    nfcrEscalated: number;
  }>;
  dates?: unknown[];
  topComplainTypes?: Array<{ name: string; count: number }>;
}

interface CompactSummaryPayload {
  runningMonth?: string;
  runningMonthLabel?: string;
  period?: string;
  kpi?: CompactPeriodSummary['kpi'];
  shifts?: CompactPeriodSummary['shifts'];
  topHubs?: CompactPeriodSummary['hubs'];
  hubs?: CompactPeriodSummary['hubs'];
  topResolvers?: CompactPeriodSummary['irResolvers'];
  topAgents?: CompactPeriodSummary['ibAgents'];
  topComplainTypes?: CompactPeriodSummary['topComplainTypes'];
  periods?: {
    daily?: CompactPeriodSummary;
    weekly?: CompactPeriodSummary;
    monthly?: CompactPeriodSummary;
  };
  dataHealth?: {
    unassignedNfcrCount?: number;
    missingCidAllDb?: number;
    missingCidNfcr?: number;
    missingHubCount?: number;
  };
}

function fmtLag(minutes: number): string {
  const m = Math.round(Number(minutes) || 0);
  if (m <= 0) return '0m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export function generateLocalOmniaInsight(params: {
  mode: string;
  summary: unknown;
  question?: string;
}): string {
  const src = (params.summary && typeof params.summary === 'object' ? params.summary : {}) as CompactSummaryPayload;
  const monthLabel = src.runningMonthLabel || src.runningMonth || 'Running Month';
  const activePeriod = src.periods?.daily ?? src.periods?.monthly;
  const kpi = src.kpi ?? activePeriod?.kpi ?? {};
  const periodLabel = src.period || activePeriod?.label || monthLabel;
  const hubs = src.topHubs ?? src.hubs ?? activePeriod?.hubs ?? [];
  const agents = src.topAgents ?? activePeriod?.ibAgents ?? [];
  const resolvers = src.topResolvers ?? activePeriod?.irResolvers ?? [];
  const shifts = src.shifts ?? activePeriod?.shifts ?? [];
  const topComplaints = src.topComplainTypes ?? activePeriod?.topComplainTypes ?? [];

  const totalCalls = Number(kpi.totalInboundCalls ?? 0);
  const uniqueMerchants = Number(kpi.uniqueMerchants ?? 0);
  const fcrCount = Number(kpi.fcrCount ?? 0);
  const fcrRate = Number(kpi.fcrRate ?? 0);
  const nfcrTotal = Number(kpi.nfcrEscalations ?? 0);
  const nfcrSolved = Number(kpi.nfcrSolved ?? 0);
  const nfcrPending = Number(kpi.nfcrPending ?? 0);
  const slaRate = Number(kpi.slaComplianceRate ?? 0);
  const avgLag = Number(kpi.avgHandoffLagMinutes ?? 0);

  if (totalCalls === 0 && nfcrTotal === 0) {
    return [
      `No operational records are synced yet for ${monthLabel} (${periodLabel}).`,
      '',
      'Next Step: Unlock Governance Console to trigger a Google Sheet sync or import a JSON/CSV snapshot.',
    ].join('\n');
  }

  const topHub = hubs[0];
  const topComplain = topComplaints[0];
  const topAgent = agents[0];
  const topResolver = resolvers[0];
  const peakShift = shifts.slice().sort((a, b) => (b.totalCalls || 0) - (a.totalCalls || 0))[0];

  if (params.mode === 'executive') {
    return [
      `Executive Intelligence Briefing — ${monthLabel} (${periodLabel})`,
      '',
      `1. Inbound & FCR Performance: ${totalCalls.toLocaleString()} total inbound calls from ${uniqueMerchants.toLocaleString()} unique merchants, achieving ${fcrRate.toFixed(1)}% FCR (${fcrCount.toLocaleString()} calls resolved on first contact).`,
      `2. Escalation & 3-Day SLA Health: ${nfcrTotal.toLocaleString()} NFCR escalations (${nfcrSolved.toLocaleString()} solved, ${nfcrPending.toLocaleString()} pending) with ${slaRate.toFixed(1)}% 3-Day SLA compliance and ${fmtLag(avgLag)} average handoff lag.`,
      topHub
        ? `3. Primary Hub Pressure: ${topHub.hub} leads backlog with ${topHub.pending.toLocaleString()} pending (${(topHub.totalNfcr ?? topHub.totalCalls ?? 0).toLocaleString()} total NFCR, ${Number(topHub.slaRate ?? 0).toFixed(1)}% 3-Day SLA).`
        : '3. Hub Pressure: Escalations are distributed cleanly without hub spikes.',
      topComplain
        ? `4. Leading Complaint Driver: "${topComplain.name}" accounts for ${topComplain.count.toLocaleString()} escalations.`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (params.mode === 'predictive') {
    const daysCount = Math.max(1, Array.isArray(activePeriod?.dates) ? activePeriod.dates.length : 1);
    const avgDailyCalls = Math.round(totalCalls / daysCount);
    const avgDailyNfcr = Math.round(nfcrTotal / daysCount);
    const backlogPct = nfcrTotal > 0 ? Math.round((nfcrPending / nfcrTotal) * 100) : 0;
    return [
      `Predictive Load & SLA Risk Forecast — ${monthLabel} (${periodLabel})`,
      '',
      `• Daily Volume Velocity: ~${avgDailyCalls.toLocaleString()} inbound calls/day and ~${avgDailyNfcr.toLocaleString()} NFCR escalations/day.`,
      `• Backlog & Handoff Pressure: ${backlogPct}% of escalations (${nfcrPending.toLocaleString()} tickets) remain open; average handoff lag is ${fmtLag(avgLag)}.`,
      `• Shift Staffing Signal: ${peakShift?.shift ?? 'Morning'} shift carries peak volume (${(peakShift?.totalCalls ?? 0).toLocaleString()} calls, ${(peakShift?.fcrRate ?? 0).toFixed(1)}% FCR). Prioritizing open NFCR tickets approaching 48–72h protects the ${slaRate.toFixed(1)}% SLA baseline.`,
    ].join('\n');
  }

  if (params.mode === 'alerts') {
    const alerts: string[] = [];
    if (slaRate < 85 && nfcrTotal > 0) {
      alerts.push(`[CRITICAL] 3-Day SLA compliance is ${slaRate.toFixed(1)}% (${nfcrPending.toLocaleString()} pending NFCR escalations).`);
    }
    if (fcrRate < 70 && totalCalls > 0) {
      alerts.push(`[WARNING] FCR Rate is ${fcrRate.toFixed(1)}%, below the 70.0% operational target.`);
    }
    if ((src.dataHealth?.unassignedNfcrCount ?? 0) > 0) {
      alerts.push(`[WARNING] ${Number(src.dataHealth?.unassignedNfcrCount ?? 0).toLocaleString()} NFCR tickets are unassigned to an Issue Resolver.`);
    }
    if (topHub && topHub.pending >= 5) {
      alerts.push(`[WATCH] ${topHub.hub} carries ${topHub.pending.toLocaleString()} open NFCR tickets (top driver: ${topHub.topComplainType || 'Unspecified'}).`);
    }
    if (alerts.length === 0) {
      alerts.push(`[NOMINAL] Operations look healthy for ${periodLabel}: ${slaRate.toFixed(1)}% 3-Day SLA and ${fcrRate.toFixed(1)}% FCR.`);
    }
    return [`Smart Operational Alerts — ${monthLabel} (${periodLabel})`, '', ...alerts].join('\n');
  }

  if (params.mode === 'reports') {
    return [
      `AI Operations Summary Report — ${monthLabel} (${periodLabel})`,
      '',
      `KPI Scorecard:`,
      `- Total Inbound Calls: ${totalCalls.toLocaleString()}`,
      `- Unique Merchants: ${uniqueMerchants.toLocaleString()}`,
      `- FCR Rate: ${fcrRate.toFixed(1)}% (${fcrCount.toLocaleString()} calls)`,
      `- NFCR Escalations: ${nfcrTotal.toLocaleString()} (${nfcrSolved.toLocaleString()} Solved / ${nfcrPending.toLocaleString()} Pending)`,
      `- 3-Day SLA Compliance: ${slaRate.toFixed(1)}%`,
      `- Avg Handoff Lag: ${fmtLag(avgLag)}`,
      topAgent ? `- Top Volume IB Agent: ${topAgent.agent} (${topAgent.totalCalls.toLocaleString()} calls, ${topAgent.fcrRate.toFixed(1)}% FCR)` : '',
      topResolver ? `- Top Active Issue Resolver: ${topResolver.resolver} (${topResolver.solved.toLocaleString()}/${topResolver.assigned.toLocaleString()} solved, ${topResolver.slaRate.toFixed(1)}% SLA)` : '',
      '',
      `Recommended Action: Focus hub follow-ups on ${topHub?.hub ?? 'high-pending hubs'} and address "${topComplain?.name ?? 'top complaint drivers'}" to reduce open backlog (${nfcrPending.toLocaleString()} pending).`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    `OMNIA Analyst Response — ${monthLabel} (${periodLabel})`,
    params.question ? `Query: "${params.question}"` : '',
    '',
    `In ${periodLabel}, support handled ${totalCalls.toLocaleString()} inbound calls across ${uniqueMerchants.toLocaleString()} unique merchants (${fcrRate.toFixed(1)}% FCR) and ${nfcrTotal.toLocaleString()} NFCR escalations (${nfcrSolved.toLocaleString()} solved, ${nfcrPending.toLocaleString()} pending, ${slaRate.toFixed(1)}% 3-Day SLA, avg lag ${fmtLag(avgLag)}).`,
    topHub ? `Top escalation hub: ${topHub.hub} (${topHub.pending.toLocaleString()} pending, ${Number(topHub.slaRate ?? 0).toFixed(1)}% SLA).` : '',
    topComplain ? `Primary complaint driver: ${topComplain.name} (${topComplain.count.toLocaleString()} tickets).` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
