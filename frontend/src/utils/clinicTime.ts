// ============================================
// CLINIC TIME
// ============================================
// Staff think in the clinic's timezone, which may differ from their computer's, so days and times
// are always worked out for clinic.timezone. "Day" strings are YYYY-MM-DD.
import { locale } from '../i18n';

// How far the zone is ahead of UTC at this instant, in ms
const offsetAt = (instant: Date, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asIfUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asIfUtc - Math.floor(instant.getTime() / 1000) * 1000;
};

// The instant a day starts in the zone. Second pass corrects for a daylight-saving change that day.
const startOfDay = (year: number, month: number, day: number, timeZone: string): Date => {
  const wallClock = Date.UTC(year, month - 1, day);
  const first = wallClock - offsetAt(new Date(wallClock), timeZone);
  return new Date(wallClock - offsetAt(new Date(first), timeZone));
};

// "2030-03-04T10:30" (a datetime-local input) read as clinic wall-clock time, as an ISO instant.
// Same two passes as startOfDay, so a time near a daylight-saving change lands right.
export const clinicTimeToIso = (local: string, timeZone: string): string => {
  const [date, time] = local.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wallClock = Date.UTC(y, m - 1, d, hh, mm);
  const first = wallClock - offsetAt(new Date(wallClock), timeZone);
  return new Date(wallClock - offsetAt(new Date(first), timeZone)).toISOString();
};

const parseDay = (day: string) => day.split('-').map(Number) as [number, number, number];

export const todayIn = (timeZone: string, now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export const addDays = (day: string, amount: number): string => {
  const [y, m, d] = parseDay(day);
  return new Date(Date.UTC(y, m - 1, d + amount)).toISOString().slice(0, 10);
};

// [from, to) covering one clinic day, as ISO instants for the API
export const dayRange = (day: string, timeZone: string) => {
  const [y, m, d] = parseDay(day);
  return {
    from: startOfDay(y, m, d, timeZone).toISOString(),
    to: startOfDay(y, m, d + 1, timeZone).toISOString(),
  };
};

export const formatDayLabel = (day: string): string => {
  const [y, m, d] = parseDay(day);
  return new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
};

export const formatTime = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat(locale(), { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

export const formatDateTime = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat(locale(), { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
