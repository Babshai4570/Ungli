import { initializeApp, getApps } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { SheetTabMapping } from '../types/ops';
import { classifySheetTab } from '../utils/headerMapper';
import { getCurrentMonthKey } from '../utils/datePeriod';

export const PRIMARY_ADMIN_EMAIL = 'afjal.steadfast@gmail.com';
export const PRIMARY_ADMIN_EMAILS = new Set<string>([PRIMARY_ADMIN_EMAIL]);
const REVOKED_ADMIN_EMAILS = new Set<string>(['skhmafjal@gmail.com']);
const isRevokedAdminEmail = (email: string): boolean => REVOKED_ADMIN_EMAILS.has(email.trim().toLowerCase());
export function isPrimaryAdminEmail(email?: string | null): boolean {
  return PRIMARY_ADMIN_EMAILS.has((email ?? '').trim().toLowerCase());
}
const SUPERVISORS_KEY = 'terminal_supervisor_whitelist_v1';
const CUSTOM_CLIENT_ID_KEY = 'terminal_gis_client_id_v1';
const SESSION_ADMIN_KEY = 'terminal_admin_session_email_v1';
const SCOPES = ['https://www.googleapis.com/auth/spreadsheets.readonly'];

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Strictly in-memory OAuth access token cache
let cachedAccessToken: string | null = null;
let tokenObtainedAt = 0;
let isSigningIn = false;

