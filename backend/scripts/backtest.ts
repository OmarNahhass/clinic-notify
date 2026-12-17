// ============================================
// WAIT ESTIMATE BACKTEST
// ============================================
// Do the waiting list's estimates come true? This replays simulated waiting lists week by week. Every week,
// each waiting patient gets the estimate the real system would show them at that moment (the same functions
// as services/waitlist, using only what was known then). When the patient is finally seen, we check whether
// the actual wait fell inside the range they were shown.
//
//   npm run backtest                 every scenario, 20 runs each
//   npm run backtest -- --runs 5     quicker
//
// Coverage alone can be gamed (always saying "0 to 104 weeks" would score 100%), so the report also gives
// how wide the ranges were and how far off their middle was. All data is simulated; no database is used.
// Results and method: docs/ESTIMATES.md

import { estimateWait, Estimate, MAX_ESTIMATE_WEEKS, paceFrom, positionsFor, Priority, PRIORITIES, priorityRank, QueueItem } from '../src/services/waitlist/estimate';

type Estimator = (position: ReturnType<typeof positionsFor> extends Map<string, infer P> ? P : never,
  weeklySeen: number[], weeklyCapacity: number, moreUrgentPerWeek: number, leaveRate: number) => Estimate | null;

// ---- What production does now (services/waitlist/queue.ts: paceFrom, then estimateWait) ----
export const currentEstimator: Estimator = (position, weeklySeen, capacity, moreUrgent, leaveRate) =>
  estimateWait(position, paceFrom(weeklySeen, capacity), moreUrgent, leaveRate);

// ---- The first version, kept to compare against: slow and fast weeks (25th and 75th percentile) divided into
// the patients ahead, with urgent referrals never taking more than 75% of the pace ----
export const previousEstimator: Estimator = (position, weeklySeen, capacity, moreUrgent) => {
  const pace = paceFrom(weeklySeen, capacity);
  if (!pace) return null;
  const effective = (rate: number) => Math.max(rate - moreUrgent, rate * 0.25);
  const weeks = (rate: number) => Math.min(Math.ceil((position.totalAhead + 1) / effective(rate)) - 1, MAX_ESTIMATE_WEEKS);
  const lowWeeks = Math.max(weeks(pace.fastWeek), 0);
  return { lowWeeks, highWeeks: Math.max(weeks(pace.slowWeek), lowWeeks), basis: pace.basis };
};

// ---- Scenarios ----
interface Scenario {
  name: string;
  capacity: (week: number) => number; // patients the clinic can see that week, on average
  arrivals: number; // new referrals per week, on average
  backlog: number; // patients waiting when the simulation starts
}

const SCENARIOS: Scenario[] = [
  { name: 'Steady (referrals match capacity)', capacity: () => 10, arrivals: 10, backlog: 120 },
  { name: 'Growing (15% more referrals than capacity)', capacity: () => 10, arrivals: 11.5, backlog: 120 },
  { name: 'Shrinking (15% fewer referrals)', capacity: () => 10, arrivals: 8.5, backlog: 200 },
  { name: 'Capacity drops 30% in week 20', capacity: (w) => (w < 20 ? 10 : 7), arrivals: 8, backlog: 120 },
  { name: 'Summer slowdown (half capacity, 6 weeks)', capacity: (w) => (w % 52 >= 26 && w % 52 < 32 ? 5 : 11), arrivals: 9.5, backlog: 120 },
];

const PRIORITY_MIX: [Priority, number][] = [['A', 0.04], ['B', 0.08], ['C', 0.2], ['D', 0.52], ['E', 0.16]];
const HISTORY_WEEKS = 8; // as in queue.ts
const WARMUP = 26; // weeks simulated before estimates are scored, so there is history
const SCORED_WEEKS = 52; // estimates given in these weeks are scored
const TAIL = 160; // weeks simulated after, so (almost) everyone estimated is eventually seen
const LEAVE_PER_WEEK = 0.007;

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Result {
  scored: number; // estimates whose patient was seen
  inside: number;
  early: number; // seen sooner than the low end
  late: number; // seen later than the high end
  widthSum: number;
  absErrorSum: number; // |actual - middle of the range|
  censored: number; // estimates whose patient was never seen in the simulation
  firstScored: number; // the estimate each patient got when they joined
  firstInside: number;
  byPriority: Record<Priority, { scored: number; inside: number; late: number; widthSum: number; waitSum: number }>;
}

