export const DHAKA_OFFSET_MS = 6 * 3600 * 1000;

export const SERVER_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const SERVER_SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function getDhakaCurrentMonthKey(): string {
  const s = new Date(Date.now() + DHAKA_OFFSET_MS);
  return `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function getDhakaLastNMonthKeys(anchorMonthKey: string, count = 4): string[] {
  const [yStr, mStr] = anchorMonthKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr) - 1;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(year, month - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function fromDhakaWallClock(y: number, m: number, d: number, h = 0, mi = 0, s = 0): Date {
  return new Date(Date.UTC(y, m - 1, d, h, mi, s) - DHAKA_OFFSET_MS);
}

export function toDhakaIsoDate(dt: Date): string {
  const s = new Date(dt.getTime() + DHAKA_OFFSET_MS);
  return `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, '0')}-${String(s.getUTCDate()).padStart(2, '0')}`;
}

export function formatDhakaDateTime(dt: Date, hasTime = true): string {
  const s = new Date(dt.getTime() + DHAKA_OFFSET_MS);
  const yyyy = s.getUTCFullYear();
  const mmm = SERVER_MONTH_NAMES[s.getUTCMonth()]?.slice(0, 3) ?? '';
  const dd = String(s.getUTCDate()).padStart(2, '0');
  if (!hasTime) return `${dd} ${mmm} ${yyyy}`;
  return `${dd} ${mmm} ${yyyy}, ${String(s.getUTCHours()).padStart(2, '0')}:${String(s.getUTCMinutes()).padStart(2, '0')}:${String(s.getUTCSeconds()).padStart(2, '0')}`;
}

export function formatServerMonthLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const idx = Number(mStr) - 1;
  if (idx < 0 || idx > 11) return monthKey;
  return `${SERVER_MONTH_NAMES[idx]} ${yStr}`;
}

export function getServerDayLabel(dateIso: string): string {
  if (!dateIso) return '';
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${SERVER_SHORT_DAYS[dt.getUTCDay()]} ${String(d).padStart(2, '0')}`;
}

export function getServerMonthStartEndIso(monthKey: string): { startIso: string; endIso: string } {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  return {
    startIso: toDhakaIsoDate(fromDhakaWallClock(y, m, 1)),
    endIso: toDhakaIsoDate(fromDhakaWallClock(y, m + 1, 0)),
  };
}

