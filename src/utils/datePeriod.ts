import type { PeriodMode } from '../types/ops';

const DHAKA_OFFSET_MS = 6 * 3600 * 1000;

const MONTH_NAMES = [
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

const SHORT_MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fromDhakaWallClock(
  year: number,
  month: number,
  day: number,
  hours = 0,
  mins = 0,
  secs = 0
): Date {
  return new Date(Date.UTC(year, month - 1, day, hours, mins, secs) - DHAKA_OFFSET_MS);
}

function getDhakaShifted(d: Date): Date {
  return new Date(d.getTime() + DHAKA_OFFSET_MS);
}

export function getDhakaHour(timestamp: number): number {
  return new Date(timestamp + DHAKA_OFFSET_MS).getUTCHours();
}

export function getCurrentMonthKey(now: Date = new Date()): string {
  const s = getDhakaShifted(now);
  const y = s.getUTCFullYear();
  const m = String(s.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getLastNMonthKeys(anchorMonthKey: string, count = 4): string[] {
  const [yStr, mStr] = anchorMonthKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr) - 1;
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(year, month - i, 1));
    result.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return result;
}

export function formatMonthLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const idx = Number(mStr) - 1;
  if (idx < 0 || idx > 11) return monthKey;
  return `${MONTH_NAMES[idx]} ${yStr}`;
}

