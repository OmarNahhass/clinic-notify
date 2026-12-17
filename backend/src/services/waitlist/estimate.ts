// ============================================
// WAITING LIST: ORDER AND WAIT ESTIMATES (pure functions, no database)
// ============================================
// The order: priority first (A most urgent ... E least), then the referral date, then the entry id so two
// referrals made at the same moment still have a fixed order.
//
// The estimate answers "about how long until I'm seen?" as a range, from three things:
//   1. how many patients are ahead of you (more urgent ones, plus your own priority's earlier referrals)
//   2. how many patients the clinic actually saw per week recently (or its stated weekly capacity, until
//      there are 4 weeks of history)
//   3. how many MORE urgent referrals arrive per week: they will also go ahead of you, so they slow you down
//   4. how often patients leave the list (no longer needed, seen elsewhere): the ones ahead of you who leave
//      no longer stand in your way
// The range is an 80% interval, never one date: from the week with a 10% chance of having been seen to the week
// with a 90% chance. scripts/backtest.ts checks how often real waits land inside it (docs/ESTIMATES.md).

export const PRIORITIES = ['A', 'B', 'C', 'D', 'E'] as const;
export type Priority = (typeof PRIORITIES)[number];

// Quebec's targets for a first specialist visit (CRDS priorities): days from referral
export const TARGET_DAYS: Record<Priority, number> = { A: 3, B: 10, C: 28, D: 90, E: 365 };

export const MIN_HISTORY_WEEKS = 4;
export const MAX_ESTIMATE_WEEKS = 104; // "more than two years": beyond that a number means nothing

export const priorityRank = (p: Priority) => PRIORITIES.indexOf(p);

export interface QueueItem {
  id: string;
  priority: Priority;
  referredAt: Date;
}

export const compareQueue = (a: QueueItem, b: QueueItem) =>
  priorityRank(a.priority) - priorityRank(b.priority)
  || a.referredAt.getTime() - b.referredAt.getTime()
  || a.id.localeCompare(b.id);

export interface Position {
  positionInPriority: number; // 1 = next in your priority group
  priorityGroupSize: number; // everyone waiting with your priority
  moreUrgentAhead: number; // waiting patients with a more urgent priority (all of them go first)
  totalAhead: number; // everyone who will be seen before you, as things stand
}

// Positions for every waiting entry of one service
export const positionsFor = (waiting: QueueItem[]): Map<string, Position> => {
  const sorted = [...waiting].sort(compareQueue);
  const groupSizes = new Map<Priority, number>();
  for (const e of sorted) groupSizes.set(e.priority, (groupSizes.get(e.priority) ?? 0) + 1);

  const result = new Map<string, Position>();
  let seenInGroup = 0;
  let current: Priority | null = null;
  sorted.forEach((e, index) => {
    if (e.priority !== current) {
      current = e.priority;
      seenInGroup = 0;
    }
    seenInGroup++;
    result.set(e.id, {
      positionInPriority: seenInGroup,
      priorityGroupSize: groupSizes.get(e.priority)!,
      moreUrgentAhead: index - (seenInGroup - 1),
      totalAhead: index,
    });
  });
  return result;
};

const quantile = (values: number[], q: number) => {
  const s = [...values].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};

export interface Pace {
  basis: 'history' | 'capacity';
  slowWeek: number; // patients seen in a slow week
  typicalWeek: number;
  fastWeek: number;
  variance: number; // how much the weekly count varies (sample variance)
  weeksOfHistory: number; // 0 when based on the stated capacity
}

// How many patients the service sees per week. Null when there's nothing honest to base it on.
export const paceFrom = (weeklySeen: number[], weeklyCapacity: number | null): Pace | null => {
  if (weeklySeen.length >= MIN_HISTORY_WEEKS && weeklySeen.some((n) => n > 0)) {
    const typical = weeklySeen.reduce((a, b) => a + b, 0) / weeklySeen.length;
    return {
      basis: 'history',
      slowWeek: Math.max(quantile(weeklySeen, 0.25), typical * 0.5, 0.25),
      typicalWeek: typical,
      fastWeek: Math.max(quantile(weeklySeen, 0.75), typical),
      variance: weeklySeen.reduce((a, b) => a + (b - typical) ** 2, 0) / (weeklySeen.length - 1),
      weeksOfHistory: weeklySeen.length,
    };
  }
  if (weeklyCapacity && weeklyCapacity > 0) {
    // No history yet: trust the clinic's stated capacity, give or take 20%
    return { basis: 'capacity', slowWeek: weeklyCapacity * 0.8, typicalWeek: weeklyCapacity, fastWeek: weeklyCapacity * 1.2,
      variance: (weeklyCapacity * 0.2) ** 2, weeksOfHistory: 0 };
  }
  return null;
};

