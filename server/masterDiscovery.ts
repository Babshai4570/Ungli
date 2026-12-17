import type { ServerTabConfigItem } from './types.ts';
import { getDhakaCurrentMonthKey, getDhakaLastNMonthKeys } from './dateUtils.ts';
import { SPREADSHEET_ID_RE } from './sheetMapper.ts';
import { resolveSheetAccessToken } from './syncEngine.ts';

export type LinkExtractionSource =
  | 'smart-chip'
  | 'hyperlink'
  | 'text-run'
  | 'formula'
  | 'plain-url'
  | 'html-fallback';

export interface DiscoveredMasterTab extends ServerTabConfigItem {
  linkSource: LinkExtractionSource;
  contextLabel: string;
  matchedGid: number | null;
}

export interface MasterDiscoveryResult {
  ok: boolean;
  masterSpreadsheetId: string;
  masterTitle: string;
  authMode: 'oauth' | 'service-account' | 'link-viewer';
  botEmail?: string;
  deniedSpreadsheetIds?: string[];
  windowMonths: string[];
  discoveredTabs: DiscoveredMasterTab[];
  skippedOutsideWindow: number;
  rawLinksFound: number;
  needsSharing?: boolean;
  error?: string;
}

interface RawCellLinkCandidate {
  spreadsheetId: string;
  gid: number | null;
  url: string;
  linkSource: LinkExtractionSource;
  cellText: string;
  rowText: string;
  colHeader: string;
  masterTabTitle: string;
}

interface ChildSheetMeta {
  spreadsheetId: string;
  title: string;
  tabs: Array<{ sheetId: number; title: string; rowCount: number }>;
  permissionDenied?: boolean;
}

const MONTH_NAME_MAP: Record<string, string> = {
  january: '01',
  jan: '01',
  february: '02',
  feb: '02',
  march: '03',
  mar: '03',
  april: '04',
  apr: '04',
  may: '05',
  june: '06',
  jun: '06',
  july: '07',
  jul: '07',
  august: '08',
  aug: '08',
  september: '09',
  sep: '09',
  sept: '09',
  october: '10',
  oct: '10',
  november: '11',
  nov: '11',
  december: '12',
  dec: '12',
};

export function extractSpreadsheetIdStrict(input: string): string | null {
  const trimmed = String(input ?? '').trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && SPREADSHEET_ID_RE.test(match[1])) return match[1];
  if (SPREADSHEET_ID_RE.test(trimmed)) return trimmed;
  return null;
}

function unwrapGoogleRedirectUrl(rawUrl: string): string {
  const decoded = rawUrl.replace(/&amp;/gi, '&').trim();
  if (!decoded) return '';
  try {
    const parsed = new URL(decoded);
    if (
      (parsed.hostname === 'www.google.com' || parsed.hostname === 'google.com') &&
      parsed.pathname === '/url'
    ) {
      const q = parsed.searchParams.get('q') || parsed.searchParams.get('url');
      if (q) return q.trim();
    }
    return decoded;
  } catch {
    return decoded;
  }
}

function parseSpreadsheetLink(rawUrl: string): { spreadsheetId: string; gid: number | null; cleanUrl: string } | null {
  const unwrapped = unwrapGoogleRedirectUrl(rawUrl);
  if (!unwrapped) return null;
  let parsed: URL;
  try {
    parsed = new URL(unwrapped);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'docs.google.com' && host !== 'drive.google.com') return null;

  const idMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!idMatch || !SPREADSHEET_ID_RE.test(idMatch[1])) return null;

  let gid: number | null = null;
  const hashGid = parsed.hash.match(/gid=(\d+)/i);
  const queryGid = parsed.searchParams.get('gid');
  if (hashGid) gid = Number(hashGid[1]);
  else if (queryGid && /^\d+$/.test(queryGid)) gid = Number(queryGid);

  return {
    spreadsheetId: idMatch[1],
    gid: Number.isFinite(gid) ? gid : null,
    cleanUrl: `https://docs.google.com/spreadsheets/d/${idMatch[1]}/edit${gid !== null ? `#gid=${gid}` : ''}`,
  };
}

function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/(?:docs|drive)\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9-_]+[^\s"'<>)]*/gi);
  return matches ?? [];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' '));
}