export function getCustomGisClientId(): string {
  try {
    return (
      localStorage.getItem(CUSTOM_CLIENT_ID_KEY)?.trim() ||
      (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ||
      ''
    );
  } catch {
    return '';
  }
}

export function saveCustomGisClientId(clientId: string): void {
  const clean = clientId.trim();
  if (clean) localStorage.setItem(CUSTOM_CLIENT_ID_KEY, clean);
  else localStorage.removeItem(CUSTOM_CLIENT_ID_KEY);
}

export function getEffectiveGisClientId(): string {
  return getCustomGisClientId() || firebaseConfig.oAuthClientId || '';
}

export function getSessionAdminEmail(): string | null {
  try {
    const email = sessionStorage.getItem(SESSION_ADMIN_KEY)?.trim().toLowerCase() ?? '';
    if (email && isRevokedAdminEmail(email)) {
      sessionStorage.removeItem(SESSION_ADMIN_KEY);
      return null;
    }
    if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
    return null;
  } catch {
    return null;
  }
}

export function setSessionAdminEmail(email: string | null): void {
  try {
    if (email) sessionStorage.setItem(SESSION_ADMIN_KEY, email.trim().toLowerCase());
    else sessionStorage.removeItem(SESSION_ADMIN_KEY);
  } catch {
    // ignore
  }
}

export function getSupervisorList(): string[] {
  try {
    const raw = localStorage.getItem(SUPERVISORS_KEY);
    if (!raw) return Array.from(PRIMARY_ADMIN_EMAILS);
    const parsed = JSON.parse(raw) as string[];
    const set = new Set<string>(PRIMARY_ADMIN_EMAILS);
    for (const email of parsed) {
      const clean = String(email).trim().toLowerCase();
      if (clean && clean.includes('@') && !isRevokedAdminEmail(clean)) set.add(clean);
    }
    return Array.from(set);
  } catch {
    return Array.from(PRIMARY_ADMIN_EMAILS);
  }
}

export function saveSupervisorList(emails: string[]): string[] {
  const set = new Set<string>(PRIMARY_ADMIN_EMAILS);
  for (const e of emails) {
    const clean = e.trim().toLowerCase();
    if (clean && clean.includes('@') && !isRevokedAdminEmail(clean)) set.add(clean);
  }
  const list = Array.from(set);
  localStorage.setItem(SUPERVISORS_KEY, JSON.stringify(list));
  return list;
}

export function isAuthorizedEmail(email: string): boolean {
  const clean = email.trim().toLowerCase();
  return !isRevokedAdminEmail(clean) && getSupervisorList().includes(clean);
}

export async function verifyAdminWithServer(email: string): Promise<{
  authorized: boolean;
  isPrimaryAdmin: boolean;
  role: 'admin' | 'supervisor' | null;
  supervisors: string[];
  source: 'server' | 'local-fallback';
}> {
  const clean = email.trim().toLowerCase();
  if (isRevokedAdminEmail(clean)) {
    return {
      authorized: false,
      isPrimaryAdmin: false,
      role: null,
      supervisors: getSupervisorList(),
      source: 'local-fallback',
    };
  }
  if (!clean || !clean.includes('@')) {
    return {
      authorized: false,
      isPrimaryAdmin: false,
      role: null,
      supervisors: getSupervisorList(),
      source: 'local-fallback',
    };
  }

  try {
    const res = await fetch('/api/ops/verify-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: clean }),
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const json = (await res.json()) as {
        authorized?: boolean;
        isPrimaryAdmin?: boolean;
        role?: 'admin' | 'supervisor' | null;
        supervisors?: string[];
      };
      if (json.authorized) {
        const synced = Array.isArray(json.supervisors)
          ? saveSupervisorList(json.supervisors)
          : saveSupervisorList([...getSupervisorList(), clean]);
        const isPrimary = Boolean(json.isPrimaryAdmin ?? isPrimaryAdminEmail(clean));
        return {
          authorized: true,
          isPrimaryAdmin: isPrimary,
          role: json.role ?? (isPrimary ? 'admin' : 'supervisor'),
          supervisors: synced,
          source: 'server',
        };
      }
      const pruned = saveSupervisorList(getSupervisorList().filter((e) => e !== clean));
      return {
        authorized: false,
        isPrimaryAdmin: false,
        role: null,
        supervisors: pruned,
        source: 'server',
      };
    }
  } catch {
    // Fall back to local cache when server is unreachable
  }

  const localAuth = isAuthorizedEmail(clean);
  const isPrimary = isPrimaryAdminEmail(clean);
  return {
    authorized: localAuth,
    isPrimaryAdmin: localAuth && isPrimary,
    role: localAuth ? (isPrimary ? 'admin' : 'supervisor') : null,
    supervisors: getSupervisorList(),
    source: 'local-fallback',
  };
}

export async function signInSupervisorWithPassword(
  email: string,
  password: string
): Promise<{
  email: string;
  isPrimaryAdmin: boolean;
  role: 'admin' | 'supervisor' | null;
  supervisors: string[];
}> {
  const clean = email.trim().toLowerCase();
  const check = await verifyAdminWithServer(clean);
  if (!check.authorized) {
    throw new Error('Access Denied: Email is not in the Authorized Supervisor Whitelist.');
  }
  await signInWithEmailAndPassword(auth, clean, password);
  setSessionAdminEmail(clean);
  return {
    email: clean,
    isPrimaryAdmin: check.isPrimaryAdmin,
    role: check.role,
    supervisors: check.supervisors,
  };
}

export async function registerWhitelistedSupervisorPassword(
  email: string,
  password: string
): Promise<{
  email: string;
  isPrimaryAdmin: boolean;
  role: 'admin' | 'supervisor' | null;
  supervisors: string[];
}> {
  const clean = email.trim().toLowerCase();
  const check = await verifyAdminWithServer(clean);
  if (!check.authorized) {
    throw new Error('Access Denied: Email must be whitelisted by Primary Admin before setting a password.');
  }
  await createUserWithEmailAndPassword(auth, clean, password);
  setSessionAdminEmail(clean);
  return {
    email: clean,
    isPrimaryAdmin: check.isPrimaryAdmin,
    role: check.role,
    supervisors: check.supervisors,
  };
}

export async function saveSupervisorsToServer(
  adminEmail: string,
  supervisors: string[]
): Promise<{
  ok: boolean;
  supervisors: string[];
  persistedToCloud: boolean;
  error?: string;
}> {
  const localSaved = saveSupervisorList(supervisors);
  const caller = (adminEmail || PRIMARY_ADMIN_EMAIL).trim().toLowerCase();

  try {
    const res = await fetch('/api/ops/supervisors', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Terminal-Admin-Email': caller,
      },
      body: JSON.stringify({ supervisors: localSaved }),
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const json = (await res.json()) as {
        ok?: boolean;
        supervisors?: string[];
        error?: string;
      };
      const synced = Array.isArray(json.supervisors)
        ? saveSupervisorList(json.supervisors)
        : localSaved;
      return { ok: true, supervisors: synced, persistedToCloud: true };
    }
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    return {
      ok: false,
      supervisors: localSaved,
      persistedToCloud: false,
      error: errJson.error || `Server returned HTTP ${res.status}`,
    };
  } catch {
    return {
      ok: true,
      supervisors: localSaved,
      persistedToCloud: false,
      error: 'Saved locally (server unreachable — will sync next time).',
    };
  }
}