const emptyResult = (): Result => ({ scored: 0, inside: 0, early: 0, late: 0, widthSum: 0, absErrorSum: 0, censored: 0, firstScored: 0, firstInside: 0,
  byPriority: Object.fromEntries(PRIORITIES.map((p) => [p, { scored: 0, inside: 0, late: 0, widthSum: 0, waitSum: 0 }])) as Result['byPriority'] });
const addResult = (into: Result, r: Result) => {
  for (const k of Object.keys(into) as (keyof Result)[]) if (k !== 'byPriority') (into[k] as number) += r[k] as number;
  for (const p of PRIORITIES) for (const k of ['scored', 'inside', 'late', 'widthSum', 'waitSum'] as const) into.byPriority[p][k] += r.byPriority[p][k];
};

export const runScenario = (scenario: Scenario, estimator: Estimator, seed: number): Result => {
  const random = mulberry32(seed);
  const pickPriority = (): Priority => {
    let r = random();
    for (const [p, share] of PRIORITY_MIX) if ((r -= share) < 0) return p;
    return 'D';
  };
  let nextId = 0;
  interface Patient extends QueueItem { joined: number; estimates: [number, number, number][] }
  let waiting: Patient[] = [];
  const seenPerWeek: number[] = [];
  const arrivalsPerWeek: Record<Priority, number>[] = [];
  const leftPerWeek: [number, number][] = []; // [patients who left, patients waiting]
  const result = emptyResult();

  for (let i = 0; i < scenario.backlog; i++) {
    const r = random();
    waiting.push({ id: String(nextId++), priority: r < 0.6 ? 'D' : r < 0.9 ? 'E' : 'C', referredAt: new Date((-40 + random() * 40) * 7 * 86_400_000), joined: -1, estimates: [] });
  }

  const end = WARMUP + SCORED_WEEKS + TAIL;
  for (let week = 0; week < end; week++) {
    const scoring = week >= WARMUP && week < WARMUP + SCORED_WEEKS;

    // ---- Estimates at the start of the week, from the last 8 weeks only ----
    if (scoring) {
      const recentSeen = seenPerWeek.slice(-HISTORY_WEEKS);
      const recentArrivals = arrivalsPerWeek.slice(-HISTORY_WEEKS);
      const arrivalRate = (p: Priority) => recentArrivals.reduce((s, a) => s + a[p], 0) / Math.max(1, recentArrivals.length);
      const recentLeft = leftPerWeek.slice(-HISTORY_WEEKS);
      const leaveRate = recentLeft.reduce((s, [l]) => s + l, 0) / Math.max(1, recentLeft.reduce((s, [, w]) => s + w, 0));
      const positions = positionsFor(waiting);
      for (const patient of waiting) {
        const moreUrgent = PRIORITIES.filter((p) => priorityRank(p) < priorityRank(patient.priority)).reduce((s, p) => s + arrivalRate(p), 0);
        const estimate = estimator(positions.get(patient.id)!, recentSeen, scenario.capacity(week), moreUrgent, leaveRate);
        if (estimate) patient.estimates.push([week, estimate.lowWeeks, estimate.highWeeks]);
      }
    }

    // ---- The clinic sees the top of the list ----
    const capacity = Math.max(0, Math.round(scenario.capacity(week) * (0.7 + random() * 0.6)));
    waiting.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.referredAt.getTime() - b.referredAt.getTime());
    const seen = waiting.slice(0, capacity);
    waiting = waiting.slice(capacity);
    seenPerWeek.push(seen.length);
    for (const patient of seen) {
      patient.estimates.forEach(([given, low, high], i) => {
        const actual = week - given; // 0 = seen the week the estimate was given
        result.scored++;
        result.widthSum += high - low;
        result.absErrorSum += Math.abs(actual - (low + high) / 2);
        const inside = actual >= low && actual <= high;
        const bp = result.byPriority[patient.priority];
        bp.scored++;
        bp.widthSum += high - low;
        bp.waitSum += actual;
        if (inside) bp.inside++;
        if (actual > high) bp.late++;
        if (inside) result.inside++;
        else if (actual < low) result.early++;
        else result.late++;
        if (i === 0 && patient.joined === given - 1) {
          result.firstScored++;
          if (inside) result.firstInside++;
        }
      });
    }

    // ---- A few leave the list; their estimates can't be checked ----
    const before = waiting.length;
    waiting = waiting.filter(() => random() >= LEAVE_PER_WEEK);
    leftPerWeek.push([before - waiting.length, before]);

    // ---- New referrals during the week ----
    const counts = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
    const n = Math.round(scenario.arrivals * (0.6 + random() * 0.8));
    for (let i = 0; i < n; i++) {
      const priority = pickPriority();
      counts[priority]++;
      waiting.push({ id: String(nextId++), priority, referredAt: new Date((week + random()) * 7 * 86_400_000), joined: week, estimates: [] });
    }
    arrivalsPerWeek.push(counts);
  }
  for (const patient of waiting) result.censored += patient.estimates.length;
  return result;
};