export function detectMonthKeyFromText(text: string, anchorMonthKey: string): string | null {
  const norm = text.toLowerCase();

  // 1. Explicit YYYY-MM or YYYY/MM
  const isoMatch = norm.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}`;
  }

  // 2. Explicit MM/YYYY or MM-YYYY
  const mdyMatch = norm.match(/\b(0?[1-9]|1[0-2])[-/](20\d{2})\b/);
  if (mdyMatch) {
    return `${mdyMatch[2]}-${mdyMatch[1].padStart(2, '0')}`;
  }

  // 3. Month Name + 4-digit or 2-digit Year (e.g. Nov-2026, November 2026, Nov '26)
  const monthKeysRegex = Object.keys(MONTH_NAME_MAP).join('|');
  const nameWithYearRe = new RegExp(`\\b(${monthKeysRegex})\\b[\\s,\\-/'’]*((?:20\\d{2}|\\d{2}))\\b`, 'i');
  const mwy = norm.match(nameWithYearRe);
  if (mwy) {
    const mm = MONTH_NAME_MAP[mwy[1].toLowerCase()];
    const rawYr = mwy[2];
    const yyyy = rawYr.length === 2 ? `20${rawYr}` : rawYr;
    if (mm) return `${yyyy}-${mm}`;
  }

  // 4. Standalone Month Name (infer year relative to anchorMonthKey)
  const nameOnlyRe = new RegExp(`\\b(${monthKeysRegex})\\b`, 'i');
  const mo = norm.match(nameOnlyRe);
  if (mo) {
    const mm = MONTH_NAME_MAP[mo[1].toLowerCase()];
    if (mm) {
      const [anchorYearStr, anchorMonthStr] = anchorMonthKey.split('-');
      const anchorYear = Number(anchorYearStr);
      const anchorMonth = Number(anchorMonthStr);
      const targetMonth = Number(mm);
      const inferredYear = targetMonth > anchorMonth + 1 ? anchorYear - 1 : anchorYear;
      return `${inferredYear}-${mm}`;
    }
  }

  return null;
}

export function detectDatabaseKind(text: string): 'all' | 'nfcr' | null {
  const norm = text.toLowerCase();
  // Check NFCR before FCR because "nfcr" contains "fcr"
  if (
    /\bnfcr\b/.test(norm) ||
    /\bnon[\s_-]?fcr\b/.test(norm) ||
    /\bescalat/.test(norm) ||
    /\bir[\s_-]?(?:db|sheet|log|database)\b/.test(norm)
  ) {
    return 'nfcr';
  }
  if (
    /\ball[\s_-]?(?:db|database|fcr|call|calls|log|logs|sheet|data)?\b/.test(norm) ||
    /\bfcr\b/.test(norm) ||
    /\bib[\s_-]?(?:db|sheet|log|database|call)\b/.test(norm) ||
    /\binbound\b/.test(norm)
  ) {
    return 'all';
  }
  return null;
}

