import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Menu, Moon, RefreshCw, Search, Sun, X } from 'lucide-react';
import { AdminAuthModal } from './components/AdminAuthModal';
import { DatabaseTableView } from './components/DatabaseTableView';
import { ExecutiveDashboard } from './components/ExecutiveDashboard';
import { GovernanceConsole } from './components/GovernanceConsole';
import { OmniaAiView, type OmniaSubView } from './components/OmniaAiView';
import { OperationalReportsView } from './components/OperationalReportsView';
import { ParcelInspectorModal } from './components/ParcelInspectorModal';
import { ResolverDrillDownModal } from './components/ResolverDrillDownModal';
import { RestrictedPlacesView } from './components/RestrictedPlacesView';
import { SearchLookupModal } from './components/SearchLookupModal';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TopLiveStrip } from './components/TopLiveStrip';
import {
  getCachedTokenSync,
  getSessionAdminEmail,
  getValidSheetsToken,
  initGoogleAuthListener,
  PRIMARY_ADMIN_EMAIL,
  setSessionAdminEmail,
  signOutGovernance,
  verifyAdminWithServer,
} from './services/googleAuthService';
import {
  fetchAdminSyncConfig,
  fetchAsyncSyncStatus,
  fetchLiveSyncFromServer,
  fetchServerSummary,
  publishRestrictedZonesToServer,
  saveAdminSyncConfig,
  startServerSync,
  syncFromServerOnBoot,
} from './services/serverSyncClient';
import { fetchBangladeshWeather } from './services/weatherService';
import { formatMonthLabel, getCurrentMonthKey, getLastNMonthKeys } from './utils/datePeriod';
import type {
  AllDbRecord,
  AsyncSyncState,
  DatabaseKind,
  NavSection,
  NfcrRecord,
  PeriodMode,
  PeriodSummary,
  RestrictedZone,
  RunningMonthSummary,
  SearchMode,
  SyncConfig,
  WeatherCity,
} from './types/ops';

const RESTRICTED_KEY = 'terminal_restricted_zones_v1';
const SYNC_CFG_KEY = 'terminal_sync_config_v1';
const THEME_KEY = 'terminal_theme_v1';

function createEmptyPeriod(period: PeriodMode, monthKey: string): PeriodSummary {
  return {
    period,
    startDateIso: `${monthKey}-01`,
    endDateIso: `${monthKey}-01`,
    label: period === 'daily' ? 'Daily' : period === 'weekly' ? 'Sat–Fri' : formatMonthLabel(monthKey),
    kpi: {
      totalInboundCalls: 0,
      uniqueMerchants: 0,
      fcrCount: 0,
      fcrRate: 0,
      nfcrEscalations: 0,
      nfcrAllDbFlagged: 0,
      nfcrSolved: 0,
      nfcrPending: 0,
      slaMetCount: 0,
      slaComplianceRate: 0,
      avgHandoffLagMinutes: 0,
    },
    ibAgents: [],
    irResolvers: [],
    hubs: [],
    shifts: [
      { shift: 'Morning', totalCalls: 0, generalQuery: 0, complains: 0, nfcrEscalated: 0, fcrRate: 0 },
      { shift: 'Evening', totalCalls: 0, generalQuery: 0, complains: 0, nfcrEscalated: 0, fcrRate: 0 },
      { shift: 'Night', totalCalls: 0, generalQuery: 0, complains: 0, nfcrEscalated: 0, fcrRate: 0 },
    ],
    dates: [],
    topComplainTypes: [],
    topCallTypes: [],
  };
}

function createInitialSummary(): RunningMonthSummary {
  const monthKey = getCurrentMonthKey();
  return {
    runningMonthKey: monthKey,
    runningMonthLabel: formatMonthLabel(monthKey),
    latestDateIso: '',
    lastUpdatedAt: 0,
    periods: {
      daily: createEmptyPeriod('daily', monthKey),
      weekly: createEmptyPeriod('weekly', monthKey),
      monthly: createEmptyPeriod('monthly', monthKey),
    },
    weeklyTrend: [],
    globalCounts: {
      allDb4M: 0,
      nfcr4M: 0,
      allDbRunning: 0,
      nfcrRunning: 0,
      monthsStored: [],
      lockedMonths: [],
    },
    dataHealth: {
      missingCidAllDb: 0,
      missingCidNfcr: 0,
      missingHubCount: 0,
      unassignedNfcrCount: 0,
      duplicateRowsDetected: 0,
      lastSyncDurationMs: 0,
    },
    availableHubs: [],
    availableMonths: [],
  };
}

