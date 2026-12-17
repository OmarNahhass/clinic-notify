# Transparent waiting list

**The problem.** In Quebec, a patient referred to a specialist can wait months, sometimes over a year, and usually
hears nothing until the day they're called. The provincial targets are A ≤ 3 days, B ≤ 10 days, C ≤ 28 days,
D ≤ 3 months and E ≤ 1 year, and many requests miss them: in a November 2024 snapshot, 77% of priority D and 58% of
priority E requests were past target. Not knowing where you stand drives anxiety and repeat calls to the clinic.

**The idea.** A specialist clinic runs its waiting list in Clinic Notify. Every patient gets a private status page
that answers three questions honestly: *Where am I? About how long? What changed, and why?*

Clinic Notify's existing lab-result callbacks stay; the waiting list is a second, larger module that reuses its
staff accounts, notifications, French support, audit trail and demo setup.

## Principles

1. **Position within your own priority.** Urgent patients go first, so an overall rank would move backwards. Patients
   see their place among people with the same priority, plus how many more urgent patients are waiting.
2. **A range, not a promise.** Estimates come from how many patients the clinic actually saw recently, and are shown
   as a range ("5 to 8 weeks"), an 80% interval that is checked by a backtest ([ESTIMATES.md](ESTIMATES.md)). With
   too little history, the page says so instead of inventing a number.
3. **Every change is explained.** The status page keeps a timeline: joined the list, estimate updated (and why),
   priority changed (and why), appointment booked.
4. **Never another patient's details.** Patients see counts, never names or anyone else's data.
5. **The list stays honest.** Patients are asked every few weeks whether they still need the visit, and can leave the
   list themselves. Patients who no longer need it don't hold others back.

## Phases

| Phase | What | Done when |
|---|---|---|
| 1. Core | Waiting-list data model, ordering (priority, then referral date), position, wait estimate from throughput, event timeline, API for staff | Tested in Jest, documented in API.md |
| 2. Staff screens | Waiting list board (filter by service and priority), add a referral, change priority with a reason, book, mark seen, remove; weekly capacity per service | Browser tests |
| 3. Patient page | Private link (no login), position, estimate, timeline, English/French, "I no longer need this", phone-friendly | Browser tests, accessibility check |
| 4. Notifications | Link on joining; message when the estimate changes a lot, when it's nearly your turn, when booked; periodic "still need this?" check | Jest |
| 5. Insight | Analytics: waits against the A to E targets, share over target, throughput, list growth | Browser tests |
| 6. Demo and polish | Fictional specialist clinic (several services, months of history), live demo, README, resume line | Live demo checked end to end |

## Out of scope (stated, not hidden)

- **Provincial lists** (GAMF family-doctor list, CRDS referrals) belong to the government and aren't available to
  outside apps. This works on a clinic's own list.
- **Clinical triage.** The referring doctor or the clinic sets the priority; the app never decides urgency.