export interface Estimate {
  lowWeeks: number; // 0 = within the coming week
  highWeeks: number; // capped at MAX_ESTIMATE_WEEKS
  basis: Pace['basis'];
}

// Standard normal cumulative probability (Abramowitz and Stegun 26.2.17, accurate to about 1e-7)
const normalCdf = (z: number) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};

// How much of "we don't know the true pace" to add to the week-to-week randomness. Tuned with the backtest:
// 0 gives narrow ranges that are wrong half the time, 1 gives ranges too wide to be useful.
const PACE_UNCERTAINTY = 0.5;

// Weeks until this patient is seen, as a range.
//   moreUrgentArrivalsPerWeek: new referrals per week with a more urgent priority; each one is seen first, so
//     only what's left of the pace moves this patient forward. When urgent referrals use it all, the honest
//     answer is "more than two years".
//   leaveRatePerWeek: the share of waiting patients who leave the list in a week (0.01 = 1%).
// Over k weeks the patient moves forward by about k * (pace - urgent arrivals), give or take a spread that
// grows with k (weekly ups and downs) and with k squared (the pace itself is only known from a few weeks).
export const estimateWait = (position: Position, pace: Pace | null, moreUrgentArrivalsPerWeek: number, leaveRatePerWeek = 0): Estimate | null => {
  if (!pace) return null;
  const forward = pace.typicalWeek - moreUrgentArrivalsPerWeek;
  const weeklyVariance = Math.max(pace.variance + moreUrgentArrivalsPerWeek, 0.25); // urgent arrivals vary too
  const knownFrom = Math.max(pace.weeksOfHistory, MIN_HISTORY_WEEKS);
  const chanceSeenBy = (k: number) => {
    const toSee = position.totalAhead * (1 - leaveRatePerWeek) ** k + 1; // everyone still ahead, then you
    const spread = Math.sqrt(weeklyVariance * (k + (PACE_UNCERTAINTY * k * k) / knownFrom));
    return normalCdf((k * forward - toSee) / spread);
  };
  // Week w means "seen during week w" (0 = this coming week), so it's the first k with enough chance, minus 1
  const firstWeek = (chance: number) => {
    for (let k = 1; k <= MAX_ESTIMATE_WEEKS; k++) if (chanceSeenBy(k) >= chance) return k - 1;
    return MAX_ESTIMATE_WEEKS;
  };
  const lowWeeks = firstWeek(0.1);
  return { lowWeeks, highWeeks: Math.max(firstWeek(0.9), lowWeeks), basis: pace.basis };
};

export type EstimateChangeReason = 'moved_up' | 'more_urgent_patients' | 'clinic_pace';

// Whether a new estimate differs enough from the one the patient last saw to tell them, and why.
// Small wobbles are ignored, so patients aren't notified every time the average moves a little.
export const describeChange = (
  before: { lowWeeks: number; highWeeks: number; moreUrgentAhead: number } | null,
  after: { lowWeeks: number; highWeeks: number; moreUrgentAhead: number },
): EstimateChangeReason | null => {
  if (!before) return null;
  const diff = after.highWeeks - before.highWeeks;
  const big = Math.abs(diff) >= 2 || (Math.abs(diff) >= 1 && Math.abs(diff) / Math.max(before.highWeeks, 1) >= 0.25);
  if (!big) return null;
  if (diff < 0) return 'moved_up';
  return after.moreUrgentAhead > before.moreUrgentAhead ? 'more_urgent_patients' : 'clinic_pace';
};

export const daysWaiting = (referredAt: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - referredAt.getTime()) / 86_400_000));
export const overTarget = (priority: Priority, referredAt: Date, now: Date) => daysWaiting(referredAt, now) > TARGET_DAYS[priority];
