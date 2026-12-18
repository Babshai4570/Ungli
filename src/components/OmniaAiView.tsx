import React, { useMemo, useState } from 'react';
import { AlertOctagon, BarChart3, Bot, FileText, Send, Sparkles, TrendingUp } from 'lucide-react';
import { formatLag } from '../utils/headerMapper';
import type { PeriodMode, RunningMonthSummary } from '../types/ops';
import { PeriodToggle } from './PeriodToggle';

export type OmniaSubView =
  | 'omnia_analyst'
  | 'omnia_executive'
  | 'omnia_predictive'
  | 'omnia_alerts'
  | 'omnia_reports';

interface OmniaAiViewProps {
  subView: OmniaSubView;
  summary: RunningMonthSummary;
  period: PeriodMode;
  onChangePeriod: (p: PeriodMode) => void;
}

function buildLocalFallbackInsight(
  mode: string,
  summary: RunningMonthSummary,
  period: PeriodMode,
  question: string
): string {
  const p = summary.periods[period];
  const kpi = p.kpi;
  const topHub = p.hubs[0];
  const topComplain = p.topComplainTypes[0];
  const topAgent = p.ibAgents[0];

  if (kpi.totalInboundCalls === 0 && kpi.nfcrEscalations === 0) {
    return [
      `No operational records are synced yet for ${summary.runningMonthLabel} (${p.label}).`,
      '',
      'Next Step: Unlock Governance Console via the sidebar footer Lock icon to sync your Google Sheet or import a local CSV/JSON snapshot.',
    ].join('\n');
  }

  if (mode === 'executive') {
    return [
      `Executive Intelligence Briefing — ${summary.runningMonthLabel} (${p.label})`,
      '',
      `1. Inbound & First-Contact Resolution: ${kpi.totalInboundCalls.toLocaleString()} inbound calls from ${kpi.uniqueMerchants.toLocaleString()} unique merchants, achieving ${kpi.fcrRate}% FCR (${kpi.fcrCount.toLocaleString()} calls resolved without NFCR).`,
      `2. Escalation & 3-Day SLA Health: ${kpi.nfcrEscalations.toLocaleString()} NFCR escalations (${kpi.nfcrSolved.toLocaleString()} solved, ${kpi.nfcrPending.toLocaleString()} pending) with ${kpi.slaComplianceRate}% 3-Day SLA compliance.`,
      topHub
        ? `3. Primary Hub Pressure: ${topHub.hub} leads escalation load with ${topHub.pending} pending and ${topHub.totalNfcr} total NFCR cases (SLA ${topHub.slaRate}%).`
        : '3. Hub Pressure: No hub concentration anomalies detected.',
      topComplain
        ? `4. Leading Complaint Driver: "${topComplain.name}" accounts for ${topComplain.count} escalations in this window.`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (mode === 'predictive') {
    const daysCount = Math.max(1, p.dates.length);
    const avgDailyCalls = Math.round(kpi.totalInboundCalls / daysCount);
    const avgDailyNfcr = Math.round(kpi.nfcrEscalations / daysCount);
    const backlogRatio = kpi.nfcrEscalations > 0 ? Math.round((kpi.nfcrPending / kpi.nfcrEscalations) * 100) : 0;
    return [
      `Predictive Load & SLA Risk Forecast — ${summary.runningMonthLabel}`,
      '',
      `• Daily Run Rate: ~${avgDailyCalls.toLocaleString()} inbound calls/day and ~${avgDailyNfcr.toLocaleString()} NFCR escalations/day across ${daysCount} active day(s).`,
      `• Open Backlog Ratio: ${backlogRatio}% of escalations (${kpi.nfcrPending.toLocaleString()} parcels) remain pending; avg handoff lag is ${formatLag(kpi.avgHandoffLagMinutes)}.`,
      `• Staffing & Shift Signal: ${
        p.shifts.slice().sort((a, b) => b.totalCalls - a.totalCalls)[0]?.shift ?? 'Morning'
      } shift carries the peak inbound volume. Prioritizing pending NFCR consignments older than 48h will protect the ${kpi.slaComplianceRate}% SLA baseline.`,
    ].join('\n');
  }

  if (mode === 'alerts') {
    const alerts: string[] = [];
    if (kpi.slaComplianceRate < 85 && kpi.nfcrEscalations > 0) {
      alerts.push(`[CRITICAL] SLA Compliance dropped to ${kpi.slaComplianceRate}% (${kpi.nfcrPending} pending NFCR cases).`);
    }
    if (kpi.fcrRate < 70 && kpi.totalInboundCalls > 0) {
      alerts.push(`[WARNING] FCR Rate is ${kpi.fcrRate}%, below the 70% target.`);
    }
    if (summary.dataHealth.unassignedNfcrCount > 0) {
      alerts.push(`[WARNING] ${summary.dataHealth.unassignedNfcrCount} NFCR records in ${summary.runningMonthLabel} are awaiting Issue Resolver assignment.`);
    }
    if (topHub && topHub.pending >= 5) {
      alerts.push(`[WATCH] ${topHub.hub} has ${topHub.pending} pending NFCR escalations (top driver: ${topHub.topComplainType}).`);
    }
    if (alerts.length === 0) {
      alerts.push(`[NOMINAL] No critical operational anomalies detected in ${p.label}. SLA is ${kpi.slaComplianceRate}% and FCR is ${kpi.fcrRate}%.`);
    }
    return [`Smart Operational Alerts — ${summary.runningMonthLabel}`, '', ...alerts].join('\n');
  }

  if (mode === 'reports') {
    return [
      `AI Operations Summary Report — ${summary.runningMonthLabel} (${p.label})`,
      '',
      `KPI Scorecard:`,
      `- Total Inbound Calls: ${kpi.totalInboundCalls.toLocaleString()}`,
      `- Unique Merchants: ${kpi.uniqueMerchants.toLocaleString()}`,
      `- FCR Rate: ${kpi.fcrRate}%`,
      `- NFCR Escalations: ${kpi.nfcrEscalations.toLocaleString()} (${kpi.nfcrSolved} Solved / ${kpi.nfcrPending} Pending)`,
      `- 3-Day SLA Compliance: ${kpi.slaComplianceRate}%`,
      topAgent ? `- Highest Volume IB Agent: ${topAgent.agent} (${topAgent.totalCalls} calls, ${topAgent.fcrRate}% FCR)` : '',
      '',
      `Recommended Action: Clear ${kpi.nfcrPending} pending NFCR escalations focusing on ${topHub?.hub ?? 'top hubs'} and monitor "${topComplain?.name ?? 'top complaint types'}".`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    `OMNIA Analyst Response — ${summary.runningMonthLabel} (${p.label})`,
    question ? `Query: "${question}"` : '',
    '',
    `In ${p.label}, inbound teams handled ${kpi.totalInboundCalls.toLocaleString()} calls (${kpi.fcrRate}% FCR) with ${kpi.nfcrEscalations.toLocaleString()} NFCR escalations. ${kpi.nfcrSolved.toLocaleString()} NFCR cases are Solved (${kpi.slaComplianceRate}% SLA compliance) and ${kpi.nfcrPending.toLocaleString()} remain Pending with an average handoff lag of ${formatLag(kpi.avgHandoffLagMinutes)}.`,
    topHub ? `Top escalation hub: ${topHub.hub} (${topHub.pending} pending, ${topHub.totalNfcr} total NFCR).` : '',
    topComplain ? `Top complaint driver: ${topComplain.name} (${topComplain.count} cases).` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export const OmniaAiView: React.FC<OmniaAiViewProps> = ({
  subView,
  summary,
  period,
  onChangePeriod,
}) => {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [aiResponse, setAiResponse] = useState<string | null>(null);
  const [sourceTag, setSourceTag] = useState<'Gemini' | 'Local Rule Engine' | null>(null);

  const modeMap: Record<OmniaSubView, { mode: string; title: string; subtitle: string; icon: React.ReactNode }> = {
    omnia_analyst: {
      mode: 'analyst',
      title: 'OMNIA Analyst',
      subtitle: 'Ask operational questions against your Running Month summary',
      icon: <Bot className="h-5 w-5 text-blue-600 dark:text-blue-400" />,
    },
    omnia_executive: {
      mode: 'executive',
      title: 'Executive Intelligence',
      subtitle: 'Leadership KPI briefing scoped strictly to the Running Month',
      icon: <BarChart3 className="h-5 w-5 text-blue-600 dark:text-blue-400" />,
    },
    omnia_predictive: {
      mode: 'predictive',
      title: 'Predictive Operations',
      subtitle: 'Backlog velocity, handoff lag, and SLA risk projection',
      icon: <TrendingUp className="h-5 w-5 text-blue-600 dark:text-blue-400" />,
    },
    omnia_alerts: {
      mode: 'alerts',
      title: 'Smart Alerts',
      subtitle: 'Automated SLA, hub bottleneck, and FCR anomaly detection',
      icon: <AlertOctagon className="h-5 w-5 text-amber-600 dark:text-amber-400" />,
    },
    omnia_reports: {
      mode: 'reports',
      title: 'AI Operations Reports',
      subtitle: 'Structured Running Month operational summary draft',
      icon: <FileText className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />,
    },
  };

  const meta = modeMap[subView];

  const compactSummaryPayload = useMemo(() => {
    const p = summary.periods[period];
    return {
      runningMonth: summary.runningMonthLabel,
      period: p.label,
      kpi: p.kpi,
      shifts: p.shifts,
      topHubs: p.hubs.slice(0, 10),
      topResolvers: p.irResolvers.slice(0, 10),
      topAgents: p.ibAgents.slice(0, 10),
      topComplainTypes: p.topComplainTypes,
      dataHealth: summary.dataHealth,
    };
  }, [summary, period]);

  const runAnalysis = React.useCallback(
    async (customQuestion?: string) => {
      setLoading(true);
      const q = customQuestion ?? question;
      try {
        const res = await fetch('/api/omnia/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: meta.mode,
            summary: compactSummaryPayload,
            question: q,
          }),
        });
        const json = await res.json();
        if (json?.available && json?.content) {
          setAiResponse(json.content);
          setSourceTag(json.source === 'local-fallback' ? 'Local Rule Engine' : 'Gemini');
        } else {
          setAiResponse(buildLocalFallbackInsight(meta.mode, summary, period, q));
          setSourceTag('Local Rule Engine');
        }
      } catch {
        setAiResponse(buildLocalFallbackInsight(meta.mode, summary, period, q));
        setSourceTag('Local Rule Engine');
      } finally {
        setLoading(false);
      }
    },
    [meta.mode, compactSummaryPayload, summary, period, question]
  );

  React.useEffect(() => {
    setAiResponse(null);
    setSourceTag(null);
    if (subView !== 'omnia_analyst') {
      runAnalysis('');
    }
  }, [subView, period]);

  const instantPreview = useMemo(
    () => buildLocalFallbackInsight(meta.mode, summary, period, question),
    [meta.mode, summary, period, question]
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            {meta.icon}
            <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">{meta.title}</h1>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>{meta.subtitle}</span>
            <span aria-hidden="true">·</span>
            <span className="font-extrabold text-[var(--text-main)]">{summary.runningMonthLabel}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PeriodToggle period={period} onChange={onChangePeriod} />
          {subView !== 'omnia_analyst' && (
            <button
              type="button"
              disabled={loading}
              onClick={() => runAnalysis()}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {loading ? 'Analyzing...' : 'Generate AI Insight'}
            </button>
          )}
        </div>
      </div>

      {subView === 'omnia_analyst' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runAnalysis();
          }}
          className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-4 sm:flex-row"
        >
          <input
            type="text"
            value={question}
            maxLength={2000}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask OMNIA AI about FCR rate, SLA risks, hub bottlenecks, or resolver load..."
            className="flex-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3.5 py-2.5 text-base font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {loading ? 'Thinking...' : 'Ask OMNIA'}
          </button>
        </form>
      )}

      {/* Output Panel */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5">
        <div className="mb-3 flex items-center justify-between border-b border-[var(--border-main)] pb-2.5 text-base">
          <span className="font-extrabold text-[var(--text-main)]">
            Running Month Intelligence Output
          </span>
          <span className="font-mono text-[13px] font-bold text-[var(--text-muted)]">
            {sourceTag ?? 'Local Rule Engine (Ready for Gemini)'}
          </span>
        </div>

        {loading ? (
          <div className="space-y-2.5 py-4">
            <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--bg-subtle)]" />
            <div className="h-4 w-5/6 animate-pulse rounded bg-[var(--bg-subtle)]" />
            <div className="h-4 w-2/3 animate-pulse rounded bg-[var(--bg-subtle)]" />
          </div>
        ) : (
          <pre className="whitespace-pre-wrap font-sans text-[15.5px] font-semibold leading-relaxed text-[var(--text-main)]">
            {aiResponse ?? instantPreview}
          </pre>
        )}
      </div>
    </div>
  );
};
