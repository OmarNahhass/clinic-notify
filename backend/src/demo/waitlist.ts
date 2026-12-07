import crypto from 'crypto';
import { Knex } from 'knex';
import { encrypt } from '../services/crypto';
import { toPatientInsert } from '../models/Patient';
import { Priority, PRIORITIES, TARGET_DAYS } from '../services/waitlist/estimate';
import { hashStatusToken, newStatusToken, refreshService } from '../services/waitlist/queue';

// ============================================
// DEMO WAITING LISTS  (docs/WAITLIST.md, phase 6)
// ============================================
// Three specialist services with six months of FAKE history, simulated week by week: referrals arrive (mostly
// routine, a few urgent), the clinic sees about its weekly capacity in queue order (most urgent, then longest
// waiting), urgent referrals get the clinic's urgent slots, and a few patients leave the list. What's left is the
// list today, with real positions and estimates, a timeline for each patient and the messages they were sent.
// Each list starts with a backlog, and referrals arrive a little faster than the clinic can see them, so routine
// and elective patients wait months and some are past their target, as on real specialist lists. Uses the demo's seeded random, so the lists are the same every time, apart from the dates.

const DAY = 86_400_000;
const WEEKS = 26;

export interface DemoWaitlistContext {
  db: Knex.Transaction;
  clinicId: string;
  french: boolean;
  now: Date;
  today: Date; // the clinic's calendar day, as a UTC midnight
  random: () => number;
  pick: <T>(items: T[]) => T;
  between: (min: number, max: number) => number;
  clinicTime: (day: Date, hour: number, minute?: number) => Date;
  firstNames: string[];
  lastNames: string[];
  areaCodes: string[];
  staff: { id: string }[];
  ipOf: Record<string, string>;
  audit: Record<string, unknown>[];
}

interface Sim {
  id: string;
  patientId: string;
  serviceId: string;
  priority: Priority;
  referredAt: Date;
  createdAt: Date;
  status: 'waiting' | 'booked' | 'seen' | 'removed';
  bookedAt?: Date;
  bookedFor?: Date;
  seenAt?: Date;
  removedAt?: Date;
  removedReason?: string;
  provider: string;
}

const SERVICES = [
  // [English name, French name, weekly capacity, referrals a week, on the list six months ago, oldest of those (days)]
  ['Rheumatology: new consultation', 'Rhumatologie : nouvelle consultation', 5, 7.2, 70, 300],
  ['Dermatology: new consultation', 'Dermatologie : nouvelle consultation', 8, 10, 60, 150],
  ['Orthopedics: knee and hip', 'Orthopédie : genou et hanche', 3, 4.4, 55, 420],
] as const;

// Most referrals are routine; a few are urgent
const PRIORITY_MIX: [Priority, number][] = [['A', 0.04], ['B', 0.08], ['C', 0.2], ['D', 0.52], ['E', 0.16]];
const REMOVE_REASONS = ['no_longer_needed', 'no_longer_needed', 'seen_elsewhere', 'unreachable', 'duplicate'];