export function toIsoDate(d: Date): string {
  const s = getDhakaShifted(d);
  const y = s.getUTCFullYear();
  const m = String(s.getUTCMonth() + 1).padStart(2, '0');
  const day = String(s.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatFullDateTime(dt: Date, hasTime = true): string {
  const s = getDhakaShifted(dt);
  const yyyy = s.getUTCFullYear();
  const mmm = MONTH_NAMES[s.getUTCMonth()]?.slice(0, 3) ?? '';
  const dd = String(s.getUTCDate()).padStart(2, '0');
  if (!hasTime) {
    return `${dd} ${mmm} ${yyyy}`;
  }
  const hh = String(s.getUTCHours()).padStart(2, '0');
  const mm = String(s.getUTCMinutes()).padStart(2, '0');
  const ss = String(s.getUTCSeconds()).padStart(2, '0');
  return `${dd} ${mmm} ${yyyy}, ${hh}:${mm}:${ss}`;
}

function isSheetArtifactValue(val: unknown): boolean {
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

function buildValidatedDhakaResult(
  year: number,
  month: number,
  day: number,
  hours: number,
  mins: number,
  secs: number,
  hasTime: boolean
): { timestamp: number; dateIso: string; formatted: string; hasTime: boolean } | null {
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
    return null;
  }
  const dt = fromDhakaWallClock(year, month, day, hours, mins, secs);
  if (Number.isNaN(dt.getTime())) return null;
  const expectedIso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const actualIso = toIsoDate(dt);
  if (actualIso !== expectedIso) return null;
  return {
    timestamp: dt.getTime(),
    dateIso: actualIso,
    formatted: formatFullDateTime(dt, hasTime),
    hasTime,
  };
}

export function parseFlexibleDateTime(
  raw: unknown,
  targetMonthKey?: string
): {
  timestamp: number;
  dateIso: string;
  formatted: string;
  hasTime: boolean;
} {
  if (isSheetArtifactValue(raw)) {
    return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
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
      const hasTime = raw % 1 !== 0;
      return {
        timestamp: dt.getTime(),
        dateIso: toIsoDate(dt),
        formatted: formatFullDateTime(dt, hasTime),
        hasTime,
      };
    }
  }

  const cleaned = String(raw ?? '').trim();
  if (!cleaned) {
    return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  // Handle Google Sheets serial number represented as string (e.g., "46365.54166")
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
        const hasTime = cleaned.includes('.');
        return {
          timestamp: dt.getTime(),
          dateIso: toIsoDate(dt),
          formatted: formatFullDateTime(dt, hasTime),
          hasTime,
        };
      }
    }
  }

  // Handle explicit ISO timestamps with UTC/offset suffix (e.g., 2026-12-08T18:30:00Z) in Asia/Dhaka
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(cleaned)) {
    const parsedIso = new Date(cleaned);
    if (!Number.isNaN(parsedIso.getTime())) {
      return {
        timestamp: parsedIso.getTime(),
        dateIso: toIsoDate(parsedIso),
        formatted: formatFullDateTime(parsedIso, true),
        hasTime: true,
      };
    }
  }

  // Handle D-MMM-YYYY or D MMM YYYY (e.g., "1-Nov-2026", "07 Nov 2026 14:20:00")
  const dMonYMatch = cleaned.match(
    /^(\d{1,2})[\s\-\/]([A-Za-z]{3,9})[\s\-\/,]+(\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
  );
  if (dMonYMatch) {
    const day = Number(dMonYMatch[1]);
    const month = SHORT_MONTH_MAP[dMonYMatch[2].toLowerCase()];
    let year = Number(dMonYMatch[3]);
    if (year < 100) year += 2000;
    if (month) {
      let hours = dMonYMatch[4] ? Number(dMonYMatch[4]) : 0;
      const mins = dMonYMatch[5] ? Number(dMonYMatch[5]) : 0;
      const secs = dMonYMatch[6] ? Number(dMonYMatch[6]) : 0;
      const ampm = dMonYMatch[7]?.toUpperCase();
      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;
      const valid = buildValidatedDhakaResult(year, month, day, hours, mins, secs, Boolean(dMonYMatch[4]));
      if (valid) return valid;
    }
    return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  // Handle MMM D, YYYY (e.g., "Nov 1, 2026" or "November 7, 2026 09:30 AM")
  const monDYMatch = cleaned.match(
    /^([A-Za-z]{3,9})[\s\-\/]+(\d{1,2})(?:,|\s)+(\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
  );
  if (monDYMatch) {
    const month = SHORT_MONTH_MAP[monDYMatch[1].toLowerCase()];
    const day = Number(monDYMatch[2]);
    let year = Number(monDYMatch[3]);
    if (year < 100) year += 2000;
    if (month) {
      let hours = monDYMatch[4] ? Number(monDYMatch[4]) : 0;
      const mins = monDYMatch[5] ? Number(monDYMatch[5]) : 0;
      const secs = monDYMatch[6] ? Number(monDYMatch[6]) : 0;
      const ampm = monDYMatch[7]?.toUpperCase();
      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;
      const valid = buildValidatedDhakaResult(year, month, day, hours, mins, secs, Boolean(monDYMatch[4]));
      if (valid) return valid;
    }
    return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  // Handle ISO YYYY-MM-DD HH:mm:ss (wall clock in Asia/Dhaka)
  const isoMatch = cleaned.match(
    /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    let hours = isoMatch[4] ? Number(isoMatch[4]) : 0;
    const mins = isoMatch[5] ? Number(isoMatch[5]) : 0;
    const secs = isoMatch[6] ? Number(isoMatch[6]) : 0;
    const ampm = isoMatch[7]?.toUpperCase();
    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    const valid = buildValidatedDhakaResult(year, month, day, hours, mins, secs, Boolean(isoMatch[4]));
    return valid ?? { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  // Handle slash/dash numeric dates (US MM/DD/YYYY or BD DD/MM/YYYY disambiguated cleanly)
  const mdyMatch = cleaned.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
  );
  if (mdyMatch) {
    const p1 = Number(mdyMatch[1]);
    const p2 = Number(mdyMatch[2]);
    let year = Number(mdyMatch[3]);
    if (year < 100) year += 2000;

    let month = p1;
    let day = p2;
    if (p1 > 12 && p2 <= 12) {
      day = p1;
      month = p2;
    } else if (
      targetMonthKey &&
      /^\d{4}-\d{2}$/.test(targetMonthKey) &&
      `${year}-${String(month).padStart(2, '0')}` !== targetMonthKey &&
      p2 >= 1 &&
      p2 <= 12 &&
      p1 >= 1 &&
      p1 <= 31 &&
      `${year}-${String(p2).padStart(2, '0')}` === targetMonthKey
    ) {
      day = p1;
      month = p2;
    }

    let hours = mdyMatch[4] ? Number(mdyMatch[4]) : 0;
    const mins = mdyMatch[5] ? Number(mdyMatch[5]) : 0;
    const secs = mdyMatch[6] ? Number(mdyMatch[6]) : 0;
    const ampm = mdyMatch[7]?.toUpperCase();
    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;

    const valid = buildValidatedDhakaResult(year, month, day, hours, mins, secs, Boolean(mdyMatch[4]));
    return valid ?? { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  if (/^\d[\d\s\/\-:.,]*$/.test(cleaned)) {
    return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
  }

  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime()) && parsed.getUTCFullYear() >= 2000 && parsed.getUTCFullYear() <= 2100) {
    const hasTime = cleaned.includes(':');
    return {
      timestamp: parsed.getTime(),
      dateIso: toIsoDate(parsed),
      formatted: formatFullDateTime(parsed, hasTime),
      hasTime,
    };
  }

  return { timestamp: 0, dateIso: '', formatted: '', hasTime: false };
}

/**
 * Prioritizes explicit `Date` column first (e.g. `1-Nov-2026`), falls back to
 * `Timestamp`, and cross-checks against `targetMonthKey`.
 */
export function parseSheetDate(
  rawDateVal: unknown,
  rawTimestampVal: unknown,
  targetMonthKey: string
): { timestamp: number; dateIso: string; formatted: string } {
  const explicitDate = parseFlexibleDateTime(rawDateVal, targetMonthKey);
  const tsDate = parseFlexibleDateTime(rawTimestampVal, targetMonthKey);

  const explicitMatchesMonth =
    Boolean(explicitDate.dateIso) &&
    (!targetMonthKey || explicitDate.dateIso.startsWith(targetMonthKey));
  const tsMatchesMonth =
    Boolean(tsDate.dateIso) &&
    (!targetMonthKey || tsDate.dateIso.startsWith(targetMonthKey));

  let chosenDate = explicitDate;
  if (!explicitDate.dateIso || (!explicitMatchesMonth && tsMatchesMonth)) {
    chosenDate = tsDate.dateIso ? tsDate : explicitDate;
  }

  if (!chosenDate.dateIso) {
    return {
      timestamp: 0,
      dateIso: '',
      formatted: '',
    };
  }

  // If explicit Date had no time component, combine with time-of-day from Timestamp if available
  if (!chosenDate.hasTime && tsDate.timestamp > 0 && tsDate.hasTime) {
    const [y, m, d] = chosenDate.dateIso.split('-').map(Number);
    const tsShifted = getDhakaShifted(new Date(tsDate.timestamp));
    const combined = fromDhakaWallClock(
      y,
      m,
      d,
      tsShifted.getUTCHours(),
      tsShifted.getUTCMinutes(),
      tsShifted.getUTCSeconds()
    );
    return {
      timestamp: combined.getTime(),
      dateIso: chosenDate.dateIso,
      formatted: formatFullDateTime(combined, true),
    };
  }

  return {
    timestamp: chosenDate.timestamp,
    dateIso: chosenDate.dateIso,
    formatted: chosenDate.formatted,
  };
}

export function getMonthStartEndIso(monthKey: string): { startIso: string; endIso: string } {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const start = fromDhakaWallClock(y, m, 1);
  const end = fromDhakaWallClock(y, m + 1, 0);
  return { startIso: toIsoDate(start), endIso: toIsoDate(end) };
}

/**
 * Returns the Sat-Fri week strictly clamped inside `runningMonthKey`
 * containing `anchorDateIso` (computed in Asia/Dhaka GMT+6).
 */
export function getClampedSatFriWeek(
  anchorDateIso: string,
  runningMonthKey: string
): { startIso: string; endIso: string; days: Array<{ dateIso: string; dayName: string; inMonth: boolean }> } {
  const { startIso: monthStart, endIso: monthEnd } = getMonthStartEndIso(runningMonthKey);
  const effectiveAnchor =
    anchorDateIso && anchorDateIso.startsWith(runningMonthKey)
      ? anchorDateIso
      : monthEnd;

  const [y, m, d] = effectiveAnchor.split('-').map(Number);
  const anchorUtc = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = anchorUtc.getUTCDay();
  const offsetToSat = dayOfWeek === 6 ? 0 : dayOfWeek + 1;
  const satMs = Date.UTC(y, m - 1, d - offsetToSat);

  const days: Array<{ dateIso: string; dayName: string; inMonth: boolean }> = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(satMs + i * 86400 * 1000);
    const iso = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(
      cur.getUTCDate()
    ).padStart(2, '0')}`;
    days.push({
      dateIso: iso,
      dayName: SHORT_DAYS[cur.getUTCDay()],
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

export function getPeriodBounds(
  period: PeriodMode,
  runningMonthKey: string,
  latestDateIso: string
): { startIso: string; endIso: string; label: string } {
  if (runningMonthKey === 'combined_2m') {
    const todayIso = toIsoDate(new Date());
    const anchorIso = latestDateIso || todayIso;
    const anchorMonth = anchorIso.slice(0, 7);
    if (period === 'daily') {
      return {
        startIso: anchorIso,
        endIso: anchorIso,
        label: `Daily (${anchorIso})`,
      };
    }
    if (period === 'weekly') {
      const week = getClampedSatFriWeek(anchorIso, anchorMonth);
      return {
        startIso: week.startIso,
        endIso: week.endIso,
        label: `Sat–Fri (${week.startIso.slice(5)} → ${week.endIso.slice(5)})`,
      };
    }
    return {
      startIso: '2000-01-01',
      endIso: anchorIso || '2099-12-31',
      label: '2 Months Combined',
    };
  }

  const { startIso: monthStart, endIso: monthEnd } = getMonthStartEndIso(runningMonthKey);
  const todayIso = toIsoDate(new Date());
  const anchorIso =
    latestDateIso && latestDateIso.startsWith(runningMonthKey)
      ? latestDateIso
      : todayIso.startsWith(runningMonthKey)
        ? todayIso
        : monthStart;

  if (period === 'daily') {
    return {
      startIso: anchorIso,
      endIso: anchorIso,
      label: `Daily (${anchorIso})`,
    };
  }

  if (period === 'weekly') {
    const week = getClampedSatFriWeek(anchorIso, runningMonthKey);
    return {
      startIso: week.startIso,
      endIso: week.endIso,
      label: `Sat–Fri (${week.startIso.slice(5)} → ${week.endIso.slice(5)})`,
    };
  }

  return {
    startIso: monthStart,
    endIso: latestDateIso && latestDateIso.startsWith(runningMonthKey) ? latestDateIso : monthEnd,
    label: `Full Month (${formatMonthLabel(runningMonthKey)})`,
  };
}

export function getDayLabel(dateIso: string): string {
  if (!dateIso) return '';
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${SHORT_DAYS[dt.getUTCDay()]} ${String(d).padStart(2, '0')}`;
}