const pct = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`);

export const report = (estimator: Estimator, runs: number) => {
  const rows: string[] = ['| Scenario | Inside the range | Seen earlier | Seen later | Range width (weeks) | Error vs middle (weeks) | At joining: inside |', '|---|---|---|---|---|---|---|'];
  const total = emptyResult();
  for (const scenario of SCENARIOS) {
    const r = emptyResult();
    for (let run = 0; run < runs; run++) {
      addResult(r, runScenario(scenario, estimator, 1000 + run));
    }
    addResult(total, r);
    rows.push(`| ${scenario.name} | ${pct(r.inside, r.scored)} | ${pct(r.early, r.scored)} | ${pct(r.late, r.scored)} | ${(r.widthSum / r.scored).toFixed(1)} | ${(r.absErrorSum / r.scored).toFixed(1)} | ${pct(r.firstInside, r.firstScored)} |`);
  }
  rows.push(`| **All** | **${pct(total.inside, total.scored)}** | ${pct(total.early, total.scored)} | ${pct(total.late, total.scored)} | ${(total.widthSum / total.scored).toFixed(1)} | ${(total.absErrorSum / total.scored).toFixed(1)} | ${pct(total.firstInside, total.firstScored)} |`);
  const byPriority = ['| Priority | Share of estimates | Inside the range | Seen later | Average wait (weeks) | Range width (weeks) |', '|---|---|---|---|---|---|',
    ...PRIORITIES.map((p) => { const b = total.byPriority[p]; return `| ${p} | ${pct(b.scored, total.scored)} | ${pct(b.inside, b.scored)} | ${pct(b.late, b.scored)} | ${(b.waitSum / b.scored).toFixed(1)} | ${(b.widthSum / b.scored).toFixed(1)} |`; })];
  return { table: rows.join('\n'), byPriority: byPriority.join('\n'), total };
};

if (require.main === module) {
  const runsArg = process.argv.indexOf('--runs');
  const runs = runsArg > -1 ? Number(process.argv[runsArg + 1]) : 20;
  for (const [name, estimator] of [['Before: slow and fast weeks', previousEstimator], ['Now: 80% interval', currentEstimator]] as const) {
    const { table, byPriority, total } = report(estimator, runs);
    console.log(`\n## ${name}: ${runs} runs per scenario, ${total.scored.toLocaleString('en-US')} estimates checked`);
    console.log(`(${total.firstScored.toLocaleString('en-US')} patients' first estimates; ${total.censored.toLocaleString('en-US')} estimates never checked because the patient was still waiting at the end)\n`);
    console.log(table);
    console.log('\n' + byPriority);
  }
}