export const seedDemoWaitlists = async (ctx: DemoWaitlistContext) => {
  const { db, clinicId, french, now, random, between, pick, clinicTime } = ctx;
  const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
  const rank = (p: Priority) => PRIORITIES.indexOf(p);
  const queueOrder = (a: Sim, b: Sim) => rank(a.priority) - rank(b.priority) || a.referredAt.getTime() - b.referredAt.getTime();
  // A weekday at office hours, `days` after a Monday
  const officeTime = (monday: Date, day: number) => clinicTime(addDays(monday, day), between(9, 16), between(0, 59));
  const priorityOf = () => {
    let r = random();
    for (const [p, share] of PRIORITY_MIX) if ((r -= share) < 0) return p;
    return 'D';
  };
  const providers = french
    ? ['Dre Lemieux, GMF du Plateau', 'Dr Nguyen, CLSC Saint-Louis-du-Parc', 'Dre Haddad, GMF Mile End', 'Dr Pelletier, Clinique Rosemont']
    : ['Dr. Osei, Bayview Family Health', 'Dr. Morrison, Eastview Health Team', 'Dr. Kaur, Danforth Medical', 'Dr. Leblanc, Junction Clinic'];

  // Monday of the week 26 weeks ago, in the clinic's calendar
  const dayOfWeek = (ctx.today.getUTCDay() + 6) % 7; // Monday = 0
  const firstMonday = addDays(ctx.today, -dayOfWeek - WEEKS * 7);

  const patients: Record<string, unknown>[] = [];
  const entries: Sim[] = [];
  let patientNo = 0;
  const newEntry = (serviceId: string, priority: Priority, createdAt: Date, referredAt: Date): Sim => {
    patientNo++;
    const first = pick(ctx.firstNames);
    const last = pick(ctx.lastNames);
    const patientId = crypto.randomUUID();
    patients.push({
      id: patientId,
      ...toPatientInsert({
        clinicId,
        ehrPatientId: `W-${20_000 + patientNo}`,
        name: `${first} ${last}`,
        phone: `+1${ctx.areaCodes[patientNo % ctx.areaCodes.length]}55501${String(100 + (patientNo % 100)).slice(1)}`, // 555-01xx: fiction
        preferredChannel: 'sms',
        language: random() < 0.12 ? (french ? 'en' : 'fr') : undefined,
      }),
      created_at: createdAt,
      updated_at: createdAt,
    });
    const entry: Sim = { id: crypto.randomUUID(), patientId, serviceId, priority, referredAt, createdAt, status: 'waiting', provider: pick(providers) };
    entries.push(entry);
    return entry;
  };

  for (const [nameEn, nameFr, capacity, perWeek, backlog, oldest] of SERVICES) {
    const [service] = await db('waitlist_services').insert({
      clinic_id: clinicId, name: french ? nameFr : nameEn, weekly_capacity: capacity, created_at: addDays(firstMonday, -7),
    }).returning('id');
    const list: Sim[] = [];

    // The list as it was six months ago: mostly routine and elective, referred over the months before
    for (let i = 0; i < backlog; i++) {
      const r = random();
      const priority: Priority = r < 0.55 ? 'D' : r < 0.9 ? 'E' : 'C';
      const referredAt = officeTime(firstMonday, -between(7, oldest));
      list.push(newEntry(service.id, priority, addDays(referredAt, between(1, 6)), referredAt));
    }

    for (let week = 0; week < WEEKS + 1; week++) {
      const monday = addDays(firstMonday, week * 7);

      // ---- Seen this week: the top of the list, booked a week or two ahead ----
      const toSee = Math.max(0, Math.round(capacity * (0.75 + random() * 0.5)));
      const queue = list.filter((e) => e.status === 'waiting' && e.createdAt < monday).sort(queueOrder).slice(0, toSee);
      for (const e of queue) {
        const visit = officeTime(monday, between(0, 4));
        const bookedAt = new Date(Math.max(e.createdAt.getTime() + 3_600_000, visit.getTime() - between(5, 16) * DAY));
        Object.assign(e, { bookedAt, bookedFor: visit });
        if (visit < now) Object.assign(e, { status: 'seen', seenAt: visit });
        else if (bookedAt < now) e.status = 'booked';
        else Object.assign(e, { bookedAt: undefined, bookedFor: undefined });
      }

      // ---- A few leave the list ----
      for (const e of list) {
        if (e.status === 'waiting' && e.createdAt < monday && random() < 0.007) {
          const at = officeTime(monday, between(0, 4));
          if (at < now) Object.assign(e, { status: 'removed', removedAt: at, removedReason: pick(REMOVE_REASONS) });
        }
      }

      // ---- New referrals this week ----
      const arrivals = Math.round(perWeek * (0.6 + random() * 0.8));
      for (let i = 0; i < arrivals; i++) {
        const createdAt = officeTime(monday, between(0, 4));
        if (createdAt >= now) continue;
        const priority = priorityOf();
        // Urgent referrals reach the list the day they're made; routine ones can sit a few days in the fax pile
        const delay = priority === 'A' ? 0 : priority === 'B' ? between(0, 1) : between(0, 6);
        const e = newEntry(service.id, priority, createdAt, addDays(createdAt, -delay));
        list.push(e);
        // Urgent referrals get the clinic's urgent slots: seen within days, not in the weekly queue
        if (priority === 'A' || (priority === 'B' && random() < 0.5)) {
          const visit = clinicTime(addDays(new Date(Date.UTC(createdAt.getUTCFullYear(), createdAt.getUTCMonth(), createdAt.getUTCDate())), between(1, priority === 'A' ? 3 : 10)), between(9, 15));
          const bookedAt = new Date(createdAt.getTime() + between(1, 4) * 3_600_000);
          if (visit < now) Object.assign(e, { status: 'seen', bookedAt, bookedFor: visit, seenAt: visit });
          else if (bookedAt < now) Object.assign(e, { status: 'booked', bookedAt, bookedFor: visit });
        }
      }
    }
  }

  // ---- Write it all: patients, entries, timelines, messages ----
  const insert = async (table: string, rows: Record<string, unknown>[]) => {
    for (let i = 0; i < rows.length; i += 400) await db(table).insert(rows.slice(i, i + 400));
  };
  await insert('patients', patients);

  const entryRows: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const messages: Record<string, unknown>[] = [];
  const sent = (entry: Sim, kind: string, at: Date, data: Record<string, unknown> | null = null) => {
    const sentAt = new Date(at.getTime() + between(1, 3) * 60_000);
    if (sentAt >= now) return;
    messages.push({ clinic_id: clinicId, entry_id: entry.id, kind, data, status: 'sent', channels: ['sms'], attempts: 1, scheduled_for: at,
      sent_at: sentAt, provider_message_id: `SMdemo-w${messages.length}`, created_at: at, updated_at: sentAt });
  };
  const event = (entry: Sim, type: string, at: Date, data: Record<string, unknown> = {}) =>
    events.push({ entry_id: entry.id, clinic_id: clinicId, type, data, occurred_at: at });

  for (const e of entries) {
    const closedAt = e.seenAt ?? e.removedAt ?? now;
    let lastConfirmed = e.createdAt;

    event(e, 'joined', e.createdAt, { priority: e.priority, referredAt: e.referredAt });
    sent(e, 'joined', e.createdAt);
    // Some referrals were made more urgent after new information from the family doctor
    const lessUrgent = PRIORITIES[rank(e.priority) + 1];
    if (lessUrgent && random() < 0.06) {
      const at = addDays(e.createdAt, between(3, 20));
      if (at < closedAt) event(e, 'priority_changed', at, { from: lessUrgent, to: e.priority, reason: 'clinical_update' });
    }
    // Long waits: asked every 8 weeks whether they still need it; most said yes
    for (let at = addDays(e.createdAt, 56); at < closedAt && at < (e.bookedAt ?? now); at = addDays(at, 56)) {
      sent(e, 'still_needed', at);
      if (random() < 0.8) {
        // Answered on their phone in the daytime, within a couple of days
        const answered = clinicTime(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + between(0, 2))), between(8, 20), between(0, 59));
        if (answered > at && answered < now && answered < closedAt) {
          event(e, 'confirmed', answered);
          lastConfirmed = answered;
        }
      }
    }
    if (e.bookedAt && e.bookedFor) {
      event(e, 'booked', e.bookedAt, { bookedFor: e.bookedFor });
      sent(e, 'booked', e.bookedAt, { bookedFor: e.bookedFor });
    }
    if (e.seenAt) event(e, 'seen', e.seenAt);
    if (e.removedAt) event(e, 'removed', e.removedAt, { reason: e.removedReason });

    const token = newStatusToken();
    entryRows.push({
      id: e.id, clinic_id: clinicId, service_id: e.serviceId, patient_id: e.patientId, priority: e.priority,
      referred_at: e.referredAt, referring_provider: e.provider, status: e.status,
      booked_for: e.bookedFor ?? null, seen_at: e.seenAt ?? null, removed_at: e.removedAt ?? null, removed_reason: e.removedReason ?? null,
      status_token_hash: hashStatusToken(token), status_token_encrypted: encrypt(token), last_confirmed_at: lastConfirmed,
      created_at: e.createdAt, updated_at: e.removedAt ?? e.seenAt ?? e.bookedAt ?? lastConfirmed,
    });
    const by = pick(ctx.staff);
    ctx.audit.push({ occurred_at: e.createdAt, actor_type: 'user', actor_id: by.id, clinic_id: clinicId, action: 'create', resource: 'waitlist_entry',
      resource_id: e.id, new_value: { service_id: e.serviceId, priority: e.priority, referred_at: e.referredAt, contact_consent: 'confirmed_by_staff' },
      ip_address: ctx.ipOf[by.id] });
  }
  await insert('waitlist_entries', entryRows);

  // Today's positions and estimates, the same ones each patient sees on their page
  const serviceIds = [...new Set(entries.map((e) => e.serviceId))];
  for (const serviceId of serviceIds) await refreshService(db, clinicId, serviceId, now);

  // Recent news for some of those waiting: they moved up, and the top of each list was told they're nearly next
  const waiting: { id: string; estimate_low_weeks: number | null; estimate_high_weeks: number | null }[] = await db('waitlist_entries')
    .where({ clinic_id: clinicId, status: 'waiting' }).whereNotNull('estimate_high_weeks').select('id', 'estimate_low_weeks', 'estimate_high_weeks');
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const row of waiting) {
    const e = byId.get(row.id)!;
    const high = row.estimate_high_weeks!;
    const low = row.estimate_low_weeks!;
    if (high <= 1) {
      sent(e, 'nearly_next', clinicTime(addDays(ctx.today, -between(1, 4)), between(9, 17), between(0, 59)));
    } else if (random() < 0.25 && now.getTime() - e.createdAt.getTime() > 21 * DAY) {
      const at = clinicTime(addDays(ctx.today, -between(2, 18)), between(9, 17), between(0, 59)); // messages only go out 8 AM to 9 PM
      const data = { reason: 'moved_up', low, high, previousLow: low + 2, previousHigh: high + between(2, 4) };
      event(e, 'estimate_changed', at, data);
      sent(e, 'estimate_changed', at, { reason: 'moved_up', low, high });
    }
  }

  await insert('waitlist_events', events);
  await insert('waitlist_messages', messages);
  return { services: serviceIds.length, entries: entries.length, overTarget: entries.filter((e) => (e.status === 'waiting' || e.status === 'booked')
    && now.getTime() - e.referredAt.getTime() > TARGET_DAYS[e.priority] * DAY).length };
};