function normalizeSummary(raw: unknown): RunningMonthSummary {
  const base = createInitialSummary();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Partial<RunningMonthSummary>;
  const monthKey = typeof src.runningMonthKey === 'string' && src.runningMonthKey ? src.runningMonthKey : base.runningMonthKey;
  return {
    ...base,
    ...src,
    runningMonthKey: monthKey,
    runningMonthLabel: typeof src.runningMonthLabel === 'string' && src.runningMonthLabel ? src.runningMonthLabel : formatMonthLabel(monthKey),
    latestDateIso: typeof src.latestDateIso === 'string' ? src.latestDateIso : base.latestDateIso,
    lastUpdatedAt: typeof src.lastUpdatedAt === 'number' ? src.lastUpdatedAt : base.lastUpdatedAt,
    periods: {
      daily: src.periods?.daily ? { ...base.periods.daily, ...src.periods.daily, kpi: { ...base.periods.daily.kpi, ...src.periods.daily.kpi } } : base.periods.daily,
      weekly: src.periods?.weekly ? { ...base.periods.weekly, ...src.periods.weekly, kpi: { ...base.periods.weekly.kpi, ...src.periods.weekly.kpi } } : base.periods.weekly,
      monthly: src.periods?.monthly ? { ...base.periods.monthly, ...src.periods.monthly, kpi: { ...base.periods.monthly.kpi, ...src.periods.monthly.kpi } } : base.periods.monthly,
    },
    weeklyTrend: Array.isArray(src.weeklyTrend) ? src.weeklyTrend : base.weeklyTrend,
    globalCounts: src.globalCounts
      ? {
          ...base.globalCounts,
          ...src.globalCounts,
          allDb4M: Number(src.globalCounts.allDb4M ?? src.globalCounts.allDb3M ?? 0),
          nfcr4M: Number(src.globalCounts.nfcr4M ?? src.globalCounts.nfcr3M ?? 0),
          monthsStored: Array.isArray(src.globalCounts.monthsStored) ? src.globalCounts.monthsStored : [],
          lockedMonths: Array.isArray(src.globalCounts.lockedMonths) ? src.globalCounts.lockedMonths : [],
        }
      : base.globalCounts,
    dataHealth: src.dataHealth ? { ...base.dataHealth, ...src.dataHealth } : base.dataHealth,
    availableHubs: Array.isArray(src.availableHubs) ? src.availableHubs : base.availableHubs,
    availableMonths: Array.isArray(src.availableMonths) ? src.availableMonths : base.availableMonths,
    recentMonths: Array.isArray(src.recentMonths) ? src.recentMonths : undefined,
    combined2MUniqueMerchants:
      typeof src.combined2MUniqueMerchants === 'number' ? src.combined2MUniqueMerchants : undefined,
  };
}

function loadRestrictedZones(): RestrictedZone[] {
  try {
    const raw = localStorage.getItem(RESTRICTED_KEY);
    return raw ? (JSON.parse(raw) as RestrictedZone[]) : [];
  } catch {
    return [];
  }
}