async function fetchChildSpreadsheetMeta(
  childId: string,
  accessToken: string,
  oauthFallbackToken = ''
): Promise<ChildSheetMeta | null> {
  if (!SPREADSHEET_ID_RE.test(childId)) return null;

  let saw403 = false;
  const tokensToTry = Array.from(new Set([accessToken, oauthFallbackToken].filter(Boolean)));
  for (const tok of tokensToTry) {
    try {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        childId
      )}?fields=properties.title,sheets(properties(sheetId,title,gridProperties.rowCount))`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${tok}` } });
      if (res.ok) {
        const json = (await res.json()) as {
          properties?: { title?: string };
          sheets?: Array<{
            properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number } };
          }>;
        };
        return {
          spreadsheetId: childId,
          title: json.properties?.title ?? 'Untitled Sheet',
          tabs: (json.sheets ?? []).map((s, idx) => ({
            sheetId: Number(s.properties?.sheetId ?? idx),
            title: String(s.properties?.title ?? `Sheet ${idx + 1}`),
            rowCount: Number(s.properties?.gridProperties?.rowCount ?? 0),
          })),
        };
      }
      if (res.status === 401 || res.status === 403) {
        saw403 = true;
      }
    } catch {
      // fall through to next token or public HTML metadata check
    }
  }

  // Public Viewer HTML fallback for child spreadsheet tab metadata
  try {
    const htmlRes = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(childId)}/htmlview`, {
      redirect: 'follow',
    });
    if (!htmlRes.ok || htmlRes.url.includes('accounts.google.com')) {
      return saw403 || htmlRes.status === 401 || htmlRes.status === 403 || htmlRes.url.includes('accounts.google.com')
        ? { spreadsheetId: childId, title: 'Private Sheet (403)', tabs: [], permissionDenied: true }
        : null;
    }
    const html = await htmlRes.text();
    if (!html || html.includes('accounts.google.com/ServiceLogin')) {
      return { spreadsheetId: childId, title: 'Private Sheet (403)', tabs: [], permissionDenied: true };
    }

    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    const docTitle = titleMatch
      ? decodeHtmlEntities(titleMatch[1].replace(/\s*-\s*Google Sheets\s*$/i, ''))
      : 'Shared Sheet';

    const tabs: Array<{ sheetId: number; title: string; rowCount: number }> = [];
    const seenGids = new Set<number>();

    // Google htmlview embeds sheet menu items in script: items.push({name: "...", ... gid: "..."})
    const pushItemRe = /items\.push\(\s*\{[^}]*?name:\s*"([^"]+)"[^}]*?gid:\s*"(\d+)"/g;
    let m: RegExpExecArray | null;
    while ((m = pushItemRe.exec(html)) !== null) {
      const gid = Number(m[2]);
      if (!seenGids.has(gid)) {
        seenGids.add(gid);
        tabs.push({ sheetId: gid, title: decodeHtmlEntities(m[1]), rowCount: 0 });
      }
    }

    // Also parse <li id="sheet-button-123"><a ...>Tab Name</a></li>
    const btnRe = /<li[^>]*id=["']sheet-button-(\d+)["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = btnRe.exec(html)) !== null) {
      const gid = Number(m[1]);
      if (!seenGids.has(gid)) {
        seenGids.add(gid);
        tabs.push({ sheetId: gid, title: stripHtmlTags(m[2]), rowCount: 0 });
      }
    }

    if (tabs.length === 0) {
      tabs.push({ sheetId: 0, title: 'Sheet1', rowCount: 0 });
    }

    return { spreadsheetId: childId, title: docTitle, tabs };
  } catch {
    return null;
  }
}

function chooseChildTab(
  meta: ChildSheetMeta | null,
  preferredGid: number | null,
  monthKey: string,
  dbKind: 'all' | 'nfcr',
  anchorMonthKey: string
): { sheetId: number; title: string; rowCount: number } {
  if (!meta || meta.tabs.length === 0) {
    return {
      sheetId: preferredGid ?? 0,
      title: dbKind === 'nfcr' ? 'NFCR' : 'All',
      rowCount: 0,
    };
  }

  // 1. Exact #gid= match
  if (preferredGid !== null) {
    const exact = meta.tabs.find((t) => t.sheetId === preferredGid);
    if (exact) return exact;
  }

  // 2. Score tabs by Month Match + DB Type Match
  let bestTab = meta.tabs[0];
  let bestScore = -Infinity;
  for (const t of meta.tabs) {
    let score = 0;
    const tabMonth = detectMonthKeyFromText(t.title, anchorMonthKey);
    const tabDb = detectDatabaseKind(t.title);
    if (tabMonth === monthKey) score += 10;
    else if (tabMonth && tabMonth !== monthKey) score -= 5;
    if (tabDb === dbKind) score += 4;
    if (score > bestScore) {
      bestScore = score;
      bestTab = t;
    }
  }

  return bestTab;
}

interface SheetsV4Cell {
  formattedValue?: string;
  hyperlink?: string;
  userEnteredValue?: {
    stringValue?: string;
    formulaValue?: string;
  };
  textFormatRuns?: Array<{
    format?: {
      link?: { uri?: string };
    };
  }>;
  chipRuns?: Array<{
    chip?: {
      richLinkProperties?: { uri?: string };
    };
  }>;
}

export function extractCandidatesFromV4Grid(data: {
  properties?: { title?: string };
  sheets?: Array<{
    properties?: { title?: string; sheetId?: number };
    data?: Array<{
      rowData?: Array<{
        values?: SheetsV4Cell[];
      }>;
    }>;
  }>;
}): RawCellLinkCandidate[] {
  const out: RawCellLinkCandidate[] = [];

  for (const sheet of data.sheets ?? []) {
    const masterTabTitle = String(sheet.properties?.title ?? 'Master');
    for (const grid of sheet.data ?? []) {
      const rows = grid.rowData ?? [];
      const rowTexts = rows.map((r) =>
        (r.values ?? [])
          .map((c) => String(c.formattedValue ?? c.userEnteredValue?.stringValue ?? '').trim())
          .filter(Boolean)
          .join(' | ')
      );
      const headerRow = rows[0]?.values ?? [];

      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const vals = rows[rIdx]?.values ?? [];
        const rowText = rowTexts[rIdx] ?? '';
        for (let cIdx = 0; cIdx < vals.length; cIdx++) {
          const cell = vals[cIdx];
          if (!cell) continue;
          const cellText = String(cell.formattedValue ?? cell.userEnteredValue?.stringValue ?? '').trim();
          const colHeader = String(
            headerRow[cIdx]?.formattedValue ?? headerRow[cIdx]?.userEnteredValue?.stringValue ?? ''
          ).trim();

          const found: Array<{ uri: string; source: LinkExtractionSource }> = [];

          // 1. Smart Chips (@file)
          for (const cr of cell.chipRuns ?? []) {
            const uri = cr?.chip?.richLinkProperties?.uri;
            if (uri) found.push({ uri, source: 'smart-chip' });
          }

          // 2. Cell-level Hyperlink (Ctrl+K / HYPERLINK)
          if (cell.hyperlink) {
            found.push({ uri: cell.hyperlink, source: 'hyperlink' });
          }

          // 3. Partial textFormatRuns links
          for (const tr of cell.textFormatRuns ?? []) {
            const uri = tr?.format?.link?.uri;
            if (uri) found.push({ uri, source: 'text-run' });
          }

          // 4. Formula =HYPERLINK("url", ...) or plain URLs in formula/formattedValue
          const formula = cell.userEnteredValue?.formulaValue ?? '';
          if (formula) {
            const hlMatch = formula.match(/(?:HYPERLINK|hyperlink)\s*\(\s*["']([^"']+)["']/i);
            if (hlMatch?.[1]) {
              found.push({ uri: hlMatch[1], source: 'formula' });
            }
            for (const u of extractUrlsFromText(formula)) {
              found.push({ uri: u, source: 'plain-url' });
            }
          }
          for (const u of extractUrlsFromText(cellText)) {
            found.push({ uri: u, source: 'plain-url' });
          }

          const seenInCell = new Set<string>();
          for (const item of found) {
            const parsed = parseSpreadsheetLink(item.uri);
            if (!parsed) continue;
            const key = `${parsed.spreadsheetId}::${parsed.gid ?? ''}`;
            if (seenInCell.has(key)) continue;
            seenInCell.add(key);
            out.push({
              spreadsheetId: parsed.spreadsheetId,
              gid: parsed.gid,
              url: parsed.cleanUrl,
              linkSource: item.source,
              cellText,
              rowText,
              colHeader,
              masterTabTitle,
            });
          }
        }
      }
    }
  }

  return out;
}

export function extractCandidatesFromHtml(html: string): RawCellLinkCandidate[] {
  const out: RawCellLinkCandidate[] = [];
  const tableRows: Array<{ cells: Array<{ text: string; hrefs: string[] }> }> = [];

  const trMatches = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
  for (const trHtml of trMatches) {
    const cells: Array<{ text: string; hrefs: string[] }> = [];
    const tdMatches = trHtml.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? [];
    for (const tdHtml of tdMatches) {
      const hrefs: string[] = [];
      const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
      let am: RegExpExecArray | null;
      while ((am = aRe.exec(tdHtml)) !== null) {
        hrefs.push(am[1]);
      }
      const text = stripHtmlTags(tdHtml);
      for (const plain of extractUrlsFromText(text)) {
        hrefs.push(plain);
      }
      cells.push({ text, hrefs });
    }
    if (cells.length > 0) tableRows.push({ cells });
  }

  const headerCells = tableRows[0]?.cells ?? [];
  for (let rIdx = 0; rIdx < tableRows.length; rIdx++) {
    const row = tableRows[rIdx];
    const rowText = row.cells.map((c) => c.text).filter(Boolean).join(' | ');
    for (let cIdx = 0; cIdx < row.cells.length; cIdx++) {
      const cell = row.cells[cIdx];
      const colHeader = headerCells[cIdx]?.text ?? '';
      const seenCell = new Set<string>();
      for (const href of cell.hrefs) {
        const parsed = parseSpreadsheetLink(href);
        if (!parsed) continue;
        const key = `${parsed.spreadsheetId}::${parsed.gid ?? ''}`;
        if (seenCell.has(key)) continue;
        seenCell.add(key);
        out.push({
          spreadsheetId: parsed.spreadsheetId,
          gid: parsed.gid,
          url: parsed.cleanUrl,
          linkSource: 'html-fallback',
          cellText: cell.text,
          rowText,
          colHeader,
          masterTabTitle: 'HTML View',
        });
      }
    }
  }

  return out;
}

export async function discoverMasterSheetLinks(params: {
  masterSheetUrl: string;
  ephemeralOAuthToken?: string;
}): Promise<MasterDiscoveryResult> {
  const masterId = extractSpreadsheetIdStrict(params.masterSheetUrl);
  if (!masterId) {
    return {
      ok: false,
      masterSpreadsheetId: '',
      masterTitle: '',
      authMode: 'link-viewer',
      windowMonths: getDhakaLastNMonthKeys(getDhakaCurrentMonthKey(), 4),
      discoveredTabs: [],
      skippedOutsideWindow: 0,
      rawLinksFound: 0,
      error: 'Invalid Master Google Sheet URL or Spreadsheet ID.',
    };
  }

  const resolvedAuth = await resolveSheetAccessToken(params.ephemeralOAuthToken);
  const botEmail = resolvedAuth.botEmail;
  let usedAuthMode: 'oauth' | 'service-account' | 'link-viewer' =
    resolvedAuth.authMode === 'oauth' || resolvedAuth.authMode === 'service-account'
      ? resolvedAuth.authMode
      : 'link-viewer';

  let masterTitle = 'Master Sheet';
  let rawCandidates: RawCellLinkCandidate[] = [];
  let fetchedMaster = false;
  let needsSharing = false;

  const masterTokens = Array.from(
    new Set([resolvedAuth.token, resolvedAuth.oauthFallbackToken].filter(Boolean))
  );
  for (let i = 0; i < masterTokens.length; i++) {
    const tok = masterTokens[i];
    try {
      const fields =
        'properties.title,sheets(properties(title,sheetId),data(rowData(values(formattedValue,userEnteredValue,hyperlink,textFormatRuns(format(link(uri))),chipRuns(chip(richLinkProperties(uri)))))))';
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        masterId
      )}?fields=${encodeURIComponent(fields)}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${tok}` } });
      if (res.ok) {
        const json = (await res.json()) as {
          properties?: { title?: string };
          sheets?: Array<{
            properties?: { title?: string; sheetId?: number };
            data?: Array<{ rowData?: Array<{ values?: SheetsV4Cell[] }> }>;
          }>;
        };
        masterTitle = String(json.properties?.title ?? 'Master Sheet');
        rawCandidates = extractCandidatesFromV4Grid(json);
        fetchedMaster = true;
        if (i > 0) usedAuthMode = 'oauth';
        break;
      } else if (res.status === 401 || res.status === 403) {
        needsSharing = true;
      }
    } catch (err) {
      console.warn('Master spreadsheets.get failed, trying fallback:', err instanceof Error ? err.message : err);
    }
  }

  if (!fetchedMaster) {
    const htmlUrls = [
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(masterId)}/htmlview`,
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(masterId)}/gviz/tq?tqx=out:html`,
    ];
    for (const hUrl of htmlUrls) {
      try {
        const res = await fetch(hUrl, { redirect: 'follow' });
        if (res.url.includes('accounts.google.com')) {
          needsSharing = true;
          continue;
        }
        if (!res.ok) continue;
        const html = await res.text();
        if (!html || html.includes('accounts.google.com/ServiceLogin')) {
          needsSharing = true;
          continue;
        }
        const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch?.[1]) {
          masterTitle = decodeHtmlEntities(titleMatch[1].replace(/\s*-\s*Google Sheets\s*$/i, ''));
        }
        const parsed = extractCandidatesFromHtml(html);
        if (parsed.length > 0 || html.includes('<table')) {
          rawCandidates = parsed;
          fetchedMaster = true;
          usedAuthMode = 'link-viewer';
          break;
        }
      } catch {
        // try next fallback URL
      }
    }
  }

  if (!fetchedMaster) {
    return {
      ok: false,
      masterSpreadsheetId: masterId,
      masterTitle,
      authMode: usedAuthMode,
      botEmail,
      deniedSpreadsheetIds: needsSharing ? [masterId] : [],
      windowMonths: getDhakaLastNMonthKeys(getDhakaCurrentMonthKey(), 4),
      discoveredTabs: [],
      skippedOutsideWindow: 0,
      rawLinksFound: 0,
      needsSharing,
      error: needsSharing
        ? `403 Permission Denied on Master Spreadsheet ID "${masterId}" — share "Viewer" access with ${botEmail || 'your Google Service Account (GOOGLE_CLIENT_EMAIL)'} in Google Sheets.`
        : `Unable to read Master Sheet (${masterId}) links.`,
    };
  }

  // Filter out self-links pointing back to the master sheet without a different child context unless needed
  const candidates = rawCandidates.filter((c) => c.spreadsheetId !== masterId || c.gid !== null);

  const calCurrentMonth = getDhakaCurrentMonthKey();
  const childMetaCache = new Map<string, ChildSheetMeta | null>();
  const deniedChildIds: string[] = [];

  // Prefetch child metadata once per unique child spreadsheet ID
  const uniqueChildIds = Array.from(new Set(candidates.map((c) => c.spreadsheetId)));
  for (const cid of uniqueChildIds) {
    const meta = await fetchChildSpreadsheetMeta(cid, resolvedAuth.token, resolvedAuth.oauthFallbackToken);
    childMetaCache.set(cid, meta);
    if (meta?.permissionDenied) {
      deniedChildIds.push(cid);
    }
  }

  // Determine active 4-Month Rolling Window (use calendar month, or max discovered month if newer)
  let detectedMaxMonth = calCurrentMonth;
  for (const c of candidates) {
    const meta = childMetaCache.get(c.spreadsheetId) ?? null;
    const context = [c.cellText, c.rowText, c.colHeader, c.masterTabTitle, meta?.title ?? ''].join(' ');
    const mk = detectMonthKeyFromText(context, calCurrentMonth);
    if (mk && mk > detectedMaxMonth) detectedMaxMonth = mk;
  }
  const windowMonths = getDhakaLastNMonthKeys(detectedMaxMonth, 4);
  const windowSet = new Set(windowMonths);

  const slotMap = new Map<string, DiscoveredMasterTab>();
  let skippedOutsideWindow = 0;

  for (const c of candidates) {
    const meta = childMetaCache.get(c.spreadsheetId) ?? null;
    const matchedByGid =
      c.gid !== null && meta ? meta.tabs.find((t) => t.sheetId === c.gid)?.title ?? '' : '';
    const fullContext = [c.cellText, c.rowText, c.colHeader, matchedByGid, meta?.title ?? '', c.masterTabTitle].join(' ');

    const monthKey = detectMonthKeyFromText(fullContext, detectedMaxMonth);
    if (!monthKey) continue;
    if (!windowSet.has(monthKey)) {
      skippedOutsideWindow++;
      continue;
    }

    let dbKind = detectDatabaseKind([c.cellText, c.colHeader, matchedByGid].join(' '));
    if (!dbKind) dbKind = detectDatabaseKind([c.rowText, meta?.title ?? '', c.masterTabTitle].join(' '));
    if (!dbKind) continue;

    const chosenTab = chooseChildTab(meta, c.gid, monthKey, dbKind, detectedMaxMonth);
    const slotKey = `${monthKey}::${dbKind}`;
    const existing = slotMap.get(slotKey);

    // Prefer explicit #gid= or Smart Chip / Hyperlink over plain fallback
    const scoreNew = (c.gid !== null ? 10 : 0) + (c.linkSource !== 'html-fallback' ? 3 : 0);
    const scoreOld = existing ? (existing.matchedGid !== null ? 10 : 0) + (existing.linkSource !== 'html-fallback' ? 3 : 0) : -1;

    if (!existing || scoreNew >= scoreOld) {
      slotMap.set(slotKey, {
        spreadsheetId: c.spreadsheetId,
        spreadsheetUrl: c.url,
        spreadsheetTitle: meta?.title ?? c.cellText ?? 'Linked Sheet',
        sheetId: chosenTab.sheetId,
        title: chosenTab.title,
        database: dbKind,
        monthKey,
        locked: monthKey !== detectedMaxMonth,
        rowCount: chosenTab.rowCount,
        linkSource: c.linkSource,
        contextLabel: c.cellText || c.rowText.slice(0, 80) || chosenTab.title,
        matchedGid: c.gid,
      });
    }
  }

  const discoveredTabs = Array.from(slotMap.values()).sort(
    (a, b) => b.monthKey.localeCompare(a.monthKey) || a.database.localeCompare(b.database)
  );

  return {
    ok: true,
    masterSpreadsheetId: masterId,
    masterTitle,
    authMode: usedAuthMode,
    botEmail,
    deniedSpreadsheetIds: deniedChildIds,
    windowMonths,
    discoveredTabs,
    skippedOutsideWindow,
    rawLinksFound: candidates.length,
  };
}