export function getServerClampedSatFriWeek(anchorDateIso: string, runningMonthKey: string) {
  const { startIso: monthStart, endIso: monthEnd } = getServerMonthStartEndIso(runningMonthKey);
  const effectiveAnchor = anchorDateIso && anchorDateIso.startsWith(runningMonthKey) ? anchorDateIso : monthEnd;
  const [y, m, d] = effectiveAnchor.split('-').map(Number);
  const anchorUtc = new Date(Date.UTC(y, m - 1, d));
  const dow = anchorUtc.getUTCDay();
  const offsetToSat = dow === 6 ? 0 : dow + 1;
  const satMs = Date.UTC(y, m - 1, d - offsetToSat);
  const days: Array<{ dateIso: string; dayName: string; inMonth: boolean }> = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(satMs + i * 86400 * 1000);
    const iso = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(cur.getUTCDate()).padStart(2, '0')}`;
    days.push({
      dateIso: iso,
      dayName: SERVER_SHORT_DAYS[cur.getUTCDay()],
      inMonth: iso >= monthStart && iso <= monthEnd,
    });
  }
  const inMonthDays = days.filter((x) => x.inMonth);
  return {
    startIso: inMonthDays[0]?.dateIso ?? monthStart,
    endIso: inMonthDays[inMonthDays.length - 1]?.dateIso ?? monthEnd,
    days,
  };
}

function resolveYear(yRaw: number): number {
  return yRaw < 100 ? yRaw + 2000 : yRaw;
}

function buildParsedResult(
  year: number,
  month: number,
  day: number,
  hours: number,
  mins: number,
  secs: number,
  hasTime: boolean
): { timestamp: number; dateIso: string; formatted: string } {
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    year < 2000 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hours < 0 ||
    hours > 23 ||
    mins < 0 ||
    mins > 59 ||
    secs < 0 ||
    secs > 59
  ) {
    return { timestamp: 0, dateIso: '', formatted: '' };
  }
  const dt = fromDhakaWallClock(year, month, day, hours, mins, secs);
  if (Number.isNaN(dt.getTime())) {
    return { timestamp: 0, dateIso: '', formatted: '' };
  }
  const expectedIso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const actualIso = toDhakaIsoDate(dt);
  if (actualIso !== expectedIso) {
    return { timestamp: 0, dateIso: '', formatted: '' };
  }
  return {
    timestamp: dt.getTime(),
    dateIso: actualIso,
    formatted: formatDhakaDateTime(dt, hasTime),
  };
}

function parseTimeSuffix(str: string): { hours: number; mins: number; secs: number; hasTime: boolean } {
  const m = str.match(/(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?/i);
  if (!m) return { hours: 0, mins: 0, secs: 0, hasTime: false };
  let hours = Number(m[1]);
  const mins = Number(m[2]);
  const secs = m[3] ? Number(m[3]) : 0;
  const ampm = m[4]?.toUpperCase();
  if (ampm === 'PM' && hours < 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;
  return { hours, mins, secs, hasTime: true };
}

export function isSheetArtifactString(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  const s = String(val).trim().toLowerCase();
  if (!s) return false;
  return (
    s === 'loading...' ||
    s === 'loading' ||
    s === '...loading' ||
    s === 'loading data...' ||
    s.startsWith('loading...') ||
    s === '#n/a' ||
    s === '#ref!' ||
    s === '#error!' ||
    s === '#value!' ||
    s === '#div/0!' ||
    s === '#name?' ||
    s === '#null!' ||
    s === '#spill!' ||
    s === '#calc!' ||
    s === '#num!' ||
    s.startsWith('#error') ||
    s.startsWith('err:')
  );
}

/**
 * Strictly parses Google Sheets dates/timestamps in Asia/Dhaka (GMT+6):
 * - Named months ("1-Nov-2026", "16 Dec, 2026, 04:20:15", "Nov 7, 2026", with optional weekday prefix)
 * - Google Sheets numeric serials
 * - ISO timestamps (with or without Z / offset)
 * - Slash/dash/dot numeric dates (US MM/DD/YYYY disambiguated cleanly with p1>12 or targetMonthKey)
 */
export function parseServerFlexibleDateTime(
  raw: unknown,
  targetMonthKey?: string
): { timestamp: number; dateIso: string; formatted: string } {
  if (isSheetArtifactString(raw)) {
    return { timestamp: 0, dateIso: '', formatted: '' };
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const u = new Date(utcMs);
    const dt = fromDhakaWallClock(
      u.getUTCFullYear(),
      u.getUTCMonth() + 1,
      u.getUTCDate(),
      u.getUTCHours(),
      u.getUTCMinutes(),
      u.getUTCSeconds()
    );
    if (!Number.isNaN(dt.getTime())) {
      return { timestamp: dt.getTime(), dateIso: toDhakaIsoDate(dt), formatted: formatDhakaDateTime(dt, raw % 1 !== 0) };
    }
  }

  let cleaned = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { timestamp: 0, dateIso: '', formatted: '' };

  if (/^\d{5}(?:\.\d+)?$/.test(cleaned)) {
    const serial = Number(cleaned);
    if (serial > 20000 && serial < 90000) {
      const utcMs = Math.round((serial - 25569) * 86400 * 1000);
      const u = new Date(utcMs);
      const dt = fromDhakaWallClock(
        u.getUTCFullYear(),
        u.getUTCMonth() + 1,
        u.getUTCDate(),
        u.getUTCHours(),
        u.getUTCMinutes(),
        u.getUTCSeconds()
      );
      if (!Number.isNaN(dt.getTime())) {
        return { timestamp: dt.getTime(), dateIso: toDhakaIsoDate(dt), formatted: formatDhakaDateTime(dt, cleaned.includes('.')) };
      }
    }
  }

  // Explicit timezone offsets / Z -> convert exact instant into Asia/Dhaka (GMT+6)
  if (/(?:Z|[+-]\d{2}:?\d{2}|GMT\s*[+-]\d{2,4})$/i.test(cleaned)) {
    const parsedIso = new Date(cleaned);
    if (!Number.isNaN(parsedIso.getTime()) && parsedIso.getUTCFullYear() >= 2000 && parsedIso.getUTCFullYear() <= 2100) {
      return {
        timestamp: parsedIso.getTime(),
        dateIso: toDhakaIsoDate(parsedIso),
        formatted: formatDhakaDateTime(parsedIso, cleaned.includes(':')),
      };
    }
  }

  // Strip optional leading weekday prefix: "Wed, 16 Dec 2026 ..." or "Wednesday 16 Dec 2026"
  cleaned = cleaned.replace(/^(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+/i, '');

  // Named month formats: "1-Nov-2026", "16 Dec 2026, 04:20:15", "16 Dec, 2026 04:20:15"
  const dMonY = cleaned.match(/^(\d{1,2})[\s\/\-.,]+([A-Za-z]+)[\s,\/\-]+(\d{2,4})(?:[,\sT@\-]+(.+))?$/);
  if (dMonY) {
    const day = Number(dMonY[1]);
    const month = MONTH_NAME_MAP[dMonY[2].toLowerCase()];
    const year = resolveYear(Number(dMonY[3]));
    if (month) {
      const t = parseTimeSuffix(dMonY[4] ?? '');
      return buildParsedResult(year, month, day, t.hours, t.mins, t.secs, t.hasTime);
    }
    return { timestamp: 0, dateIso: '', formatted: '' };
  }

  // Named month formats: "Nov 1, 2026" or "Dec 16, 2026, 04:20:15 AM"
  const monDY = cleaned.match(/^([A-Za-z]+)[\s\/\-]+(\d{1,2})[\s,\/\-]+(\d{2,4})(?:[,\sT@\-]+(.+))?$/);
  if (monDY) {
    const month = MONTH_NAME_MAP[monDY[1].toLowerCase()];
    const day = Number(monDY[2]);
    const year = resolveYear(Number(monDY[3]));
    if (month) {
      const t = parseTimeSuffix(monDY[4] ?? '');
      return buildParsedResult(year, month, day, t.hours, t.mins, t.secs, t.hasTime);
    }
    return { timestamp: 0, dateIso: '', formatted: '' };
  }

  // ISO YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  const iso = cleaned.match(
    /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?)?/i
  );
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    let hours = iso[4] ? Number(iso[4]) : 0;
    const mins = iso[5] ? Number(iso[5]) : 0;
    const secs = iso[6] ? Number(iso[6]) : 0;
    const ampm = iso[7]?.toUpperCase();
    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;
    return buildParsedResult(year, month, day, hours, mins, secs, Boolean(iso[4]));
  }

  // Slash/dash/dot numeric dates (disambiguated cleanly using p1>12 or targetMonthKey)
  const us = cleaned.match(
    /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?)?/i
  );
  if (us) {
    const p1 = Number(us[1]);
    const p2 = Number(us[2]);
    const year = resolveYear(Number(us[3]));
    let month = p1;
    let day = p2;

    if (p1 > 12 && p2 <= 12) {
      month = p2;
      day = p1;
    } else if (targetMonthKey && /^\d{4}-\d{2}$/.test(targetMonthKey)) {
      const targetM = Number(targetMonthKey.slice(5, 7));
      const targetY = Number(targetMonthKey.slice(0, 4));
      if (year === targetY) {
        if (p1 === targetM && p2 <= 31) {
          month = p1;
          day = p2;
        } else if (p2 === targetM && p1 <= 31) {
          month = p2;
          day = p1;
        }
      }
    }

    let hours = us[4] ? Number(us[4]) : 0;
    const mins = us[5] ? Number(us[5]) : 0;
    const secs = us[6] ? Number(us[6]) : 0;
    const ampm = us[7]?.toUpperCase();
    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    return buildParsedResult(year, month, day, hours, mins, secs, Boolean(us[4]));
  }

  if (/^\d[\d\s\/\-:.,]*$/.test(cleaned)) {
    return { timestamp: 0, dateIso: '', formatted: '' };
  }

  // Fallback for timezone-less strings: interpret extracted wall-clock strictly in Dhaka (GMT+6), NEVER OS-local TZ
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 2000 && parsed.getFullYear() <= 2100) {
    return buildParsedResult(
      parsed.getFullYear(),
      parsed.getMonth() + 1,
      parsed.getDate(),
      parsed.getHours(),
      parsed.getMinutes(),
      parsed.getSeconds(),
      cleaned.includes(':')
    );
  }
  return { timestamp: 0, dateIso: '', formatted: '' };
}

/**
 * Prioritizes explicit `Date` column first (`1-Nov-2026`), combines time from `Timestamp` (US MM/DD/YYYY),
 * and binds `monthKey` to the tab's configured month so rows never drift into wrong months.
 */
export function parseServerSheetDate(
  rawDateVal: unknown,
  rawTimestampVal: unknown,
  targetMonthKey?: string
): { timestamp: number; dateIso: string; formatted: string } {
  const dateIsArtifact = isSheetArtifactString(rawDateVal);
  const tsIsArtifact = isSheetArtifactString(rawTimestampVal);
  const hasDate = !dateIsArtifact && rawDateVal !== undefined && rawDateVal !== null && String(rawDateVal).trim() !== '';
  const hasTs = !tsIsArtifact && rawTimestampVal !== undefined && rawTimestampVal !== null && String(rawTimestampVal).trim() !== '';

  const parsedDate = hasDate ? parseServerFlexibleDateTime(rawDateVal, targetMonthKey) : { timestamp: 0, dateIso: '', formatted: '' };
  const parsedTs = hasTs ? parseServerFlexibleDateTime(rawTimestampVal, targetMonthKey) : { timestamp: 0, dateIso: '', formatted: '' };

  if (parsedDate.timestamp > 0 && /^\d{4}-\d{2}-\d{2}$/.test(parsedDate.dateIso)) {
    let ts = parsedDate.timestamp;
    let formatted = parsedDate.formatted;
    if (parsedTs.timestamp > 0) {
      const tsWall = new Date(parsedTs.timestamp + DHAKA_OFFSET_MS);
      const hh = tsWall.getUTCHours();
      const mi = tsWall.getUTCMinutes();
      const ss = tsWall.getUTCSeconds();
      if (hh !== 0 || mi !== 0 || ss !== 0) {
        const [y, m, d] = parsedDate.dateIso.split('-').map(Number);
        const combined = fromDhakaWallClock(y, m, d, hh, mi, ss);
        if (!Number.isNaN(combined.getTime())) {
          ts = combined.getTime();
          formatted = formatDhakaDateTime(combined, true);
        }
      }
    }
    if (targetMonthKey && !parsedDate.dateIso.startsWith(targetMonthKey) && parsedTs.dateIso.startsWith(targetMonthKey)) {
      return parsedTs;
    }
    return { timestamp: ts, dateIso: parsedDate.dateIso, formatted };
  }

  if (parsedTs.timestamp > 0 && /^\d{4}-\d{2}-\d{2}$/.test(parsedTs.dateIso)) {
    return parsedTs;
  }

  return { timestamp: 0, dateIso: '', formatted: '' };
}
