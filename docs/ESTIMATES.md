# Do the wait estimates come true?

Every waiting patient sees a range such as "5 to 8 weeks". A range is only useful if real waits land inside it,
so `scripts/backtest.ts` checks that. It replays simulated waiting lists week by week. Every week, each waiting
patient gets the estimate the real code would show them at that moment (the same functions as
`services/waitlist/estimate.ts`, given only what was known then). When the patient is finally seen, the backtest
checks whether the actual wait fell inside that range.

```bash
cd backend
npm run backtest              # 5 scenarios x 20 runs, about 350,000 estimates (a few minutes)
npm run backtest -- --runs 5  # quicker
```

All data is simulated. No database is used and no real patient data is involved.

## The simulation

- **Referrals** arrive at random each week (±40% around the average), with a mix of priorities: A 4%, B 8%,
  C 20%, D 52%, E 16%.
- **The clinic** sees the top of the list each week, strictly in queue order (priority, then referral date). How
  many it sees varies ±30% around its capacity.
- **0.7% of waiting patients leave the list each week** (no longer needed, seen elsewhere).
- **26 weeks of warm-up** come first, so there is history. Then estimates are scored for 52 weeks, and the
  simulation keeps running 160 more weeks so almost every scored patient is eventually seen.

Five scenarios, 20 runs each with different random seeds:

| Scenario | Capacity per week | Referrals per week |
|---|---|---|
| Steady | 10 | 10 |
| Growing | 10 | 11.5 |
| Shrinking | 10 | 8.5 |
| Capacity drops 30% in week 20 | 10, then 7 | 8 |
| Summer slowdown | 11, but 5 for 6 weeks each summer | 9.5 |

**What counts:** whether the actual wait was inside the range, and if not, whether the patient was seen earlier or
later. Being seen later than promised is the worse miss. Coverage alone can be gamed (always saying "0 to 104 weeks"
scores 100%), so the report also gives how wide the ranges were.

## Before: slow and fast weeks

The first version divided the patients ahead by the clinic's slow and fast weeks (25th and 75th percentile of
the last 8 weeks), after taking off the more urgent referrals expected each week. It assumed urgent referrals
never take more than 75% of the clinic's time.

Only **42%** of waits landed inside the range, and **31.5%** were later than its high end. The cause was priority E:

| Priority | Share of estimates | Inside the range | Seen later | Average wait (weeks) | Range width (weeks) |
|---|---|---|---|---|---|
| A | 0.6% | 100.0% | 0.0% | 0.0 | 0.0 |
| B | 1.2% | 100.0% | 0.0% | 0.0 | 0.0 |
| C | 2.8% | 99.7% | 0.1% | 0.0 | 0.0 |
| D | 24.4% | 66.8% | 1.9% | 2.2 | 1.5 |
| E | 71.0% | 29.7% | 43.7% | 38.2 | 8.1 |

Two things were wrong:

1. **The 75% cap was a hidden promise.** When urgent referrals use nearly all the capacity, priority E really does
   stall. The cap still told those patients the list would move.
2. **The range didn't grow with the wait.** A patient 300 places back got a range as tight, in proportion, as one
   10 places back. But week-to-week ups and downs add up, and so does not knowing the true pace from only 8 weeks.

## Now: an 80% interval

Over k weeks, a patient moves forward by about k × (patients seen per week − more urgent referrals per week). The
amount is uncertain in two ways:

- **Weekly ups and downs** add up like a random walk: their spread grows with √k.
- **The pace itself** is only known from the last 8 weeks, and an error in it grows with k.

The patients ahead shrink too, as some leave the list. The clinic's own leave rate is measured from the last 8
weeks.

The range runs from the first week with a 10% chance of having been seen to the first week with a 90% chance (a
normal approximation). When more urgent referrals use all the capacity, the answer is "more than 2 years" rather
than a number. The weight given to "not knowing the true pace" (0.5) was chosen with this backtest: 0 gave narrow
ranges that were wrong half the time, and 1 gave ranges too wide to be useful.

| Scenario | Inside the range | Seen earlier (now) | Seen later | Range width (weeks) | At joining: inside |
|---|---|---|---|---|---|
| Steady | 41.0% → **77.3%** | 18.8% | 37.7% → **3.8%** | 5.4 → 46.1 | 77.6% → 92.3% |
| Growing | 36.8% → **64.8%** | 11.7% | 46.0% → **23.5%** | 4.9 → 27.7 | 76.8% → 88.0% |
| Shrinking | 59.2% → **78.6%** | 18.1% | 4.0% → **3.2%** | 7.6 → 19.3 | 86.5% → 95.1% |
| Capacity drops 30% | 22.2% → **65.5%** | 13.0% | 65.6% → **21.5%** | 5.0 → 45.3 | 72.9% → 89.8% |
| Summer slowdown | 46.0% → **61.7%** | 35.9% | 5.9% → **2.4%** | 8.0 → 26.4 | 79.0% → 88.5% |
| **All** | 42.0% → **70.4%** | 18.7% | 31.5% → **10.9%** | 6.1 → 32.6 | 78.6% → **90.7%** |

349,207 estimates checked per version, from 45,672 patients.

| Priority | Inside the range | Seen later | Average wait (weeks) | Range width (weeks) |
|---|---|---|---|---|
| D | 66.8% → **87.3%** | 1.9% → 1.1% | 2.2 | 1.5 → 2.3 |
| E | 29.7% → **62.8%** | 43.7% → **15.0%** | 38.2 | 8.1 → 45.1 |

## What this means

- **The estimate a patient gets when they join is right 91% of the time** (it was 79%).
- **Patients are told too optimistic a wait 11% of the time instead of 31.5%.** That was the change that
  mattered most: a patient who is seen sooner than expected is pleased, while one who is seen later stops trusting the page.
- **Priority D (most referrals) gets ranges about 2 weeks wide that hold 87% of the time.**
- **Priority E gets wide ranges, honestly.** Under strict priority, an E patient moves only with whatever capacity
  urgent referrals leave over, and that changes a lot from week to week. A wide range ("20 to 60 weeks") or "more
  than 2 years" is the truthful answer, and it is still right only 63% of the time. In the demo's simulated
  history, no priority E patient was seen in the last 8 weeks at any of the three clinics, so the rheumatology and orthopedics E patients
  are told "more than 2 years".

## Limits

- The simulation assumes clinics see patients strictly in queue order. Real clinics sometimes don't (a cancelled
  slot given to whoever can come tomorrow), which would help priority E.
- Sudden changes (capacity dropping by 30%) are still the weakest case: for 8 weeks the history describes a clinic
  that no longer exists.
- Real clinic data would be the true test. This backtest shows the method is sound on lists that behave like the
  scenarios above, not that it is right for every clinic.