export function initGoogleAuthListener(
  onUserChange: (user: User | null, hasToken: boolean) => void
): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      if (!cachedAccessToken) {
        tokenObtainedAt = 0;
      }
      onUserChange(null, Boolean(cachedAccessToken));
      return;
    }
    if (!isSigningIn && !cachedAccessToken) {
      onUserChange(user, false);
    } else {
      onUserChange(user, Boolean(cachedAccessToken));
    }
  });
}

type GisWindow = {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (cfg: {
          client_id: string;
          scope: string;
          hint?: string;
          prompt?: string;
          callback: (resp: { access_token?: string; error?: string; error_description?: string }) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
      };
    };
  };
};

export async function signInViaGisDirect(
  loginHint?: string,
  overrideClientId?: string
): Promise<{ email: string; accessToken: string }> {
  const oauth2 = (window as unknown as GisWindow).google?.accounts?.oauth2;
  const clientId = overrideClientId?.trim() || getEffectiveGisClientId();
  if (!oauth2) {
    throw new Error('Google Identity Services script is not loaded yet. Check your internet connection.');
  }
  if (!clientId) {
    throw new Error('No Google OAuth Client ID configured.');
  }

  return new Promise<{ email: string; accessToken: string }>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: [...SCOPES, 'https://www.googleapis.com/auth/userinfo.email'].join(' '),
      hint: loginHint,
      prompt: 'select_account',
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google OAuth declined'));
          return;
        }
        cachedAccessToken = resp.access_token;
        tokenObtainedAt = Date.now();
        let email = loginHint || PRIMARY_ADMIN_EMAIL;
        try {
          const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${resp.access_token}` },
          });
          if (infoRes.ok) {
            const info = (await infoRes.json()) as { email?: string };
            if (info.email) email = info.email.toLowerCase();
          }
        } catch {
          // keep loginHint fallback
        }
        resolve({ email, accessToken: resp.access_token });
      },
      error_callback: (err) => {
        reject(new Error(err?.message || err?.type || 'Google OAuth popup failed'));
      },
    });
    client.requestAccessToken({ prompt: 'select_account' });
  });
}

export async function signInWithGoogleSheets(
  loginHint?: string,
  includeSheetsScope = false
): Promise<{
  email: string;
  accessToken: string | null;
}> {
  isSigningIn = true;
  try {
    // Prefer direct GIS only when explicitly requesting Sheets OAuth with a custom OAuth Client ID
    const customClientId = getCustomGisClientId();
    if (customClientId && includeSheetsScope) {
      return await signInViaGisDirect(loginHint, customClientId);
    }

    try {
      const provider = new GoogleAuthProvider();
      if (includeSheetsScope) {
        for (const s of SCOPES) provider.addScope(s);
      }
      if (loginHint) {
        provider.setCustomParameters({ login_hint: loginHint, prompt: 'select_account' });
      }
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (credential?.accessToken && includeSheetsScope) {
        cachedAccessToken = credential.accessToken;
        tokenObtainedAt = Date.now();
      }
      return {
        email: (result.user.email || loginHint || PRIMARY_ADMIN_EMAIL).trim().toLowerCase(),
        accessToken: includeSheetsScope ? (credential?.accessToken ?? null) : null,
      };
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (
        includeSheetsScope &&
        (code === 'auth/unauthorized-domain' ||
          code === 'auth/operation-not-supported-in-this-environment')
      ) {
        return await signInViaGisDirect(loginHint);
      }
      throw err;
    }
  } finally {
    isSigningIn = false;
  }
}

/**
 * Attempts silent Google Identity Services (GIS) token refresh when the in-memory
 * access token is near expiry (~48m) so 60s/30s auto-sync stays uninterrupted.
 */
export async function refreshTokenViaGis(loginHint?: string): Promise<string | null> {
  const oauth2 = (window as unknown as GisWindow).google?.accounts?.oauth2;
  const clientId = getEffectiveGisClientId();
  if (!oauth2 || !clientId) return cachedAccessToken;

  return new Promise<string | null>((resolve) => {
    try {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES.join(' '),
        hint: loginHint,
        prompt: '',
        callback: (resp) => {
          if (resp.access_token) {
            cachedAccessToken = resp.access_token;
            tokenObtainedAt = Date.now();
            resolve(resp.access_token);
          } else {
            resolve(cachedAccessToken);
          }
        },
      });
      client.requestAccessToken({ prompt: '' });
    } catch {
      resolve(cachedAccessToken);
    }
  });
}

export async function getValidSheetsToken(loginHint?: string): Promise<string | null> {
  if (cachedAccessToken && Date.now() - tokenObtainedAt < 48 * 60 * 1000) {
    return cachedAccessToken;
  }
  if (cachedAccessToken) {
    return refreshTokenViaGis(loginHint);
  }
  return null;
}

export function getCachedTokenSync(): string | null {
  return cachedAccessToken;
}

export async function signOutGovernance(): Promise<void> {
  cachedAccessToken = null;
  tokenObtainedAt = 0;
  setSessionAdminEmail(null);
  try {
    await signOut(auth);
  } catch {
    // ignore if GIS-only session
  }
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{25,}$/.test(trimmed)) return trimmed;
  return null;
}

export interface SheetInspectionResult {
  spreadsheetId: string;
  title: string;
  permissionStatus: 'Verified (Viewer/Editor)' | 'Denied (No Access)' | 'Invalid URL';
  tabs: SheetTabMapping[];
}

export async function inspectGoogleSheet(
  urlOrId: string,
  accessToken: string
): Promise<SheetInspectionResult> {
  const spreadsheetId = extractSpreadsheetId(urlOrId);
  if (!spreadsheetId) {
    return {
      spreadsheetId: '',
      title: '',
      permissionStatus: 'Invalid URL',
      tabs: [],
    };
  }

  const endpoint = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}?fields=properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)`;

  const res = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (res.status === 401 || res.status === 403) {
    return {
      spreadsheetId,
      title: 'Access Restricted',
      permissionStatus: 'Denied (No Access)',
      tabs: [],
    };
  }

  if (!res.ok) {
    throw new Error(`Google Sheets returned HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{
      properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number } };
    }>;
  };

  const currentMonth = getCurrentMonthKey();
  const sheetTitle = data.properties?.title ?? 'Untitled Spreadsheet';
  const cleanUrl = urlOrId.trim();
  const tabs: SheetTabMapping[] = (data.sheets ?? []).map((s, idx) => {
    const title = s.properties?.title ?? `Sheet ${idx + 1}`;
    const sheetId = s.properties?.sheetId ?? idx;
    const classified = classifySheetTab(title);
    const monthKey = classified.monthKey ?? currentMonth;
    const database = classified.database ?? (title.toLowerCase().includes('nfcr') ? 'nfcr' : 'all');
    return {
      spreadsheetId,
      spreadsheetUrl: cleanUrl,
      spreadsheetTitle: sheetTitle,
      sheetId,
      title,
      database,
      monthKey,
      locked: monthKey !== currentMonth,
      rowCount: s.properties?.gridProperties?.rowCount ?? 0,
    };
  });

  return {
    spreadsheetId,
    title: data.properties?.title ?? 'Untitled Spreadsheet',
    permissionStatus: 'Verified (Viewer/Editor)',
    tabs,
  };
}
