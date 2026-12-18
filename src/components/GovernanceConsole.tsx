import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { downloadJson } from '../services/csvExport';
import {
  getSupervisorList,
  inspectGoogleSheet,
  isPrimaryAdminEmail,
  PRIMARY_ADMIN_EMAIL,
  saveSupervisorsToServer,
  verifyAdminWithServer,
  type SheetInspectionResult,
} from '../services/googleAuthService';
import {
  clearServerDatabase,
  deleteServerMonth,
  deleteServerScope,
  discoverMasterSheet,
  exportServerBackup,
  exportServerCsvBackup,
  fetchServerHealth,
  fetchServerSyncStatus,
  importServerBackup,
  importServerCsv,
  pruneServerMonths,
  resetServerSyncLock,
  triggerTestServerSync,
  type ServerHealthSnapshot,
} from '../services/serverSyncClient';
import { formatMonthLabel, getCurrentMonthKey, getLastNMonthKeys } from '../utils/datePeriod';
import type {
  AsyncSyncState,
  DatabaseKind,
  MasterDiscoveryResponse,
  RunningMonthSummary,
  ServerSyncStatus,
  SheetTabMapping,
  SyncConfig,
} from '../types/ops';

interface GovernanceConsoleProps {
  summary: RunningMonthSummary;
  syncConfig: SyncConfig;
  onUpdateSyncConfig: (cfg: SyncConfig) => void;
  accessToken: string | null;
  onReconnectOAuth: () => void;
  isSyncing: boolean;
  asyncSyncState?: AsyncSyncState | null;
  lastSyncMessage: string | null;
  onTriggerSync: (forceFull?: boolean) => Promise<void>;
  onSyncStateStarted?: (st: AsyncSyncState, msg?: string) => void;
  onSummaryUpdated: (s: RunningMonthSummary | null) => void;
  adminEmail: string | null;
}

type ConfirmAction =
  | { type: 'month'; monthKey: string }
  | { type: 'clear-data' }
  | { type: 'clear-all' };

