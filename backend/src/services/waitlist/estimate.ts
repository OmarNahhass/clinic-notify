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
// The range comes from the clinic's slower and faster weeks (25th and 75th percentile), never one date.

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
    };
  }
  if (weeklyCapacity && weeklyCapacity > 0) {
    // No history yet: trust the clinic's stated capacity, give or take 20%
    return { basis: 'capacity', slowWeek: weeklyCapacity * 0.8, typicalWeek: weeklyCapacity, fastWeek: weeklyCapacity * 1.2 };
  }
  return null;
};

export interface Estimate {
  lowWeeks: number; // 0 = within the coming week
  highWeeks: number; // capped at MAX_ESTIMATE_WEEKS
  basis: Pace['basis'];
}

// Weeks until this patient is seen, as a range. moreUrgentArrivalsPerWeek: new referrals per week with a more
// urgent priority than this patient's; each one is seen first, so only what's left of the pace moves this
// patient forward (never less than a quarter of it: urgent patients don't stop the list entirely).
export const estimateWait = (position: Position, pace: Pace | null, moreUrgentArrivalsPerWeek: number): Estimate | null => {
  if (!pace) return null;
  const effective = (rate: number) => Math.max(rate - moreUrgentArrivalsPerWeek, rate * 0.25);
  const toSee = position.totalAhead + 1; // everyone ahead, then you
  const weeks = (rate: number) => Math.min(Math.ceil(toSee / effective(rate)) - 1, MAX_ESTIMATE_WEEKS);
  const lowWeeks = Math.max(weeks(pace.fastWeek), 0);
  const highWeeks = Math.max(weeks(pace.slowWeek), lowWeeks);
  return { lowWeeks, highWeeks, basis: pace.basis };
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