function loadSyncConfig(): SyncConfig {
  try {
    const raw = localStorage.getItem(SYNC_CFG_KEY);
    if (raw) return JSON.parse(raw) as SyncConfig;
  } catch {
    // ignore
  }
  return {
    spreadsheetUrl: '',
    spreadsheetId: '',
    spreadsheetTitle: '',
    tabs: [],
    autoSyncIntervalSec: 30,
    autoSyncEnabled: true,
  };
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('executive');
  const [period, setPeriod] = useState<PeriodMode>('daily');
  const [selectedMonthScope, setSelectedMonthScope] = useState<string>('latest');
  const [summary, setSummary] = useState<RunningMonthSummary>(createInitialSummary);
  const [dataVersion, setDataVersion] = useState(0);
  const [dbPrefill, setDbPrefill] = useState<{
    db: DatabaseKind;
    query: string;
    agent?: string;
    resolver?: string;
    monthKey?: string;
    dateIso?: string;
    startDate?: string;
    endDate?: string;
    nonce: number;
  } | null>(null);
  const [resolverModal, setResolverModal] = useState<{
    resolver: string;
    startDate: string;
    endDate: string;
    periodLabel: string;
  } | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [headerSearchQuery, setHeaderSearchQuery] = useState('');
  const [headerSearchMode, setHeaderSearchMode] = useState<SearchMode>('universal');
  const [inspectorSelection, setInspectorSelection] = useState<{
    cid: string;
    fallbackRecord?: AllDbRecord | NfcrRecord;
    navList?: Array<AllDbRecord | NfcrRecord>;
    navIndex?: number;
  } | null>(null);
  const [liveUpdateToast, setLiveUpdateToast] = useState<string | null>(null);
  const [headerRefreshing, setHeaderRefreshing] = useState(false);
  const lastSummarySignatureRef = useRef<string>('');

  // Weather
  const [weather, setWeather] = useState<WeatherCity[]>([]);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherError, setWeatherError] = useState<string | null>(null);

  // Restricted Zones
  const [restrictedZones, setRestrictedZones] = useState<RestrictedZone[]>(loadRestrictedZones);

  // Governance / Auth
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState<boolean>(() => Boolean(getSessionAdminEmail()));
  const [adminEmail, setAdminEmail] = useState<string | null>(() => getSessionAdminEmail());
  const [accessToken, setAccessToken] = useState<string | null>(getCachedTokenSync);

  // Sync
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(loadSyncConfig);
  const [isSyncing, setIsSyncing] = useState(false);
  const [asyncSync, setAsyncSync] = useState<AsyncSyncState | null>(null);
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);
  const syncInFlightRef = useRef(false);
  const syncConfigEditedRef = useRef(false);

  // Boot directly from server PostgreSQL/SQLite aggregated summary + poll live status
  useEffect(() => {
    const computeSig = (raw: unknown): string => {
      const s = normalizeSummary(raw);
      const mk = s.periods.monthly.kpi;
      return `${s.runningMonthKey}|${s.lastUpdatedAt}|${s.globalCounts.allDb4M}|${s.globalCounts.nfcr4M}|${s.globalCounts.allDbRunning}|${s.globalCounts.nfcrRunning}|${mk.nfcrSolved}|${mk.nfcrFollowUp ?? 0}|${mk.nfcrPending}`;
    };

    syncFromServerOnBoot({
      onSummary: (remoteSummary) => {
        const normalized = normalizeSummary(remoteSummary);
        lastSummarySignatureRef.current = computeSig(normalized);
        setSummary(normalized);
      },
      onRestrictedZones: (zones) => {
        setRestrictedZones(zones);
        localStorage.setItem(RESTRICTED_KEY, JSON.stringify(zones));
      },
      onAsyncSync: (st) => {
        setAsyncSync(st);
        syncInFlightRef.current = st.isRunning;
        setIsSyncing(st.isRunning);
      },
      onHydrated: () => setDataVersion((v) => v + 1),
    });

    fetchAsyncSyncStatus().then((st) => {
      if (!st) return;
      setAsyncSync(st);
      if (st.isRunning) {
        syncInFlightRef.current = true;
        setIsSyncing(true);
      }
    });

    const poll = setInterval(() => {
      if (document.hidden || syncInFlightRef.current) return;
      syncFromServerOnBoot({
        onSummary: (remoteSummary) => {
          const normalized = normalizeSummary(remoteSummary);
          const nextSig = computeSig(normalized);
          if (lastSummarySignatureRef.current && nextSig !== lastSummarySignatureRef.current) {
            setLiveUpdateToast('Data updated');
          }
          lastSummarySignatureRef.current = nextSig;
          setSummary(normalized);
        },
        onRestrictedZones: (zones) => {
          setRestrictedZones(zones);
          localStorage.setItem(RESTRICTED_KEY, JSON.stringify(zones));
        },
        onAsyncSync: (st) => {
          setAsyncSync(st);
          if (st.isRunning) {
            syncInFlightRef.current = true;
            setIsSyncing(true);
          }
        },
        onHydrated: () => setDataVersion((v) => v + 1),
      });
    }, 25000);

    return () => clearInterval(poll);
  }, []);

  useEffect(() => {
    if (!liveUpdateToast) return;
    const t = setTimeout(() => setLiveUpdateToast(null), 6000);
    return () => clearTimeout(t);
  }, [liveUpdateToast]);

  // Poll /api/sync/status every 1.2s while a sequential server sync job is active
  useEffect(() => {
    if (!isSyncing && !asyncSync?.isRunning) return;
    let cancelled = false;

    const timer = setInterval(async () => {
      const st = await fetchAsyncSyncStatus();
      if (cancelled || !st) return;
      setAsyncSync(st);
      if (!st.isRunning) {
        syncInFlightRef.current = false;
        setIsSyncing(false);
        setLastSyncMessage(
          st.error ? `Sync error: ${st.error}` : st.lastMessage || 'Sync completed cleanly.'
        );
        const remote = await fetchServerSummary();
        if (!cancelled && remote) {
          setSummary(normalizeSummary(remote.summary));
          setDataVersion((v) => v + 1);
        }
      }
    }, 1200);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isSyncing, asyncSync?.isRunning]);

  // Firebase Auth listener + server supervisor whitelist verification
  useEffect(() => {
    let active = true;
    const unsubscribe = initGoogleAuthListener((user, hasTok) => {
      const sessionEmail = getSessionAdminEmail();
      if (!user) {
        if (!sessionEmail) {
          setIsAdmin(false);
          setAdminEmail(null);
          setAccessToken(hasTok ? getCachedTokenSync() : null);
          return;
        }
        verifyAdminWithServer(sessionEmail).then((check) => {
          if (!active) return;
          if (check.authorized) {
            setIsAdmin(true);
            setAdminEmail(sessionEmail);
          } else if (check.source === 'server') {
            setSessionAdminEmail(null);
            setIsAdmin(false);
            setAdminEmail(null);
          }
          setAccessToken(hasTok ? getCachedTokenSync() : null);
        });
        return;
      }

      const candidateEmail = (user.email || sessionEmail || '').trim().toLowerCase();
      if (!candidateEmail) {
        setIsAdmin(false);
        setAdminEmail(null);
        setAccessToken(hasTok ? getCachedTokenSync() : null);
        return;
      }

      verifyAdminWithServer(candidateEmail).then((check) => {
        if (!active) return;
        if (check.authorized) {
          setIsAdmin(true);
          setAdminEmail(candidateEmail);
          setSessionAdminEmail(candidateEmail);
        } else if (check.source === 'server') {
          setSessionAdminEmail(null);
          setIsAdmin(false);
          setAdminEmail(null);
        } else if (sessionEmail) {
          setIsAdmin(true);
          setAdminEmail(sessionEmail);
        }
        setAccessToken(hasTok ? getCachedTokenSync() : null);
      });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Immediate live session revocation if a signed-in supervisor is removed from whitelist
  useEffect(() => {
    if (!isAdmin || !adminEmail) return;
    let cancelled = false;
    let checking = false;

    const verifyActiveSession = async () => {
      if (cancelled || checking) return;
      checking = true;
      try {
        const check = await verifyAdminWithServer(adminEmail);
        if (cancelled) return;
        if (check.source === 'server' && !check.authorized) {
          await signOutGovernance();
          if (cancelled) return;
          setIsAdmin(false);
          setAdminEmail(null);
          setAccessToken(null);
          setActiveSection((prev) =>
            prev === 'governance' || prev === 'settings' ? 'executive' : prev
          );
          setLiveUpdateToast('Supervisor access revoked — signed out');
        }
      } finally {
        checking = false;
      }
    };

    const onVisibilityOrFocus = () => {
      if (!document.hidden) void verifyActiveSession();
    };

    const timer = setInterval(() => {
      if (!document.hidden) void verifyActiveSession();
    }, 8000);

    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [isAdmin, adminEmail]);

  // Restore saved Sheet Registry (SyncConfig) from Supabase when an Admin opens a fresh browser/device
  useEffect(() => {
    if (!isAdmin || !adminEmail) return;
    let cancelled = false;
    fetchAdminSyncConfig(adminEmail).then((remoteCfg) => {
      if (cancelled || !remoteCfg || !Array.isArray(remoteCfg.tabs)) {
        return;
      }
      const keep4MSet = new Set(getLastNMonthKeys(getCurrentMonthKey(), 4));
      const filteredTabs = remoteCfg.tabs.filter((t) => keep4MSet.has(t.monthKey));
      const normalizedRemoteCfg: SyncConfig =
        filteredTabs.length === remoteCfg.tabs.length
          ? remoteCfg
          : { ...remoteCfg, tabs: filteredTabs };

      setSyncConfig((prev) => {
        if (syncConfigEditedRef.current) return prev;
        try {
          localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(normalizedRemoteCfg));
        } catch {
          // ignore
        }
        return normalizedRemoteCfg;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, adminEmail]);

  // Weather fetcher (Open-Meteo, free, no API key)
  const refreshWeather = useCallback(async () => {
    setWeatherLoading(true);
    setWeatherError(null);
    try {
      const data = await fetchBangladeshWeather();
      setWeather(data);
    } catch (err) {
      setWeatherError(err instanceof Error ? err.message : 'Weather unavailable');
    } finally {
      setWeatherLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshWeather();
    const timer = setInterval(refreshWeather, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, [refreshWeather]);

  // Global Ctrl+F (and F outside inputs) Search Shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f') {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toUpperCase() || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleUpdateSyncConfig = (next: SyncConfig) => {
    syncConfigEditedRef.current = true;
    setSyncConfig(next);
    localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(next));
    if (isAdmin && adminEmail) {
      saveAdminSyncConfig(adminEmail, next).then((saved) => {
        if (!saved) setLastSyncMessage('Sync settings could not be saved to the server.');
      });
    }
  };

  const handleSaveRestrictedZones = (next: RestrictedZone[]) => {
    setRestrictedZones(next);
    localStorage.setItem(RESTRICTED_KEY, JSON.stringify(next));
    if (isAdmin && adminEmail) {
      publishRestrictedZonesToServer(adminEmail, next);
    }
  };

  const handleSummaryUpdated = (nextSummary: RunningMonthSummary | null) => {
    setSummary(normalizeSummary(nextSummary));
    setDataVersion((v) => v + 1);
  };

  const runSync = useCallback(
    async (forceFull = false) => {
      if (syncInFlightRef.current) return;
      if (syncConfig.tabs.length === 0) return;

      const token = (await getValidSheetsToken(adminEmail ?? undefined)) || accessToken;
      const currentMonthKey = getCurrentMonthKey();
      const keep4MSet = new Set(getLastNMonthKeys(currentMonthKey, 4));
      const activeTabs = syncConfig.tabs.filter((tab) => keep4MSet.has(tab.monthKey));

      if (activeTabs.length !== syncConfig.tabs.length) {
        const cleanedConfig: SyncConfig = { ...syncConfig, tabs: activeTabs };
        syncConfigEditedRef.current = true;
        setSyncConfig(cleanedConfig);
        try {
          localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cleanedConfig));
        } catch {
          // ignore
        }
        if (adminEmail) {
          saveAdminSyncConfig(adminEmail, cleanedConfig).catch(() => undefined);
        }
      }

      syncInFlightRef.current = true;
      setIsSyncing(true);

      const res = await startServerSync({
        adminEmail: adminEmail || PRIMARY_ADMIN_EMAIL,
        mode: forceFull ? 'full' : 'tail',
        tabs: activeTabs,
        accessToken: token,
      });

      if (!res.ok) {
        syncInFlightRef.current = false;
        setIsSyncing(false);
        setLastSyncMessage(res.error || 'Failed to start server sync.');
        return;
      }

      if (res.syncState) {
        setAsyncSync(res.syncState);
      }
      setLastSyncMessage(
        `${forceFull ? 'Full 4M Re-Sync' : 'Running Month Tail-Sync'} queued cleanly on server...`
      );
    },
    [syncConfig, accessToken, adminEmail]
  );

  const handleExternalSyncStarted = useCallback((st: AsyncSyncState, message?: string) => {
    setAsyncSync(st);
    syncInFlightRef.current = st.isRunning;
    setIsSyncing(st.isRunning);
    if (message) {
      setLastSyncMessage(message);
    }
  }, []);

  // Smart Auto-Sync for Running Month (pauses when tab hidden, respects in-flight lock)
  useEffect(() => {
    if (!isAdmin || !syncConfig.autoSyncEnabled || syncConfig.tabs.length === 0) {
      return;
    }

    const ms = syncConfig.autoSyncIntervalSec * 1000;
    const interval = setInterval(() => {
      if (document.hidden || syncInFlightRef.current) return;
      runSync(false);
    }, ms);

    return () => clearInterval(interval);
  }, [isAdmin, syncConfig.autoSyncEnabled, syncConfig.autoSyncIntervalSec, syncConfig.tabs.length, runSync]);

  const handleAuthenticated = (email: string, token: string | null) => {
    setIsAdmin(true);
    setAdminEmail(email);
    setAccessToken(token);
  };

  const handleSignOut = async () => {
    await signOutGovernance();
    setIsAdmin(false);
    setAdminEmail(null);
    setAccessToken(null);
    if (activeSection === 'governance' || activeSection === 'settings') {
      setActiveSection('executive');
    }
  };

  const handleSelectAgentIssues = (
    personName: string,
    dbKind: DatabaseKind,
    monthKey?: string,
    startDate?: string,
    endDate?: string,
    isResolver = false
  ) => {
    const cleanStart = startDate || undefined;
    const cleanEnd = endDate || startDate || undefined;
    setDbPrefill({
      db: dbKind,
      query: personName,
      agent: isResolver ? undefined : personName,
      resolver: isResolver ? personName : undefined,
      monthKey,
      dateIso: cleanStart && cleanEnd && cleanStart === cleanEnd ? cleanStart : undefined,
      startDate: cleanStart,
      endDate: cleanEnd,
      nonce: Date.now(),
    });
    setActiveSection(dbKind === 'all' ? 'db_all' : 'db_nfcr');
  };

  const recentMonths = useMemo(() => summary.recentMonths ?? [], [summary.recentMonths]);

  const activeSummary = useMemo<RunningMonthSummary>(() => {
    if (recentMonths.length === 0) return summary;

    const chosen =
      selectedMonthScope === 'latest'
        ? recentMonths[0]
        : recentMonths.find((m) => m.monthKey === selectedMonthScope) ?? recentMonths[0];

    return {
      ...summary,
      runningMonthKey: chosen.monthKey,
      runningMonthLabel: chosen.monthLabel,
      latestDateIso: chosen.latestDateIso,
      dailyCubes: chosen.dailyCubes,
      weeklyTrend: chosen.weeklyTrend,
      periods: chosen.periods,
      globalCounts: {
        ...summary.globalCounts,
        allDbRunning: chosen.allDbCount,
        nfcrRunning: chosen.nfcrCount,
      },
      dataHealth: chosen.dataHealth,
    };
  }, [summary, recentMonths, selectedMonthScope]);

  const effectiveScopeMonthKey = activeSummary.runningMonthKey;
  const latestAllDataDate = (activeSummary.dailyCubes ?? [])
    .filter((cube) => cube.fcrCount > 0)
    .reduce((latest, cube) => (cube.dateIso > latest ? cube.dateIso : latest), '');
  const latestNfcrDataDate = (activeSummary.dailyCubes ?? [])
    .filter((cube) => Math.max(cube.nfcrCount, cube.nfcrAllDbFlagged) > 0)
    .reduce((latest, cube) => (cube.dateIso > latest ? cube.dateIso : latest), '');
  const summaryHasData =
    activeSummary.globalCounts.allDb4M > 0 || activeSummary.globalCounts.nfcr4M > 0;
  const lastDataUpdateLabel = summaryHasData
    ? new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'Asia/Dhaka',
      }).format(new Date(activeSummary.lastUpdatedAt))
    : 'No data';

  const availableResolvers = useMemo(() => {
    const set = new Set<string>();
    for (const r of summary.periods?.monthly?.irResolvers ?? []) {
      if (r.resolver && r.resolver !== 'Unassigned') set.add(r.resolver);
    }
    for (const r of activeSummary.periods?.monthly?.irResolvers ?? []) {
      if (r.resolver && r.resolver !== 'Unassigned') set.add(r.resolver);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [summary.periods, activeSummary.periods]);

  const handleIssueUpdated = useCallback(async () => {
    const remote = await fetchServerSummary();
    if (remote) {
      const normalized = normalizeSummary(remote.summary);
      setSummary(normalized);
    }
    setDataVersion((v) => v + 1);
  }, []);

  const handleHeaderRefresh = useCallback(async () => {
    if (headerRefreshing) return;
    setHeaderRefreshing(true);
    try {
      const [remote, live] = await Promise.all([
        fetchServerSummary(true),
        fetchLiveSyncFromServer(),
      ]);
      const hasAuthoritativeSummary = Boolean(remote || live);
      const nextSummary = remote?.summary ?? live?.summary ?? null;
      const nextZones = remote?.restrictedZones ?? live?.restrictedZones ?? null;
      if (hasAuthoritativeSummary) {
        setSummary(normalizeSummary(nextSummary));
      }
      if (Array.isArray(nextZones)) {
        setRestrictedZones(nextZones);
        try {
          localStorage.setItem(RESTRICTED_KEY, JSON.stringify(nextZones));
        } catch {
          // ignore
        }
      }
      if (live?.asyncSync) {
        setAsyncSync(live.asyncSync);
        syncInFlightRef.current = live.asyncSync.isRunning;
        setIsSyncing(live.asyncSync.isRunning);
      }
      setDataVersion((v) => v + 1);
      setLiveUpdateToast('Data updated');
    } finally {
      setHeaderRefreshing(false);
    }
  }, [headerRefreshing]);

  const handleOpenResolverDrillDown = (
    resolverName: string,
    startDate: string,
    endDate: string
  ) => {
    const periodLabel =
      startDate && endDate && startDate === endDate
        ? `Date: ${startDate}`
        : activeSummary.periods[period]?.label || activeSummary.runningMonthLabel;
    setResolverModal({
      resolver: resolverName,
      startDate,
      endDate: endDate || startDate,
      periodLabel,
    });
  };

  const handleOpenDbFromSearch = (dbKind: DatabaseKind, queryText: string) => {
    setSearchOpen(false);
    setDbPrefill({
      db: dbKind,
      query: queryText,
      monthKey: '',
      nonce: Date.now(),
    });
    setActiveSection(dbKind === 'all' ? 'db_all' : 'db_nfcr');
  };

  const renderMainContent = () => {
    switch (activeSection) {
      case 'executive':
        return (
          <ExecutiveDashboard
            summary={activeSummary}
            period={period}
            onChangePeriod={setPeriod}
            selectedMonthScope={selectedMonthScope}
            onSelectMonthScope={(scope) => {
              setSelectedMonthScope(scope);
              setResolverModal(null);
            }}
            onSelectAgentIssues={(agentName, dbKind, startDate, endDate, isResolver) =>
              handleSelectAgentIssues(
                agentName,
                dbKind,
                effectiveScopeMonthKey,
                startDate,
                endDate,
                isResolver
              )
            }
            onOpenResolverDrillDown={handleOpenResolverDrillDown}
          />
        );
      case 'ib_ops':
      case 'ir_ops':
      case 'hub_ops':
      case 'shift_reports':
        return (
          <OperationalReportsView
            kind={activeSection}
            summary={activeSummary}
            period={period}
            onChangePeriod={setPeriod}
            selectedMonthScope={selectedMonthScope}
            onSelectMonthScope={(scope) => {
              setSelectedMonthScope(scope);
              setResolverModal(null);
            }}
            onSelectAgentIssues={(agentName, dbKind, startDate, endDate, isResolver) =>
              handleSelectAgentIssues(
                agentName,
                dbKind,
                effectiveScopeMonthKey,
                startDate,
                endDate,
                isResolver
              )
            }
            onOpenResolverDrillDown={handleOpenResolverDrillDown}
          />
        );
      case 'restricted_places':
        return (
          <RestrictedPlacesView
            zones={restrictedZones}
            isAdmin={isAdmin}
            adminEmail={adminEmail}
            onSaveZones={handleSaveRestrictedZones}
          />
        );
      case 'omnia_analyst':
      case 'omnia_executive':
      case 'omnia_predictive':
      case 'omnia_alerts':
      case 'omnia_reports':
        return (
          <OmniaAiView
            subView={activeSection as OmniaSubView}
            summary={activeSummary}
            period={period}
            onChangePeriod={setPeriod}
          />
        );
      case 'db_all':
        return (
          <DatabaseTableView
            db="all"
            availableMonths={summary.availableMonths}
            availableHubs={summary.availableHubs}
            dataVersion={dataVersion}
            prefillFilter={dbPrefill?.db === 'all' ? dbPrefill : null}
            onSelectParcel={(cid, rec, list, index) =>
              setInspectorSelection({ cid, fallbackRecord: rec, navList: list, navIndex: index })
            }
          />
        );
      case 'db_nfcr':
        return (
          <DatabaseTableView
            db="nfcr"
            availableMonths={summary.availableMonths}
            availableHubs={summary.availableHubs}
            dataVersion={dataVersion}
            prefillFilter={dbPrefill?.db === 'nfcr' ? dbPrefill : null}
            onSelectParcel={(cid, rec, list, index) =>
              setInspectorSelection({ cid, fallbackRecord: rec, navList: list, navIndex: index })
            }
          />
        );
      case 'governance':
        return isAdmin ? (
          <GovernanceConsole
            summary={summary}
            syncConfig={syncConfig}
            onUpdateSyncConfig={handleUpdateSyncConfig}
            accessToken={accessToken}
            onReconnectOAuth={() => setAuthModalOpen(true)}
            isSyncing={isSyncing}
            asyncSyncState={asyncSync}
            lastSyncMessage={lastSyncMessage}
            onTriggerSync={runSync}
            onSyncStateStarted={handleExternalSyncStarted}
            onSummaryUpdated={handleSummaryUpdated}
            adminEmail={adminEmail}
          />
        ) : null;
      case 'settings':
        return isAdmin ? (
          <SettingsView
            summary={summary}
            syncConfig={syncConfig}
            onUpdateSyncConfig={handleUpdateSyncConfig}
            adminEmail={adminEmail}
            hasToken={Boolean(accessToken)}
            onReconnectOAuth={() => setAuthModalOpen(true)}
          />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <div className="flex min-h-screen bg-transparent text-[var(--text-main)] transition-colors">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        isAdmin={isAdmin}
        adminEmail={adminEmail}
        onLockClick={() => setAuthModalOpen(true)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        allDbCount4M={summary.globalCounts.allDb4M ?? summary.globalCounts.allDb3M ?? 0}
        nfcrCount4M={summary.globalCounts.nfcr4M ?? summary.globalCounts.nfcr3M ?? 0}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Live Strip: Live Weather + Restricted Places Banner */}
        <TopLiveStrip
          weather={weather}
          weatherLoading={weatherLoading}
          weatherError={weatherError}
          onRefreshWeather={refreshWeather}
          restrictedZones={restrictedZones}
          onOpenRestricted={() => setActiveSection('restricted_places')}
        />

        {/* Balanced 3-Zone Workspace Header with Ctrl+F Lookup Search + Refresh + Light/Dark Toggle */}
        <header className="flex min-h-16 flex-wrap lg:flex-nowrap items-center justify-between gap-3 border-b border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-2 lg:px-6">
          {/* Left Zone: Month Switcher + Latest Date */}
          <div className="flex items-center gap-3 shrink-0 min-w-0 order-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] p-2 text-[var(--text-main)] hover:opacity-80 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="hidden sm:flex items-center gap-2.5 text-[15px] font-bold text-[var(--text-muted)] whitespace-nowrap">
              {recentMonths.length >= 2 ? (
                <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-1">
                  {recentMonths.map((rm, idx) => {
                    const isSelected =
                      selectedMonthScope === rm.monthKey ||
                      (selectedMonthScope === 'latest' && idx === 0);
                    return (
                      <button
                        key={rm.monthKey}
                        type="button"
                        onClick={() => {
                          setSelectedMonthScope(rm.monthKey);
                          setResolverModal(null);
                        }}
                        className={`rounded-md px-3 py-1 text-sm font-bold transition-colors whitespace-nowrap shrink-0 ${
                          isSelected
                            ? 'bg-[#00b96b] text-white'
                            : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                        }`}
                      >
                        {rm.monthLabel}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <span className="text-base font-extrabold text-[var(--text-main)]">{activeSummary.runningMonthLabel}</span>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-sm font-bold text-[var(--text-sub)]">
                Latest: {activeSummary.latestDateIso || 'No Data'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-xs font-bold text-[var(--text-muted)]">
                All: {latestAllDataDate || '—'} · NFCR: {latestNfcrDataDate || '—'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-xs font-bold text-[var(--text-muted)]">
                Data updated: {lastDataUpdateLabel} (Dhaka)
              </span>
            </div>
          </div>

          {/* Center Zone: Global Search */}
          <div className="order-3 lg:order-2 flex w-full lg:w-auto flex-1 items-center justify-center min-w-[220px]">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSearchOpen(true);
              }}
              className="flex w-full max-w-xl items-center overflow-hidden rounded-lg border border-[var(--border-main)] bg-[var(--bg-input)] transition-colors focus-within:border-[#00b96b]"
            >
              <select
                value={headerSearchMode}
                onChange={(e) => setHeaderSearchMode(e.target.value as SearchMode)}
                aria-label="Global Search Field"
                className="h-10 shrink-0 border-r border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 text-xs sm:text-sm font-bold text-[var(--text-main)] focus:outline-none"
              >
                <option value="universal">All Fields</option>
                <option value="cid">CID</option>
                <option value="phone">Phone</option>
                <option value="merchant">Merchant ID</option>
                <option value="hub">Hub</option>
                <option value="agent">Agent / IR</option>
              </select>
              <div className="relative flex min-w-0 flex-1 items-center">
                <Search className="ml-2.5 h-4 w-4 shrink-0 text-[#00b96b] dark:text-[#00b96b]" />
                <input
                  type="text"
                  value={headerSearchQuery}
                  onChange={(e) => setHeaderSearchQuery(e.target.value)}
                  placeholder="Global Search CID, Phone, Merchant ID, Hub, Agent..."
                  className="h-10 w-full min-w-0 bg-transparent px-3 text-[15px] font-semibold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                title="Open Global Search (Ctrl+F or F)"
                className="mr-1.5 hidden sm:inline-flex shrink-0 items-center rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-xs font-bold text-[var(--text-sub)] hover:text-[var(--text-main)]"
              >
                Ctrl+F
              </button>
            </form>
          </div>

          {/* Right Zone: Refresh + Theme Toggle */}
          <div className="order-2 lg:order-3 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={handleHeaderRefresh}
              disabled={headerRefreshing}
              title="Refresh live operational metrics and database views"
              aria-label="Refresh dashboard data"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3.5 py-2 text-sm font-bold text-[var(--text-main)] transition-colors hover:border-[#00b96b]/60 disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`h-4 w-4 text-[#00b96b] ${headerRefreshing ? 'animate-spin' : ''}`} />
              <span className="hidden md:inline">{headerRefreshing ? 'Refreshing' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3.5 py-2 text-sm font-bold text-[var(--text-main)] transition-colors hover:border-[#00b96b]/60 whitespace-nowrap"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-4 w-4 text-amber-400" />
                  <span className="hidden md:inline">Light</span>
                </>
              ) : (
                <>
                  <Moon className="h-4 w-4 text-slate-700" />
                  <span className="hidden md:inline">Dark</span>
                </>
              )}
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <div className="w-full max-w-[1780px] mx-auto">{renderMainContent()}</div>
        </main>
      </div>

      {/* Lookup Search Modal (4 Months Server PostgreSQL) */}
      <SearchLookupModal
        open={searchOpen}
        initialQuery={headerSearchQuery}
        initialMode={headerSearchMode}
        onClose={() => setSearchOpen(false)}
        onSelectParcel={(cid, fallbackRecord) => {
          setSearchOpen(false);
          setInspectorSelection({ cid, fallbackRecord: fallbackRecord ?? undefined });
        }}
        onOpenInDb={handleOpenDbFromSearch}
      />

      {/* Issue Resolver Drill-Down Modal (Dedicated NFCR Resolver Ticket Inspector) */}
      <ResolverDrillDownModal
        resolver={resolverModal?.resolver ?? null}
        startDate={resolverModal?.startDate ?? ''}
        endDate={resolverModal?.endDate ?? ''}
        monthKey={effectiveScopeMonthKey}
        periodLabel={resolverModal?.periodLabel ?? ''}
        dataVersion={dataVersion}
        onClose={() => setResolverModal(null)}
        onOpenInFullNfcrDb={(resolverName, startDate, endDate, mk) => {
          setResolverModal(null);
          handleSelectAgentIssues(
            resolverName,
            'nfcr',
            mk || effectiveScopeMonthKey,
            startDate,
            endDate,
            true
          );
        }}
        onSelectParcel={(cid, rec, list, index) =>
          setInspectorSelection({ cid, fallbackRecord: rec, navList: list, navIndex: index })
        }
      />

      {/* Unified Modern 360° Consignment Inspector & Workflow Modal */}
      {(() => {
        const navList = inspectorSelection?.navList;
        const navIndex = typeof inspectorSelection?.navIndex === 'number' ? inspectorSelection.navIndex : -1;
        const canGoPrev = Boolean(navList && navIndex > 0);
        const canGoNext = Boolean(navList && navIndex >= 0 && navIndex < navList.length - 1);
        const stepParcel = (delta: -1 | 1) => {
          if (!navList || navIndex < 0) return;
          const nextIdx = navIndex + delta;
          if (nextIdx < 0 || nextIdx >= navList.length) return;
          const rec = navList[nextIdx];
          setInspectorSelection({
            cid: rec.cid || '',
            fallbackRecord: rec,
            navList,
            navIndex: nextIdx,
          });
        };
        return (
          <ParcelInspectorModal
            cid={inspectorSelection?.cid ?? null}
            fallbackRecord={inspectorSelection?.fallbackRecord ?? null}
            isAdmin={isAdmin}
            adminEmail={adminEmail}
            restrictedZones={restrictedZones}
            availableResolvers={availableResolvers}
            canGoPrev={canGoPrev}
            canGoNext={canGoNext}
            onPrevParcel={navList ? () => stepParcel(-1) : undefined}
            onNextParcel={navList ? () => stepParcel(1) : undefined}
            navPositionLabel={navList && navIndex >= 0 ? `${navIndex + 1}/${navList.length}` : undefined}
            onClose={() => setInspectorSelection(null)}
            onFilterByAgent={(agentName, dbKind) =>
              handleSelectAgentIssues(agentName, dbKind, effectiveScopeMonthKey, undefined, undefined, false)
            }
            onIssueUpdated={handleIssueUpdated}
            onSelectCid={(nextCid) => setInspectorSelection({ cid: nextCid })}
          />
        );
      })()}

      {/* Admin / Supervisor Lock Gate Modal */}
      <AdminAuthModal
        open={authModalOpen}
        isAdmin={isAdmin}
        adminEmail={adminEmail}
        hasToken={Boolean(accessToken)}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
        onSignOut={handleSignOut}
      />

      {/* Non-intrusive Live Update Toast */}
      {liveUpdateToast && (
        <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2.5 rounded-lg border border-[#00b96b]/50 bg-[var(--bg-surface)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] shadow-lg">
          <CheckCircle2 className="h-4 w-4 text-[#00b96b]" />
          <span>{liveUpdateToast}</span>
          <button
            type="button"
            onClick={() => setLiveUpdateToast(null)}
            aria-label="Dismiss update notification"
            className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