export const GovernanceConsole: React.FC<GovernanceConsoleProps> = ({
  summary,
  syncConfig,
  onUpdateSyncConfig,
  accessToken,
  onReconnectOAuth,
  isSyncing,
  asyncSyncState,
  lastSyncMessage,
  onTriggerSync,
  onSyncStateStarted,
  onSummaryUpdated,
  adminEmail,
}) => {
  const isPrimaryAdmin = isPrimaryAdminEmail(adminEmail);

  // Master Link Auto-Discovery State (4-Month Window: Running + 3 Previous Months)
  const [masterSheetUrl, setMasterSheetUrl] = useState(syncConfig.masterSheetUrl ?? '');
  const [masterAutoSync, setMasterAutoSync] = useState(true);
  const [discoveringMaster, setDiscoveringMaster] = useState(false);
  const [discoveryResult, setDiscoveryResult] = useState<MasterDiscoveryResponse | null>(null);
  const [discoveryNotice, setDiscoveryNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setMasterSheetUrl(syncConfig.masterSheetUrl ?? '');
  }, [syncConfig.masterSheetUrl]);

  // Month-Wise 2-Sheet Pair Builder State (4-Month Rolling Window: Running + 3 Previous Months)
  const currentMonth = getCurrentMonthKey();
  const quickMonths = useMemo(() => getLastNMonthKeys(currentMonth, 4).reverse(), [currentMonth]);
  const allowed4MSet = useMemo(() => new Set(quickMonths), [quickMonths]);
  const [pairMonthKey, setPairMonthKey] = useState<string>(currentMonth);
  const [allSheetUrl, setAllSheetUrl] = useState('');
  const [nfcrSheetUrl, setNfcrSheetUrl] = useState('');
  const [pairAllInspection, setPairAllInspection] = useState<SheetInspectionResult | null>(null);
  const [pairNfcrInspection, setPairNfcrInspection] = useState<SheetInspectionResult | null>(null);
  const [pairAllTabIdx, setPairAllTabIdx] = useState<number>(0);
  const [pairNfcrTabIdx, setPairNfcrTabIdx] = useState<number>(0);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairMessage, setPairMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Single Workbook Auto-Detect State
  const [sheetUrlInput, setSheetUrlInput] = useState(syncConfig.spreadsheetUrl);
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<SheetInspectionResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // Whitelist & Backups
  const [supervisors, setSupervisors] = useState<string[]>(getSupervisorList);
  const [newSupervisor, setNewSupervisor] = useState('');
  const [savingSupervisors, setSavingSupervisors] = useState(false);
  const [supervisorNotice, setSupervisorNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const activeEmail = adminEmail || PRIMARY_ADMIN_EMAIL;
    let cancelled = false;
    verifyAdminWithServer(activeEmail).then((res) => {
      if (!cancelled && res.authorized && res.supervisors.length > 0) {
        setSupervisors(res.supervisors);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [adminEmail]);

  const [csvDbKind, setCsvDbKind] = useState<DatabaseKind>('all');
  const [csvMonthKey, setCsvMonthKey] = useState(currentMonth);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmAction | null>(null);
  const [wipingDb, setWipingDb] = useState(false);
  const [removingTabKey, setRemovingTabKey] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [serverSync, setServerSync] = useState<ServerSyncStatus | null>(null);
  const [testingServerSync, setTestingServerSync] = useState(false);
  const [copiedBotEmail, setCopiedBotEmail] = useState(false);
  const [healthInfo, setHealthInfo] = useState<ServerHealthSnapshot | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [resettingLock, setResettingLock] = useState(false);

  const refreshHealth = async () => {
    setCheckingHealth(true);
    try {
      const h = await fetchServerHealth();
      if (h) setHealthInfo(h);
    } finally {
      setCheckingHealth(false);
    }
  };

  useEffect(() => {
    refreshHealth();
  }, []);

  const jsonInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);

  const activeBotEmail =
    serverSync?.serviceAccountEmail ||
    asyncSyncState?.botEmail ||
    discoveryResult?.botEmail ||
    '';

  const handleCopyBotEmail = async () => {
    if (!activeBotEmail) return;
    try {
      await navigator.clipboard.writeText(activeBotEmail);
      setCopiedBotEmail(true);
      setTimeout(() => setCopiedBotEmail(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  useEffect(() => {
    const activeEmail = adminEmail || PRIMARY_ADMIN_EMAIL;
    let cancelled = false;
    fetchServerSyncStatus(activeEmail).then((status) => {
      if (!cancelled && status) setServerSync(status);
    });
    return () => {
      cancelled = true;
    };
  }, [adminEmail, syncConfig.tabs]);

  const handleDiscoverMaster = async () => {
    if (discoveringMaster || isSyncing || wipingDb) return;
    const url = masterSheetUrl.trim();
    if (!url) {
      setDiscoveryNotice({ type: 'err', text: 'Paste a Master Google Sheet URL first.' });
      return;
    }
    setDiscoveringMaster(true);
    setDiscoveryNotice(null);
    try {
      const res = await discoverMasterSheet({
        adminEmail: adminEmail || PRIMARY_ADMIN_EMAIL,
        masterSheetUrl: url,
        accessToken,
        autoSync: masterAutoSync,
      });
      setDiscoveryResult(res);
      if (!res.ok) {
        setDiscoveryNotice({
          type: 'err',
          text: res.error || 'Failed to discover monthly links from Master Sheet.',
        });
        return;
      }

      if (res.syncConfig) {
        onUpdateSyncConfig(res.syncConfig);
      }
      onSummaryUpdated(res.summary ?? null);

      const count = res.discoveredTabs.length;
      const deniedIds = res.deniedSpreadsheetIds ?? [];
      const botTargetLabel =
        res.botEmail || activeBotEmail || 'your Google Service Account (GOOGLE_CLIENT_EMAIL)';
      const deniedHint =
        deniedIds.length > 0
          ? ` 403 Permission Denied on child Spreadsheet ID(s): ${deniedIds.join(', ')} — share Viewer access with ${botTargetLabel}.`
          : '';
      if (count === 0) {
        setDiscoveryNotice({
          type: 'err',
          text: res.needsSharing
            ? res.error ||
              `403 Permission Denied on Master Spreadsheet ID "${res.masterSpreadsheetId}" — share "Viewer" access with ${botTargetLabel}.`
            : `Scanned ${res.rawLinksFound} link(s), but none matched the active 4-month window (${formatMonthLabel(quickMonths[quickMonths.length - 1])} – ${formatMonthLabel(quickMonths[0])}).${deniedHint}`,
        });
      } else {
        const autoMsg = res.autoSyncStarted
          ? 'Strict 1-by-1 Flash Sync started automatically.'
          : masterAutoSync
            ? 'Sync queue busy or skipped; trigger Full Re-Sync (4M) below.'
            : 'Discovered slots saved to registry.';
        setDiscoveryNotice({
          type: deniedIds.length > 0 ? 'err' : 'ok',
          text: `Discovered ${count} monthly sheet tab(s) from "${res.masterTitle || 'Master Sheet'}" (${res.rawLinksFound} raw links, ${res.skippedOutsideWindow} outside 4M). ${autoMsg}${deniedHint}`,
        });
        if (res.autoSyncStarted && res.syncState && onSyncStateStarted) {
          onSyncStateStarted(
            res.syncState,
            `Master Discovery mapped ${count} tab(s) · Strict 1-by-1 Flash Sync started...`
          );
        }
      }
    } finally {
      setDiscoveringMaster(false);
    }
  };

  const handleTestServerSync = async () => {
    if (testingServerSync || isSyncing) return;
    setTestingServerSync(true);
    try {
      const res = await triggerTestServerSync(adminEmail || PRIMARY_ADMIN_EMAIL);
      if (res?.serverSync) setServerSync(res.serverSync);
      if (res?.asyncSync?.isRunning && onSyncStateStarted) {
        onSyncStateStarted(res.asyncSync, 'Server Tail-Sync started cleanly...');
      }
      if (res?.ok) {
        onSummaryUpdated(res.summary ?? null);
      }
    } finally {
      setTestingServerSync(false);
    }
  };

  const cleanupRemovedTabs = async (removedTabs: SheetTabMapping[], nextConfig: SyncConfig) => {
    if (removedTabs.length === 0) return;
    const activeAdmin = adminEmail || PRIMARY_ADMIN_EMAIL;
    let latestSummary: RunningMonthSummary | null = null;
    let summaryUpdated = false;
    let totalServerDel = 0;

    for (const removedTab of removedTabs) {
      const sheetId = removedTab.spreadsheetId || nextConfig.spreadsheetId || syncConfig.spreadsheetId || 'workbook';
      const sourceTabKey = `${sheetId}::${removedTab.title}::${removedTab.database}::${removedTab.monthKey}`;
      const res = await deleteServerScope({
        adminEmail: activeAdmin,
        db: removedTab.database,
        monthKey: removedTab.monthKey,
        sourceTabKey,
        syncConfig: nextConfig,
      });
      if (res.ok) {
        latestSummary = res.summary ?? null;
        summaryUpdated = true;
      }
      totalServerDel += res.deletedCount ?? 0;
    }

    if (summaryUpdated) {
      onSummaryUpdated(latestSummary);
    }

    const tabLabels = removedTabs.map((t) => `${t.title} (${formatMonthLabel(t.monthKey)})`).join(', ');
    setCleanupNotice(
      `Cleaned up ${tabLabels}: removed ${totalServerDel.toLocaleString()} PostgreSQL row(s).`
    );
  };

  const upsertMonthPairTabs = async (newMappings: SheetTabMapping[]) => {
    const existingInWindow: SheetTabMapping[] = [];
    const replacedTabs: SheetTabMapping[] = [];

    for (const old of syncConfig.tabs) {
      if (!allowed4MSet.has(old.monthKey)) {
        replacedTabs.push(old);
      } else {
        existingInWindow.push(old);
      }
    }

    for (const m of newMappings) {
      if (!allowed4MSet.has(m.monthKey)) continue;
      const idx = existingInWindow.findIndex(
        (t) => t.monthKey === m.monthKey && t.database === m.database
      );
      if (idx >= 0) {
        const old = existingInWindow[idx];
        if (
          old.spreadsheetId !== m.spreadsheetId ||
          old.sheetId !== m.sheetId ||
          old.title !== m.title
        ) {
          replacedTabs.push(old);
        }
        existingInWindow[idx] = m;
      } else {
        existingInWindow.push(m);
      }
    }
    existingInWindow.sort(
      (a, b) => b.monthKey.localeCompare(a.monthKey) || a.database.localeCompare(b.database)
    );
    const nextConfig: SyncConfig = {
      ...syncConfig,
      spreadsheetId: syncConfig.spreadsheetId || newMappings[0]?.spreadsheetId || '',
      spreadsheetUrl: syncConfig.spreadsheetUrl || newMappings[0]?.spreadsheetUrl || '',
      spreadsheetTitle: syncConfig.spreadsheetTitle || newMappings[0]?.spreadsheetTitle || 'Month-Wise Sheets',
      tabs: existingInWindow,
    };
    onUpdateSyncConfig(nextConfig);
    if (replacedTabs.length > 0) {
      await cleanupRemovedTabs(replacedTabs, nextConfig);
    }
  };

  const handleInspectAndAddPair = async () => {
    setPairMessage(null);
    if (!allowed4MSet.has(pairMonthKey)) {
      const oldestAllowed = quickMonths[quickMonths.length - 1];
      setPairMessage({
        type: 'err',
        text: `4-Month Rolling Window active: select ${formatMonthLabel(oldestAllowed)} through ${formatMonthLabel(currentMonth)}.`,
      });
      return;
    }
    if (!accessToken) {
      setPairMessage({ type: 'err', text: 'OAuth token unavailable. Reconnect Google Sign-In first.' });
      return;
    }
    if (!allSheetUrl.trim() && !nfcrSheetUrl.trim()) {
      setPairMessage({ type: 'err', text: 'Paste at least one Google Sheet URL for All DB or NFCR DB.' });
      return;
    }
    setPairBusy(true);
    try {
      const [allRes, nfcrRes] = await Promise.all([
        allSheetUrl.trim() ? inspectGoogleSheet(allSheetUrl, accessToken) : Promise.resolve(null),
        nfcrSheetUrl.trim() ? inspectGoogleSheet(nfcrSheetUrl, accessToken) : Promise.resolve(null),
      ]);

      if (allRes) setPairAllInspection(allRes);
      if (nfcrRes) setPairNfcrInspection(nfcrRes);

      const errors: string[] = [];
      const toAdd: SheetTabMapping[] = [];
      const isLocked = pairMonthKey !== currentMonth;

      if (allRes) {
        if (allRes.permissionStatus !== 'Verified (Viewer/Editor)' || allRes.tabs.length === 0) {
          errors.push(`All DB Sheet: ${allRes.permissionStatus}`);
        } else {
          const preferredIdx = Math.max(
            0,
            allRes.tabs.findIndex((t) => t.database === 'all')
          );
          setPairAllTabIdx(preferredIdx);
          const chosen = allRes.tabs[preferredIdx] ?? allRes.tabs[0];
          toAdd.push({
            ...chosen,
            database: 'all',
            monthKey: pairMonthKey,
            locked: isLocked,
          });
        }
      }

      if (nfcrRes) {
        if (nfcrRes.permissionStatus !== 'Verified (Viewer/Editor)' || nfcrRes.tabs.length === 0) {
          errors.push(`NFCR DB Sheet: ${nfcrRes.permissionStatus}`);
        } else {
          const preferredIdx = Math.max(
            0,
            nfcrRes.tabs.findIndex((t) => t.database === 'nfcr')
          );
          setPairNfcrTabIdx(preferredIdx);
          const chosen = nfcrRes.tabs[preferredIdx] ?? nfcrRes.tabs[0];
          toAdd.push({
            ...chosen,
            database: 'nfcr',
            monthKey: pairMonthKey,
            locked: isLocked,
          });
        }
      }

      if (toAdd.length > 0) {
        await upsertMonthPairTabs(toAdd);
      }

      if (errors.length > 0) {
        setPairMessage({ type: 'err', text: errors.join(' · ') });
      } else {
        setPairMessage({
          type: 'ok',
          text: `Added ${toAdd.length} sheet(s) for ${formatMonthLabel(pairMonthKey)} (${isLocked ? 'Historical Locked' : 'Running Month Tail-Sync'}).`,
        });
      }
    } catch (err) {
      setPairMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to inspect month sheets',
      });
    } finally {
      setPairBusy(false);
    }
  };

  const handleApplySelectedPairTab = async (db: DatabaseKind, tabIdx: number) => {
    const src = db === 'all' ? pairAllInspection : pairNfcrInspection;
    if (!src || !src.tabs[tabIdx]) return;
    if (db === 'all') setPairAllTabIdx(tabIdx);
    else setPairNfcrTabIdx(tabIdx);
    await upsertMonthPairTabs([
      {
        ...src.tabs[tabIdx],
        database: db,
        monthKey: pairMonthKey,
        locked: pairMonthKey !== currentMonth,
      },
    ]);
  };

  const handleInspectSheet = async () => {
    setInspectError(null);
    if (!accessToken) {
      setInspectError('OAuth token unavailable. Reconnect Google Sign-In first.');
      return;
    }
    setInspecting(true);
    try {
      const res = await inspectGoogleSheet(sheetUrlInput, accessToken);
      setInspection(res);
      if (res.permissionStatus === 'Verified (Viewer/Editor)') {
        const inWindowTabs = res.tabs.filter((t) => allowed4MSet.has(t.monthKey));
        const excludedCount = res.tabs.length - inWindowTabs.length;
        const nextConfig: SyncConfig = {
          ...syncConfig,
          spreadsheetUrl: sheetUrlInput.trim(),
          spreadsheetId: res.spreadsheetId,
          spreadsheetTitle: res.title,
          tabs: inWindowTabs,
        };
        const newKeys = new Set(
          inWindowTabs.map((t) => `${t.spreadsheetId}::${t.title}::${t.database}::${t.monthKey}`)
        );
        const removedTabs = syncConfig.tabs.filter(
          (old) => !newKeys.has(`${old.spreadsheetId}::${old.title}::${old.database}::${old.monthKey}`)
        );
        onUpdateSyncConfig(nextConfig);
        if (removedTabs.length > 0) {
          await cleanupRemovedTabs(removedTabs, nextConfig);
        }
        if (excludedCount > 0) {
          setCleanupNotice(
            `Auto-excluded ${excludedCount} sheet tab(s) outside the 4-month rolling window (${formatMonthLabel(quickMonths[quickMonths.length - 1])} – ${formatMonthLabel(quickMonths[0])}).`
          );
        }
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Inspection failed');
    } finally {
      setInspecting(false);
    }
  };

  const handleTabChange = (idx: number, patch: Partial<SheetTabMapping>) => {
    const nextTabs = syncConfig.tabs.map((t, i) => (i === idx ? { ...t, ...patch } : t));
    onUpdateSyncConfig({ ...syncConfig, tabs: nextTabs });
  };

  const handleRemoveTab = async (idx: number) => {
    const removedTab = syncConfig.tabs[idx];
    if (!removedTab || removingTabKey) return;
    const rowKey = `${removedTab.spreadsheetId}_${removedTab.sheetId}_${removedTab.title}_${idx}`;
    setRemovingTabKey(rowKey);
    setCleanupNotice(`Removing ${removedTab.title} (${formatMonthLabel(removedTab.monthKey)}) and deleting PostgreSQL rows...`);
    try {
      const nextTabs = syncConfig.tabs.filter((_, i) => i !== idx);
      const nextConfig: SyncConfig = {
        ...syncConfig,
        spreadsheetId: nextTabs.length === 0 ? '' : syncConfig.spreadsheetId,
        spreadsheetUrl: nextTabs.length === 0 ? '' : syncConfig.spreadsheetUrl,
        spreadsheetTitle: nextTabs.length === 0 ? '' : syncConfig.spreadsheetTitle,
        tabs: nextTabs,
      };
      onUpdateSyncConfig(nextConfig);
      await cleanupRemovedTabs([removedTab], nextConfig);
    } catch (err) {
      setCleanupNotice(err instanceof Error ? err.message : 'Failed to clean up removed sheet data');
    } finally {
      setRemovingTabKey(null);
    }
  };

  const handleAddSupervisor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPrimaryAdmin) {
      setSupervisorNotice({
        type: 'err',
        text: `Primary Admin Only: Only ${PRIMARY_ADMIN_EMAIL} can modify the supervisor whitelist.`,
      });
      return;
    }
    const clean = newSupervisor.trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setSupervisorNotice({ type: 'err', text: 'Enter a valid email address.' });
      return;
    }
    if (supervisors.includes(clean)) {
      setSupervisorNotice({ type: 'err', text: `${clean} is already in the whitelist.` });
      return;
    }
    setSavingSupervisors(true);
    setSupervisorNotice(null);
    try {
      const res = await saveSupervisorsToServer(adminEmail || PRIMARY_ADMIN_EMAIL, [...supervisors, clean]);
      setSupervisors(res.supervisors);
      setNewSupervisor('');
      if (res.persistedToCloud) {
        setSupervisorNotice({
          type: 'ok',
          text: `${clean} added & saved to cloud database (can log in from any device).`,
        });
      } else if (res.ok) {
        setSupervisorNotice({
          type: 'ok',
          text: res.error || `${clean} saved locally.`,
        });
      } else {
        setSupervisorNotice({
          type: 'err',
          text: res.error || 'Failed to persist supervisor to cloud.',
        });
      }
    } finally {
      setSavingSupervisors(false);
    }
  };

  const handleRemoveSupervisor = async (email: string) => {
    if (!isPrimaryAdmin || isPrimaryAdminEmail(email) || savingSupervisors) return;
    setSavingSupervisors(true);
    setSupervisorNotice(null);
    try {
      const nextList = supervisors.filter((x) => x !== email);
      const res = await saveSupervisorsToServer(adminEmail || PRIMARY_ADMIN_EMAIL, nextList);
      setSupervisors(res.supervisors);
      if (res.persistedToCloud) {
        setSupervisorNotice({
          type: 'ok',
          text: `${email} removed from cloud supervisor whitelist.`,
        });
      } else if (res.ok) {
        setSupervisorNotice({
          type: 'ok',
          text: res.error || `${email} removed locally.`,
        });
      } else {
        setSupervisorNotice({
          type: 'err',
          text: res.error || 'Failed to update supervisor list on server.',
        });
      }
    } finally {
      setSavingSupervisors(false);
    }
  };

  const handleExportBackup = async () => {
    setBackupStatus('Streaming 4-month JSON backup snapshot from server...');
    try {
      const res = await exportServerBackup(adminEmail || PRIMARY_ADMIN_EMAIL);
      if (!res.ok || !res.data) {
        setBackupStatus(res.error || 'Server export failed');
        return;
      }
      downloadJson(`terminal_pg_backup_${summary.runningMonthKey}.json`, res.data);
      const payload = res.data as { allDb?: unknown[]; nfcrDb?: unknown[] };
      setBackupStatus(
        `Exported ${(payload.allDb?.length ?? 0).toLocaleString()} All DB + ${(payload.nfcrDb?.length ?? 0).toLocaleString()} NFCR rows cleanly.`
      );
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleExportCsvBackup = async () => {
    setBackupStatus(`Streaming ${csvDbKind === 'all' ? 'All Database' : 'NFCR Database'} CSV backup...`);
    try {
      const res = await exportServerCsvBackup(adminEmail || PRIMARY_ADMIN_EMAIL, csvDbKind);
      if (!res.ok) {
        setBackupStatus(res.error || 'CSV export failed');
        return;
      }
      setBackupStatus(`Downloaded ${csvDbKind === 'all' ? 'All Database' : 'NFCR Database'} CSV backup.`);
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'CSV export failed');
    }
  };

  const handleResetSyncLock = async () => {
    setResettingLock(true);
    try {
      const res = await resetServerSyncLock(adminEmail || PRIMARY_ADMIN_EMAIL);
      if (res.ok && res.syncState && onSyncStateStarted) {
        onSyncStateStarted(res.syncState, 'Sync lock reset cleanly.');
      }
      setCleanupNotice(res.ok ? 'Server sync lock reset cleanly.' : res.error || 'Failed to reset sync lock.');
      await refreshHealth();
    } finally {
      setResettingLock(false);
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupStatus('Uploading JSON backup directly into PostgreSQL...');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importServerBackup(adminEmail || PRIMARY_ADMIN_EMAIL, parsed);
      if (!res.ok) {
        setBackupStatus(res.error || 'JSON backup import failed');
        return;
      }
      onSummaryUpdated(res.summary ?? null);
      setBackupStatus('JSON backup imported into PostgreSQL and summary rebuilt.');
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'JSON import failed');
    } finally {
      e.target.value = '';
    }
  };

  const handleImportCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupStatus(`Uploading ${file.name} directly to PostgreSQL server...`);
    try {
      const text = await file.text();
      const res = await importServerCsv(adminEmail || PRIMARY_ADMIN_EMAIL, {
        db: csvDbKind,
        monthKey: csvMonthKey,
        csvText: text,
        filename: file.name,
      });
      if (!res.ok) {
        setBackupStatus(res.error || 'CSV import failed');
        return;
      }
      onSummaryUpdated(res.summary ?? null);
      setBackupStatus(
        `Imported ${(res.importedRows ?? 0).toLocaleString()} rows into ${
          csvDbKind === 'all' ? 'All Database' : 'NFCR Database'
        } (${csvMonthKey}).`
      );
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'CSV import failed');
    } finally {
      e.target.value = '';
    }
  };

  const executeConfirmAction = async () => {
    if (!confirmModal || wipingDb || isSyncing) return;
    const activeAdmin = adminEmail || PRIMARY_ADMIN_EMAIL;
    setWipingDb(true);
    try {
      if (confirmModal.type === 'month') {
        const mk = confirmModal.monthKey;
        setBackupStatus(`Deleting ${formatMonthLabel(mk)} (${mk}) from PostgreSQL...`);
        const res = await deleteServerMonth({ adminEmail: activeAdmin, monthKey: mk });
        if (!res.ok) {
          setBackupStatus(res.error || `Failed to delete ${mk}`);
        } else {
          onSummaryUpdated(res.summary ?? null);
          const remainingTabs = syncConfig.tabs.filter((t) => t.monthKey !== mk);
          if (remainingTabs.length !== syncConfig.tabs.length) {
            onUpdateSyncConfig({ ...syncConfig, tabs: remainingTabs });
          }
          setCleanupNotice(
            `Deleted ${formatMonthLabel(mk)} (${(res.deletedCount ?? 0).toLocaleString()} PostgreSQL rows).`
          );
          setBackupStatus(`Month ${formatMonthLabel(mk)} deleted cleanly.`);
        }
      } else {
        const alsoClearLinks = confirmModal.type === 'clear-all';
        setBackupStatus('Truncating PostgreSQL database...');
        const nextConfig: SyncConfig = {
          ...syncConfig,
          autoSyncEnabled: false,
          ...(alsoClearLinks
            ? {
                spreadsheetUrl: '',
                spreadsheetId: '',
                spreadsheetTitle: '',
                masterSheetUrl: '',
                tabs: [],
              }
            : {}),
        };
        onUpdateSyncConfig(nextConfig);
        const res = await clearServerDatabase({ adminEmail: activeAdmin, clearLinks: alsoClearLinks });
        if (!res.ok) {
          setBackupStatus(res.error || 'Database clear failed');
        } else {
          onSummaryUpdated(res.summary ?? null);
          if (alsoClearLinks) {
            setCleanupNotice('Sheet links and all PostgreSQL rows truncated.');
          }
          setBackupStatus(
            `PostgreSQL wiped (${(res.deletedCount ?? 0).toLocaleString()} rows cleared). Auto-Sync paused.`
          );
        }
      }
      setConfirmModal(null);
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setWipingDb(false);
    }
  };

  const handlePruneOutOfWindowTabs = async () => {
    const outOfWindow = syncConfig.tabs.filter((t) => !allowed4MSet.has(t.monthKey));
    const keptTabs = syncConfig.tabs.filter((t) => allowed4MSet.has(t.monthKey));
    const nextConfig: SyncConfig = { ...syncConfig, tabs: keptTabs };
    onUpdateSyncConfig(nextConfig);
    const res = await pruneServerMonths({
      adminEmail: adminEmail || PRIMARY_ADMIN_EMAIL,
      keepMonths: quickMonths,
      syncConfig: nextConfig,
    });
    if (res.ok) onSummaryUpdated(res.summary ?? null);
    setCleanupNotice(
      `Pruned ${outOfWindow.length} out-of-window tab(s) & ${(res.deletedCount ?? 0).toLocaleString()} PostgreSQL row(s) older than 4 months.`
    );
  };

  const dh = summary.dataHealth;
  const syncAgeSec = summary.lastUpdatedAt
    ? Math.max(0, Math.round((Date.now() - summary.lastUpdatedAt) / 1000))
    : null;
  const syncLagLabel =
    syncAgeSec === null
      ? 'Not synced'
      : syncAgeSec < 60
        ? `${syncAgeSec}s ago`
        : syncAgeSec < 3600
          ? `${Math.floor(syncAgeSec / 60)}m ago`
          : `${Math.floor(syncAgeSec / 3600)}h ago`;

  const groupedMonths = useMemo(() => {
    const set = new Set<string>();
    for (const t of syncConfig.tabs) set.add(t.monthKey);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [syncConfig.tabs]);

  const outOfWindowTabsCount = useMemo(
    () => syncConfig.tabs.filter((t) => !allowed4MSet.has(t.monthKey)).length,
    [syncConfig.tabs, allowed4MSet]
  );

  const all4MCount = summary.globalCounts.allDb4M ?? summary.globalCounts.allDb3M ?? 0;
  const nfcr4MCount = summary.globalCounts.nfcr4M ?? summary.globalCounts.nfcr3M ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--text-main)]">Governance Console</h1>
          <div className="mt-0.5 flex items-center gap-2 text-[15px] font-bold text-[var(--text-muted)]">
            <span>Server-Authoritative PostgreSQL Sync (4-Month Rolling), Whitelist &amp; Engine Health</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!accessToken && (
            <button
              type="button"
              onClick={onReconnectOAuth}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-sm font-extrabold text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
            >
              Reconnect Google OAuth
            </button>
          )}
          <button
            type="button"
            disabled={isSyncing || wipingDb || syncConfig.tabs.length === 0}
            onClick={() => onTriggerSync(false)}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-45"
          >
            <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
            {isSyncing ? 'Sync Running (Server)...' : 'Tail-Sync (Running Month)'}
          </button>
          <button
            type="button"
            disabled={isSyncing || wipingDb || syncConfig.tabs.length === 0}
            onClick={() => onTriggerSync(true)}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
          >
            Full Re-Sync (4M)
          </button>
          {(isSyncing || asyncSyncState?.isRunning) && (
            <button
              type="button"
              disabled={resettingLock}
              onClick={handleResetSyncLock}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-extrabold text-amber-800 dark:text-amber-200 hover:bg-amber-500/25 disabled:opacity-45"
            >
              {resettingLock ? 'Resetting...' : 'Reset Sync Lock'}
            </button>
          )}
        </div>
      </div>

      {/* Live Sequential Server Async Sync Progress */}
      {(isSyncing || asyncSyncState?.isRunning) && asyncSyncState && (
        <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-[var(--text-main)]">
            <span>
              {asyncSyncState.mode === 'full' ? 'Full Re-Sync' : 'Tail-Sync'}:{' '}
              {asyncSyncState.currentTab || 'Initializing...'}
              {asyncSyncState.currentDb
                ? ` (${asyncSyncState.currentDb === 'all' ? 'All DB' : 'NFCR'} · ${formatMonthLabel(
                    asyncSyncState.currentMonthKey
                  )})`
                : ''}{' '}
              — {asyncSyncState.phase}
            </span>
            <span className="font-mono tabular-nums text-blue-700 dark:text-blue-300">
              Tab {Math.min(asyncSyncState.tabsCompleted + 1, Math.max(1, asyncSyncState.totalTabs))}/
              {Math.max(1, asyncSyncState.totalTabs)} ·{' '}
              {asyncSyncState.syncedRows.toLocaleString()}
              {asyncSyncState.totalRows > 0 ? ` / ${asyncSyncState.totalRows.toLocaleString()}` : ''} rows
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{
                width:
                  asyncSyncState.totalRows > 0
                    ? `${Math.min(100, Math.max(6, Math.round((asyncSyncState.syncedRows / asyncSyncState.totalRows) * 100)))}%`
                    : '18%',
              }}
            />
          </div>
        </div>
      )}

      {lastSyncMessage && (
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] px-4 py-3 text-sm font-semibold text-[var(--text-sub)]">
          {lastSyncMessage}
        </div>
      )}

      {/* Clear 403 Permission Denied Share Guidance (Admin Only) */}
      {(asyncSyncState?.state === 'needs-sharing' ||
        (asyncSyncState?.permissionDeniedSheets && asyncSyncState.permissionDeniedSheets.length > 0)) && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>403 Permission Denied — Google Sheet Share Required</span>
            </div>
            {activeBotEmail && (
              <button
                type="button"
                onClick={handleCopyBotEmail}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-[var(--bg-surface)] px-3 py-1 text-xs font-bold text-[var(--text-main)] hover:border-amber-500"
              >
                {copiedBotEmail ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                    Copied Bot Email
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Bot Email
                  </>
                )}
              </button>
            )}
          </div>
          <p className="text-xs font-semibold text-[var(--text-sub)]">
            Share <span className="font-bold text-[var(--text-main)]">Viewer</span> permission with{' '}
            <code className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
              {activeBotEmail || 'your Google Service Account (GOOGLE_CLIENT_EMAIL / GOOGLE_SERVICE_ACCOUNT_JSON)'}
            </code>{' '}
            in Google Sheets for:
          </p>
          {asyncSyncState?.permissionDeniedSheets && asyncSyncState.permissionDeniedSheets.length > 0 && (
            <ul className="space-y-1 text-xs font-mono text-[var(--text-main)] tabular-nums">
              {asyncSyncState.permissionDeniedSheets.map((item) => (
                <li key={item.spreadsheetId}>
                  • Spreadsheet ID: <span className="font-bold">{item.spreadsheetId}</span> ({item.title})
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Master Sheet Auto-Discovery (Extracts Smart Chips, Hyperlinks, Formulas & HTML Links) */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Compass className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
                  Master Link Discovery (Auto-Map 4-Month Window)
                </h2>
                <span className="font-mono text-[13px] font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatMonthLabel(quickMonths[quickMonths.length - 1])} – {formatMonthLabel(quickMonths[0])}
                </span>
              </div>
              <p className="text-[13.5px] font-bold text-[var(--text-muted)]">
                Reads Smart Chips, Ctrl+K hyperlinks, text-run URLs, and =HYPERLINK() cells from one Master Sheet via Sheets API v4 grid metadata, then triggers Strict 1-by-1 Flash Sync.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-[13px] font-extrabold text-[var(--text-sub)]">
            <input
              type="checkbox"
              checked={masterAutoSync}
              onChange={(e) => setMasterAutoSync(e.target.checked)}
              className="rounded border-[var(--border-main)]"
            />
            <span>Auto-start 1-by-1 Flash Sync</span>
          </label>
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="url"
              value={masterSheetUrl}
              onChange={(e) => setMasterSheetUrl(e.target.value)}
              placeholder="Paste Master Google Sheet URL (contains monthly All DB & NFCR sheet links)..."
              className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-[15px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={discoveringMaster || isSyncing || wipingDb || !masterSheetUrl.trim()}
            onClick={handleDiscoverMaster}
            className="whitespace-nowrap inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-extrabold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Compass className={`h-4 w-4 ${discoveringMaster ? 'animate-spin' : ''}`} />
            {discoveringMaster ? 'Discovering Links...' : 'Discover Months'}
          </button>
          <button
            type="button"
            disabled={discoveringMaster || isSyncing || wipingDb || (!masterSheetUrl && !syncConfig.masterSheetUrl)}
            onClick={() => {
              setMasterSheetUrl('');
              setDiscoveryNotice(null);
              onUpdateSyncConfig({ ...syncConfig, masterSheetUrl: '' });
            }}
            className="whitespace-nowrap inline-flex shrink-0 items-center justify-center rounded-md border border-[var(--border-main)] px-3 py-2 text-sm font-bold text-[var(--text-sub)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            Remove Master URL
          </button>
        </div>

        {discoveryNotice && (
          <div
            className={`rounded-md border px-3.5 py-2.5 text-[13.5px] font-bold ${
              discoveryNotice.type === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
            }`}
          >
            {discoveryNotice.text}
          </div>
        )}

        {discoveryResult && discoveryResult.discoveredTabs.length > 0 && (
          <div className="overflow-x-auto rounded-md border border-[var(--border-main)]">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                  <th className="px-3 py-2.5">Month</th>
                  <th className="px-3 py-2.5">Database</th>
                  <th className="px-3 py-2.5">Target Sheet / Tab</th>
                  <th className="px-3 py-2.5">Detected Link Format</th>
                  <th className="px-3 py-2.5">Sync Mode</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-main)] font-bold">
                {discoveryResult.discoveredTabs.map((item) => (
                  <tr key={`${item.spreadsheetId}-${item.database}-${item.monthKey}-${item.title}`}>
                    <td className="px-3 py-2 font-mono font-extrabold text-[var(--text-main)] tabular-nums">
                      {formatMonthLabel(item.monthKey)}
                    </td>
                    <td className="px-3 py-2 font-extrabold">
                      <span
                        className={
                          item.database === 'nfcr'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }
                      >
                        {item.database === 'nfcr' ? 'NFCR DB' : 'All DB'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-extrabold text-[var(--text-main)]">{item.title}</div>
                      <div className="text-xs font-semibold text-[var(--text-muted)]">
                        {item.spreadsheetTitle}
                        {item.contextLabel ? ` · ${item.contextLabel}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-[var(--text-sub)]">
                      {item.linkSource}
                    </td>
                    <td className="px-3 py-2 text-[var(--text-sub)]">
                      {item.locked ? 'Locked (Historical)' : 'Active Tail-Sync'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Month-Wise 2-Sheet Pair Builder (All Database + NFCR Database per Month) */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CalendarPlus className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
                  Month-Wise Sheet Database Setup (2 Sheets Per Month)
                </h2>
                <span className="rounded border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-xs font-extrabold text-blue-700 dark:text-blue-300">
                  Active 4M Window: {formatMonthLabel(quickMonths[quickMonths.length - 1])} –{' '}
                  {formatMonthLabel(quickMonths[0])}
                </span>
              </div>
              <p className="text-[13.5px] font-bold text-[var(--text-muted)]">
                4-Month rolling PostgreSQL retention (Running Month + 3 Previous Months) — safe 1-by-1 sequential server sync.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {quickMonths.map((mk, idx) => (
              <button
                key={mk}
                type="button"
                onClick={() => setPairMonthKey(mk)}
                className={`rounded-md border px-2.5 py-1 text-xs font-bold transition-colors ${
                  pairMonthKey === mk
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-[var(--border-main)] bg-[var(--bg-input)] text-[var(--text-sub)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                {formatMonthLabel(mk)} {idx === 0 ? '(Active)' : `(Prev ${idx}M)`}
              </button>
            ))}
            <input
              type="month"
              min={quickMonths[quickMonths.length - 1]}
              max={quickMonths[0]}
              value={pairMonthKey}
              onChange={(e) => setPairMonthKey(e.target.value)}
              className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-2.5 py-1 font-mono text-xs font-bold text-[var(--text-main)]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Sheet 1: All Database */}
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[var(--text-main)]">
                1. All Database Sheet ({formatMonthLabel(pairMonthKey)})
              </span>
              {pairAllInspection && (
                <span
                  className={`rounded border px-2 py-0.5 text-xs font-bold ${
                    pairAllInspection.permissionStatus.startsWith('Verified')
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
                  }`}
                >
                  {pairAllInspection.permissionStatus}
                </span>
              )}
            </div>
            <input
              type="text"
              value={allSheetUrl}
              onChange={(e) => setAllSheetUrl(e.target.value)}
              placeholder="Paste All Database Google Sheet URL..."
              className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-semibold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
            />
            {pairAllInspection && pairAllInspection.tabs.length > 0 && (
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-sub)]">
                <span>Tab:</span>
                <select
                  value={pairAllTabIdx}
                  onChange={(e) => handleApplySelectedPairTab('all', Number(e.target.value))}
                  className="flex-1 rounded border border-[var(--border-main)] bg-[var(--bg-input)] px-2 py-1 text-xs font-bold text-[var(--text-main)]"
                >
                  {pairAllInspection.tabs.map((t, i) => (
                    <option key={t.sheetId} value={i}>
                      {t.title} ({t.rowCount?.toLocaleString() ?? 0} rows)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Sheet 2: NFCR Database */}
          <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[var(--text-main)]">
                2. NFCR Database Sheet ({formatMonthLabel(pairMonthKey)})
              </span>
              {pairNfcrInspection && (
                <span
                  className={`rounded border px-2 py-0.5 text-xs font-bold ${
                    pairNfcrInspection.permissionStatus.startsWith('Verified')
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
                  }`}
                >
                  {pairNfcrInspection.permissionStatus}
                </span>
              )}
            </div>
            <input
              type="text"
              value={nfcrSheetUrl}
              onChange={(e) => setNfcrSheetUrl(e.target.value)}
              placeholder="Paste NFCR Database Google Sheet URL..."
              className="w-full rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-semibold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
            />
            {pairNfcrInspection && pairNfcrInspection.tabs.length > 0 && (
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-sub)]">
                <span>Tab:</span>
                <select
                  value={pairNfcrTabIdx}
                  onChange={(e) => handleApplySelectedPairTab('nfcr', Number(e.target.value))}
                  className="flex-1 rounded border border-[var(--border-main)] bg-[var(--bg-input)] px-2 py-1 text-xs font-bold text-[var(--text-main)]"
                >
                  {pairNfcrInspection.tabs.map((t, i) => (
                    <option key={t.sheetId} value={i}>
                      {t.title} ({t.rowCount?.toLocaleString() ?? 0} rows)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={pairBusy || (!allSheetUrl.trim() && !nfcrSheetUrl.trim())}
            onClick={handleInspectAndAddPair}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {pairBusy
              ? 'Verifying & Mapping...'
              : `Inspect & Add ${formatMonthLabel(pairMonthKey)} Sheets (2 Sheets)`}
          </button>

          {pairMessage && (
            <span
              className={`text-sm font-bold ${
                pairMessage.type === 'ok'
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-red-700 dark:text-red-300'
              }`}
            >
              {pairMessage.text}
            </span>
          )}
        </div>
      </div>

      {/* Configured Month-Wise & Workbook Sheet Registry + Single URL Multi-Tab Auto-Detect */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Connected Sheet Registry &amp; Single-Workbook Auto-Detect
            </h2>
          </div>
          {inspection && (
            <span
              className={`rounded border px-2 py-0.5 text-xs font-extrabold ${
                inspection.permissionStatus.startsWith('Verified')
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
              }`}
            >
              {inspection.permissionStatus}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={sheetUrlInput}
            onChange={(e) => setSheetUrlInput(e.target.value)}
            placeholder="Or paste a single multi-tab Google Sheet URL (auto-detects monthly tabs)"
            className="flex-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleInspectSheet}
            disabled={inspecting || !sheetUrlInput.trim()}
            className="rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-extrabold text-[var(--text-main)] hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
          >
            {inspecting ? 'Checking...' : 'Auto-Detect Multi-Tab Sheet'}
          </button>
        </div>

        {inspectError && (
          <div className="rounded border border-red-500/40 bg-red-500/15 p-3 text-sm font-extrabold text-red-700 dark:text-red-300">
            {inspectError}
          </div>
        )}

        {syncConfig.tabs.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-extrabold text-[var(--text-muted)]">
              <span>
                Active Month Groups: {groupedMonths.map((m) => formatMonthLabel(m)).join(' · ')} ({syncConfig.tabs.length} sheets)
              </span>
              {outOfWindowTabsCount > 0 && isPrimaryAdmin && (
                <button
                  type="button"
                  onClick={handlePruneOutOfWindowTabs}
                  className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-extrabold text-amber-800 dark:text-amber-300 hover:bg-amber-500/25"
                >
                  Prune {outOfWindowTabsCount} Old-Month Sheet(s)
                </button>
              )}
            </div>
            <div className="overflow-x-auto rounded-md border border-[var(--border-main)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-main)] bg-[var(--bg-subtle)] text-[13px] font-extrabold text-[var(--text-sub)]">
                    <th className="px-3 py-2.5">Month</th>
                    <th className="px-3 py-2.5">Spreadsheet / Tab Name</th>
                    <th className="px-3 py-2.5">Target Database</th>
                    <th className="px-3 py-2.5">Sync Mode</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-main)]">
                  {syncConfig.tabs.map((tab, idx) => (
                    <tr key={`${tab.spreadsheetId}_${tab.sheetId}_${tab.title}_${idx}`}>
                      <td className="px-3 py-2.5">
                        <input
                          type="month"
                          value={tab.monthKey}
                          onChange={(e) => handleTabChange(idx, { monthKey: e.target.value })}
                          className="rounded border border-[var(--border-main)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs font-bold text-[var(--text-main)]"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-[var(--text-main)]">{tab.title}</div>
                        {tab.spreadsheetTitle && (
                          <div className="text-xs font-semibold text-[var(--text-muted)]">
                            {tab.spreadsheetTitle}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={tab.database}
                          onChange={(e) =>
                            handleTabChange(idx, { database: e.target.value as DatabaseKind })
                          }
                          className="rounded border border-[var(--border-main)] bg-[var(--bg-input)] px-2.5 py-1 text-xs font-bold text-[var(--text-main)]"
                        >
                          <option value="all">All Database</option>
                          <option value="nfcr">NFCR Database</option>
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-sub)]">
                          <input
                            type="checkbox"
                            checked={tab.locked}
                            onChange={(e) => handleTabChange(idx, { locked: e.target.checked })}
                            className="rounded border-[var(--border-main)]"
                          />
                          {tab.locked ? 'Locked (Historical)' : 'Active Tail-Sync'}
                        </label>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={removingTabKey !== null || isSyncing}
                          onClick={() => handleRemoveTab(idx)}
                          className="text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 disabled:opacity-45"
                          title="Remove sheet and delete PostgreSQL records"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {cleanupNotice && (
          <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{cleanupNotice}</span>
          </div>
        )}

        {/* 24/7 Server-Side Auto-Sync (View-Mode) Status Strip (Admin-Only Copy Bot Email) */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3.5 py-3 text-xs">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-[var(--text-main)]">24/7 Server-Side Sequential Sync:</span>
              <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
              {serverSync?.serviceAccountConfigured || serverSync?.mode === 'service-account' ? (
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  Service Account Primary Active
                </span>
              ) : serverSync?.mode === 'link-viewer' && serverSync.state === 'ok' ? (
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  Active via Link-Viewer CSV
                </span>
              ) : (
                <span className="font-bold text-amber-700 dark:text-amber-400">
                  OAuth / Link-Viewer Fallback (Configure Service Account Secret for 24/7 Sync)
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[var(--text-muted)]">Sync Bot Email:</span>
              <code className="font-mono text-[11px] font-bold text-[var(--text-main)] select-all">
                {activeBotEmail}
              </code>
              <button
                type="button"
                onClick={handleCopyBotEmail}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-bold text-[var(--text-main)] hover:border-emerald-500/60"
              >
                {copiedBotEmail ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy Bot Email
                  </>
                )}
              </button>
            </div>

            {serverSync?.lastMessage && (
              <div className="font-semibold text-[var(--text-muted)]">
                {serverSync.lastMessage}
                {serverSync.lastSuccessAt > 0 && (
                  <span className="ml-2 font-mono tabular-nums">
                    · Last server sync: {new Date(serverSync.lastSuccessAt).toLocaleTimeString()}
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={testingServerSync || isSyncing || syncConfig.tabs.length === 0}
            onClick={handleTestServerSync}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-bold text-[var(--text-main)] hover:border-blue-500/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testingServerSync ? 'animate-spin' : ''}`} />
            {testingServerSync ? 'Starting...' : 'Run Server Tail-Sync'}
          </button>
        </div>

        {/* Auto-Sync Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-main)] pt-3 text-sm font-semibold">
          <label className="inline-flex items-center gap-2 text-[var(--text-sub)]">
            <input
              type="checkbox"
              checked={syncConfig.autoSyncEnabled}
              onChange={(e) =>
                onUpdateSyncConfig({ ...syncConfig, autoSyncEnabled: e.target.checked })
              }
              className="rounded border-[var(--border-main)]"
            />
            <span>Enable Running-Month Tail-Sync Auto-Schedule (pauses when tab hidden)</span>
          </label>

          <div className="flex items-center gap-2">
            <span className="text-[var(--text-muted)]">Interval:</span>
            {([60, 30] as const).map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => onUpdateSyncConfig({ ...syncConfig, autoSyncIntervalSec: sec })}
                className={`rounded border px-3 py-1 font-mono text-xs font-bold ${
                  syncConfig.autoSyncIntervalSec === sec
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-[var(--border-main)] bg-[var(--bg-input)] text-[var(--text-sub)]'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Data Health Diagnostics & Supervisor Whitelist */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Database className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              PostgreSQL Data Health &amp; Storage (4M)
            </h2>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">All Database (4M / Running)</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-[var(--text-main)] tabular-nums">
                {all4MCount.toLocaleString()} / {summary.globalCounts.allDbRunning.toLocaleString()}
              </div>
            </div>
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">NFCR Database (4M / Running)</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-[var(--text-main)] tabular-nums">
                {nfcr4MCount.toLocaleString()} / {summary.globalCounts.nfcrRunning.toLocaleString()}
              </div>
            </div>
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">Missing CIDs (All / NFCR)</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
                {dh.missingCidAllDb} / {dh.missingCidNfcr}
              </div>
            </div>
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">Unassigned NFCR / Missing Hub</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
                {dh.unassignedNfcrCount} / {dh.missingHubCount}
              </div>
            </div>
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">Duplicate CIDs (Running)</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-[var(--text-main)] tabular-nums">
                {dh.duplicateRowsDetected}
              </div>
            </div>
            <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
              <div className="text-[13px] font-bold text-[var(--text-muted)]">Sync Age / Server Duration</div>
              <div className="mt-1 font-mono text-lg font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {syncLagLabel} · {dh.lastSyncDurationMs}ms
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <div className="text-[13px] font-bold text-[var(--text-muted)]">
              Stored Months in PostgreSQL (click trash to delete a single month safely):
            </div>
            {summary.globalCounts.monthsStored.length === 0 ? (
              <div className="text-[13px] font-bold text-[var(--text-muted)]">No months stored yet.</div>
            ) : (
            <div className="flex flex-wrap gap-2">
                {summary.globalCounts.monthsStored.map((mk) => (
                  <div
                    key={mk}
                    className="inline-flex items-center gap-2 rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 py-1 text-[13px] font-extrabold text-[var(--text-main)]"
                  >
                    <span className="font-mono">{formatMonthLabel(mk)}</span>
                    {isPrimaryAdmin && (
                      <button
                        type="button"
                        disabled={isSyncing || wipingDb}
                        onClick={() => setConfirmModal({ type: 'month', monthKey: mk })}
                        className="text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40"
                        title={`Delete ${formatMonthLabel(mk)} data from PostgreSQL`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Supervisor Email Whitelist */}
        <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
                Authorized Supervisor Whitelist
              </h2>
            </div>
            {!isPrimaryAdmin && (
              <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-extrabold text-amber-700 dark:text-amber-300">
                <Lock className="h-3 w-3" />
                Primary Admin Only
              </span>
            )}
          </div>

          {isPrimaryAdmin ? (
            <form onSubmit={handleAddSupervisor} className="flex gap-2">
              <input
                type="email"
                value={newSupervisor}
                onChange={(e) => setNewSupervisor(e.target.value)}
                disabled={savingSupervisors}
                placeholder="supervisor@steadfast.com.bd"
                className="flex-1 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-[15px] font-bold text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={savingSupervisors}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-extrabold text-white hover:bg-blue-500 disabled:opacity-60"
              >
                <UserPlus className="h-4 w-4" />
                {savingSupervisors ? 'Saving...' : 'Add'}
              </button>
            </form>
          ) : (
            <div className="rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)] px-3 py-2 text-[13px] font-bold text-[var(--text-muted)]">
              Only Primary Admin (<span className="font-mono">{PRIMARY_ADMIN_EMAIL}</span>) can add or remove whitelisted supervisors.
            </div>
          )}

          {supervisorNotice && (
            <div
              className={`rounded-md border px-3 py-2 text-[13px] font-bold ${
                supervisorNotice.type === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
              }`}
            >
              {supervisorNotice.text}
            </div>
          )}

          <div className="divide-y divide-[var(--border-main)] rounded-md border border-[var(--border-main)] bg-[var(--bg-subtle)]">
            {supervisors.map((email) => (
              <div key={email} className="flex items-center justify-between px-3.5 py-2.5 text-[15px] font-bold">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[var(--text-main)]">{email}</span>
                  {isPrimaryAdminEmail(email) && (
                    <span className="inline-flex items-center gap-1 text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
                      <Lock className="h-3.5 w-3.5" />
                      Primary Admin
                    </span>
                  )}
                </div>
                {!isPrimaryAdminEmail(email) && isPrimaryAdmin && (
                  <button
                    type="button"
                    disabled={savingSupervisors}
                    onClick={() => handleRemoveSupervisor(email)}
                    className="text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 disabled:opacity-45"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Server Backup Export, CSV/JSON Import & Safe Clear DB */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div>
          <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
            PostgreSQL Backup Export, CSV/JSON Import &amp; Safe Clear
          </h2>
          <p className="mt-0.5 text-[15px] font-bold text-[var(--text-muted)]">
            Export server records as JSON for portable backup, import CSV/JSON straight to PostgreSQL, or safely clear database tables.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSyncing || wipingDb}
            onClick={handleExportBackup}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
          >
            <Download className="h-4 w-4" />
            Export JSON Backup
          </button>

          <button
            type="button"
            disabled={isSyncing || wipingDb}
            onClick={handleExportCsvBackup}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
          >
            <Download className="h-4 w-4" />
            Export {csvDbKind === 'all' ? 'All DB' : 'NFCR'} CSV
          </button>

          <button
            type="button"
            disabled={isSyncing || wipingDb}
            onClick={() => jsonInputRef.current?.click()}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
          >
            <Upload className="h-4 w-4" />
            Import JSON Backup
          </button>
          <input
            ref={jsonInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportJson}
            className="hidden"
          />

          <div className="h-5 w-px bg-[var(--border-main)] hidden sm:block" />

          <select
            value={csvDbKind}
            onChange={(e) => setCsvDbKind(e.target.value as DatabaseKind)}
            className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 text-sm font-extrabold text-[var(--text-main)]"
          >
            <option value="all">CSV Target: All Database</option>
            <option value="nfcr">CSV Target: NFCR Database</option>
          </select>

          <input
            type="month"
            value={csvMonthKey}
            onChange={(e) => setCsvMonthKey(e.target.value)}
            className="rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-2 font-mono text-sm font-extrabold text-[var(--text-main)]"
          />

          <button
            type="button"
            disabled={isSyncing || wipingDb}
            onClick={() => csvInputRef.current?.click()}
            className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md bg-blue-600/15 border border-blue-500/40 px-3.5 py-2 text-sm font-extrabold text-blue-700 dark:text-blue-300 hover:bg-blue-600/25 disabled:opacity-45"
          >
            <Plus className="h-4 w-4" />
            Import CSV Rows
          </button>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleImportCsv}
            className="hidden"
          />

          <div className="flex-1" />

          {isPrimaryAdmin ? (
            <button
              type="button"
              disabled={wipingDb || isSyncing}
              onClick={() => setConfirmModal({ type: 'clear-data' })}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-sm font-extrabold text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-45"
            >
              <Trash2 className="h-4 w-4" />
              Clear DB Data
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[13px] font-bold text-[var(--text-muted)]">
              <Lock className="h-3.5 w-3.5" />
              DB Wipe: Primary Admin Only
            </span>
          )}
        </div>

        {backupStatus && (
          <div className="flex items-center gap-2 text-[15px] font-extrabold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4" />
            <span>{backupStatus}</span>
          </div>
        )}
      </div>

      {/* Schema & Render Check (Engine, SQLite Fallback & 512MB RAM Diagnostics) */}
      <div className="rounded-lg border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-main)]">
              Schema &amp; Render Check
            </h2>
            <p className="text-[14px] font-bold text-[var(--text-muted)]">
              Active storage backend, SQLite fallback diagnostics, and Render 512MB RAM telemetry
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checkingHealth}
              onClick={refreshHealth}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-main)] bg-[var(--bg-input)] px-3 py-1.5 text-xs font-extrabold text-[var(--text-main)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
              Refresh Check
            </button>
            <button
              type="button"
              disabled={resettingLock}
              onClick={handleResetSyncLock}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-extrabold text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
            >
              Reset Sync Lock
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
          <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
            <div className="text-xs font-bold text-[var(--text-muted)]">Storage Engine</div>
            <div className="mt-1 font-mono text-base font-extrabold text-[var(--text-main)]">
              {healthInfo?.storageMode ?? healthInfo?.storageEngine ?? 'Checking...'}
              {healthInfo?.storageEngine && healthInfo.storageEngine !== healthInfo.storageMode
                ? ` (${healthInfo.storageEngine})`
                : ''}
            </div>
          </div>
          <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
            <div className="text-xs font-bold text-[var(--text-muted)]">Render 512MB RAM Usage</div>
            <div className="mt-1 font-mono text-base font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {healthInfo?.memoryRssMb !== undefined
                ? `${healthInfo.memoryRssMb} MB / ${healthInfo.renderRamLimitMb ?? 512} MB RSS`
                : '—'}
            </div>
          </div>
          <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
            <div className="text-xs font-bold text-[var(--text-muted)]">Node Runtime</div>
            <div className="mt-1 font-mono text-base font-extrabold text-[var(--text-main)]">
              {healthInfo?.nodeVersion ?? 'Node 22+'}
            </div>
          </div>
          <div className="rounded border border-[var(--border-main)] bg-[var(--bg-subtle)] p-3">
            <div className="text-xs font-bold text-[var(--text-muted)]">Schema Tables</div>
            <div className="mt-1 font-mono text-xs font-extrabold text-[var(--text-sub)]">
              {(healthInfo?.schemaTables ?? ['ops_meta', 'all_fcr_logs', 'nfcr_logs', 'sync_tab_state', 'issue_actions']).join(', ')}
            </div>
          </div>
        </div>

        {healthInfo?.storageFallbackReason && (
          <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-amber-800 dark:text-amber-300">
            Fallback Reason: <span className="font-mono">{healthInfo.storageFallbackReason}</span>
          </div>
        )}
      </div>

      {/* Confirmation Modal for Month Delete / Clear DB */}
      {confirmModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--border-main)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <h3 className="text-xl font-extrabold tracking-tight text-[var(--text-main)]">
                  {confirmModal.type === 'month'
                    ? `Delete ${formatMonthLabel(confirmModal.monthKey)}?`
                    : 'Clear All PostgreSQL Data?'}
                </h3>
              </div>
              <button
                type="button"
                disabled={wipingDb}
                onClick={() => setConfirmModal(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-[15px] font-bold text-[var(--text-sub)]">
              {confirmModal.type === 'month'
                ? `This permanently deletes all All Database and NFCR records for ${formatMonthLabel(
                    confirmModal.monthKey
                  )} (${confirmModal.monthKey}) from Supabase PostgreSQL and removes its tab sync checkpoint.`
                : confirmModal.type === 'clear-all'
                  ? 'This permanently clears all database rows and sync checkpoints, removes the master and child sheet links, and pauses Auto-Sync.'
                  : 'This permanently clears all database rows and sync checkpoints, preserves sheet links, and pauses Auto-Sync until you trigger sync again.'}
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={wipingDb}
                onClick={() => setConfirmModal(null)}
                className="rounded-md border border-[var(--border-main)] px-3.5 py-2 text-sm font-bold text-[var(--text-sub)] hover:bg-[var(--bg-subtle)]"
              >
                Cancel
              </button>
              {confirmModal.type !== 'month' && (
                <button
                  type="button"
                  disabled={wipingDb}
                  onClick={() => {
                    setConfirmModal({ type: 'clear-all' });
                  }}
                  className={`rounded-md border border-red-500/50 bg-red-500/15 px-3.5 py-2 text-sm font-bold text-red-700 dark:text-red-300 hover:bg-red-500/25 ${
                    confirmModal.type === 'clear-all' ? 'hidden' : ''
                  }`}
                >
                  Wipe Data &amp; Links
                </button>
              )}
              <button
                type="button"
                disabled={wipingDb}
                onClick={executeConfirmAction}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {wipingDb
                  ? 'Deleting...'
                  : confirmModal.type === 'month'
                    ? `Delete ${formatMonthLabel(confirmModal.monthKey)}`
                    : confirmModal.type === 'clear-all'
                      ? 'Confirm Wipe Data & Links'
                      : 'Yes, Clear Database'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
