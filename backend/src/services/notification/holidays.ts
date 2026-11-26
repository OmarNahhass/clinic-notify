// ============================================
// STATUTORY HOLIDAYS (Canada)
// ============================================
// Callback windows must never fall on a day the clinic is closed, or the patient is promised a call that
// won't come. Holidays are computed from their rules (Easter, "third Monday of February"...), so there is
// nothing to update each year.
//
// - Ontario and Quebec: the province's statutory holidays.
// - Any other province, or none set: the five holidays every province observes. Other provinces' own
//   holidays (e.g. Alberta's Family Day, B.C. Day) aren't covered yet.
// - When a fixed-date holiday falls on a weekend, the next free weekday counts as a holiday too, since
//   clinics usually close then (Christmas on a Saturday -> closed Monday, and Boxing Day -> Tuesday).
// - Quebec employers choose Good Friday or Easter Monday; many clinics close both, so both are treated as
//   holidays. Treating an open day as closed only moves a call one day later; the reverse breaks a promise.
// Clinic-specific closures (a vacation week, Ontario's Civic Holiday in August) aren't covered yet.

export const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'] as const;
export type Province = (typeof PROVINCES)[number];

export interface Holiday {
  date: string; // YYYY-MM-DD
  name: string;
}

const iso = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const weekdayOf = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();
const shift = (year: number, month: number, day: number, days: number) => {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()] as const;
};

// Easter Sunday (Gregorian calendar; anonymous algorithm)
export const easterSunday = (year: number) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [year, month, day] as const;
};

// The nth Monday of a month (n = 1..4)
const nthMonday = (year: number, month: number, n: number) => {
  const first = weekdayOf(year, month, 1);
  return [year, month, 1 + ((8 - first) % 7) + (n - 1) * 7] as const;
};

// The Monday before May 25: Victoria Day (Ontario), National Patriots' Day (Quebec)
const mondayBeforeMay25 = (year: number) => {
  const back = (weekdayOf(year, 5, 24) + 6) % 7; // days back from May 24 to the Monday on or before it
  return [year, 5, 24 - back] as const;
};

type Rule = { name: string; date: (year: number) => readonly [number, number, number]; fixed?: boolean };

const fixed = (name: string, month: number, day: number): Rule => ({ name, date: (y) => [y, month, day], fixed: true });
const NEW_YEAR = fixed("New Year's Day", 1, 1);
const GOOD_FRIDAY: Rule = { name: 'Good Friday', date: (y) => shift(...easterSunday(y), -2) };
const EASTER_MONDAY: Rule = { name: 'Easter Monday', date: (y) => shift(...easterSunday(y), 1) };
const CANADA_DAY = fixed('Canada Day', 7, 1);
const LABOUR_DAY: Rule = { name: 'Labour Day', date: (y) => nthMonday(y, 9, 1) };
const THANKSGIVING: Rule = { name: 'Thanksgiving', date: (y) => nthMonday(y, 10, 2) };
const CHRISTMAS = fixed('Christmas Day', 12, 25);

const NATIONAL: Rule[] = [NEW_YEAR, GOOD_FRIDAY, CANADA_DAY, LABOUR_DAY, CHRISTMAS];

const RULES: Partial<Record<Province, Rule[]>> = {
  ON: [
    NEW_YEAR,
    { name: 'Family Day', date: (y) => nthMonday(y, 2, 3) },
    GOOD_FRIDAY,
    { name: 'Victoria Day', date: mondayBeforeMay25 },
    CANADA_DAY, LABOUR_DAY, THANKSGIVING, CHRISTMAS,
    fixed('Boxing Day', 12, 26),
  ],
  QC: [
    NEW_YEAR, GOOD_FRIDAY, EASTER_MONDAY,
    { name: "National Patriots' Day", date: mondayBeforeMay25 },
    fixed('Fête nationale', 6, 24),
    CANADA_DAY, LABOUR_DAY, THANKSGIVING, CHRISTMAS,
  ],
};

const cache = new Map<string, Holiday[]>();

// Every holiday in a year, in date order, including weekday days off for weekend holidays
export const holidaysFor = (year: number, province?: Province | null): Holiday[] => {
  const key = `${year}:${province ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const rules = (province && RULES[province]) || NATIONAL;
  const taken = new Map<string, string>();
  for (const rule of rules) {
    const [y, m, d] = rule.date(year);
    taken.set(iso(y, m, d), rule.name);
  }
  // Weekend fixed-date holidays: the next weekday that isn't already a holiday (Christmas Sat -> Mon,
  // Boxing Day Sun -> Tue)
  for (const rule of rules.filter((r) => r.fixed)) {
    let [y, m, d] = rule.date(year);
    if (weekdayOf(y, m, d) !== 0 && weekdayOf(y, m, d) !== 6) continue;
    do [y, m, d] = shift(y, m, d, 1);
    while (weekdayOf(y, m, d) === 0 || weekdayOf(y, m, d) === 6 || taken.has(iso(y, m, d)));
    taken.set(iso(y, m, d), `${rule.name} (observed)`);
  }

  const list = [...taken].map(([date, name]) => ({ date, name })).sort((a, b) => a.date.localeCompare(b.date));
  cache.set(key, list);
  return list;
};

export const isHoliday = (year: number, month: number, day: number, province?: Province | null): boolean =>
  holidaysFor(year, province).some((h) => h.date === iso(year, month, day));
