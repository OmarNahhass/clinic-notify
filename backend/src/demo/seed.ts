import bcrypt from 'bcryptjs';
import { Knex } from 'knex';
import { db as rootDb } from '../services/database';
import { toPatientInsert } from '../models/Patient';
import { toTestOrderInsert } from '../models/TestOrder';
import { phoneHash } from '../services/smsOptOut';
import { generateApiKey } from '../middleware/auth';
import { seedDemoWaitlists } from './waitlist';

// ============================================
// DEMO CLINIC
// ============================================
// Builds one entirely FAKE medical centre with history, relative to today: staff, two weeks of lab orders added by
// hand, messages that were delivered, failed, opted out or cancelled, logged calls, three specialist waiting lists
// with six months of history (demo/waitlist.ts), and a matching audit trail.
// Used by `npm run demo` (scripts/demo.ts) and, in DEMO_MODE, by the public demo, which builds a fresh copy
// for each visitor. Names are invented, phone numbers are in the 555-01xx range reserved for fiction,
// and emails use example.com. The data is the same every time (seeded random), apart from the dates.

export interface DemoOptions {
  french?: boolean; // a Montreal clinic that works in French
  loginEmail: string; // the admin's login
  password: string;
  emailTag?: string; // keeps the other staff's emails unique when several copies exist, e.g. "+a1b2"
  clinicEmail?: string; // clinic emails are unique too
  createdAt?: Date; // when the clinic "signed up"; defaults to 220 days ago
}

export interface DemoClinic {
  clinicId: string;
  clinicName: string;
  adminId: string;
  adminName: string;
  apiKey: string;
}

export const seedDemoClinic = (options: DemoOptions): Promise<DemoClinic> =>
  rootDb.transaction((trx) => build(trx, options));

const build = async (db: Knex.Transaction, options: DemoOptions): Promise<DemoClinic> => {
  const french = options.french ?? false;
  const tag = options.emailTag ?? '';

  const TIMEZONE = 'America/Toronto'; // Toronto and Montreal share it

  // ---- Deterministic randomness: the demo looks the same every time ----
  let seed = 20261119;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));

  // ---- Clinic time: the instant a wall-clock time happens in the clinic's timezone ----
  // One formatter for the whole seed: making one is slow, and the waiting lists ask for thousands of clinic times
  const clinicClock = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const offsetAt = (instant: Date) => {
    const p = clinicClock.formatToParts(instant);
    const get = (type: string) => Number(p.find((x) => x.type === type)!.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(instant.getTime() / 1000) * 1000;
  };
  const clinicTime = (day: Date, hour: number, minute = 0) => {
    const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
    return new Date(wall - offsetAt(new Date(wall - offsetAt(new Date(wall)))));
  };
  // Calendar days (as UTC midnights) relative to today in the clinic
  const todayInClinic = () => {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  };
  const addDays = (day: Date, n: number) => new Date(day.getTime() + n * 86_400_000);
  const isWeekday = (day: Date) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6;
  // n business days before a day
  const businessDaysBefore = (day: Date, n: number) => {
    let d = day;
    while (n > 0) {
      d = addDays(d, -1);
      if (isWeekday(d)) n--;
    }
    return d;
  };

  // ---- The clinic, its people and its tests (staff see test names; patients never do) ----
  // [name, turnaround hours, weight]
  type TestDef = [string, number, number];
  const SETUP = french ? {
    clinicName: 'Centre médical du Plateau',
    clinicPhone: '+15145550100',
    replyTo: 'accueil@example.com',
    language: 'fr',
    province: 'QC',
    staff: ['Julie Tremblay', 'Marc Gagnon', 'Sophie Roy', 'Alex Côté'],
    first: ['Marie', 'Jean', 'Sophie', 'Louis', 'Nathalie', 'Karim', 'Émilie', 'François', 'Chloé', 'Samir', 'Isabelle', 'Olivier',
      'Camille', 'Gabriel', 'Léa', 'Mamadou', 'Julie', 'Antoine', 'Yasmine', 'Pierre', 'Ana', 'Thomas', 'Fatou', 'Benoît'],
    last: ['Tremblay', 'Gagnon', 'Roy', 'Côté', 'Bouchard', 'Gauthier', 'Morin', 'Lavoie', 'Fortin', 'Gagné', 'Ouellet', 'Pelletier',
      'Bélanger', 'Lévesque', 'Bergeron', 'Leblanc', 'Paquette', 'Girard', 'Simard', 'Boucher', 'Caron', 'Beaulieu', 'Cloutier', 'Dubé'],
    areaCodes: ['514', '438', '450'],
    tests: [
      ['FSC (formule sanguine complète)', 24, 6], ['Électrolytes et créatinine', 24, 5], ['Bilan lipidique', 48, 5], ['HbA1c', 48, 4],
      ['TSH', 48, 3], ["Analyse d'urine", 24, 3], ['Ferritine', 48, 2], ['Vitamine B12', 72, 2], ['Culture de gorge', 48, 1],
    ] as TestDef[],
  } : {
    clinicName: 'Riverside Medical Centre',
    clinicPhone: '+14165550100',
    replyTo: 'frontdesk@example.com',
    language: 'en',
    province: 'ON',
    staff: ['Dana Rivera', 'Sam Patel', 'Jordan Lee', 'Alex Kim'],
    first: ['Maria', 'James', 'Aisha', 'Robert', 'Linh', 'Carlos', 'Fatima', 'David', 'Grace', 'Omar', 'Priya', 'Michael',
      'Sofia', 'Daniel', 'Hannah', 'Kwame', 'Elena', 'Tom', 'Yuki', 'Rachel', 'Mathieu', 'Nadia', 'Peter', 'Amara'],
    last: ['Singh', 'MacDonald', 'Chen', 'Tremblay', 'Wong', 'Fischer', 'Garcia', 'Hassan', 'Ivanova', 'Campbell', 'Kowalski', 'Lopez',
      'Mensah', 'Nguyen', 'Okafor', 'Patel', 'Gagnon', 'Rossi', 'Brown', 'Tanaka', 'Usman', 'Martin', 'Walsh', 'Young'],
    areaCodes: ['416', '647', '437', '905'],
    tests: [
      ['CBC', 24, 6], ['Electrolytes and creatinine', 24, 5], ['Lipid profile', 48, 5], ['HbA1c', 48, 4],
      ['TSH', 48, 3], ['Urinalysis', 24, 3], ['Ferritin', 48, 2], ['Vitamin B12', 72, 2], ['Throat swab culture', 48, 1],
    ] as TestDef[],
  };
  const OTHER_LANGUAGE = french ? 'en' : 'fr';
  const TESTS = SETUP.tests;

  // Order numbers like the dashboard makes (M-4FXK8N), from the seeded random, so the demo is the same every run
  const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const usedCodes = new Set<string>();
  const orderCode = (): string => {
    const code = `M-${Array.from({ length: 6 }, () => CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)]).join('')}`;
    if (usedCodes.has(code)) return orderCode();
    usedCodes.add(code);
    return code;
  };

  const pickTest = () => {
    const total = TESTS.reduce((s, t) => s + t[2], 0);
    let r = random() * total;
    for (const t of TESTS) {
      r -= t[2];
      if (r < 0) return t;
    }
    return TESTS[0];
  };

  const SLOTS = [9, 11, 14]; // 2-hour callback windows: 9-11, 11-1, 2-4

    // ---- Clinic and staff ----
    const apiKey = generateApiKey();
    // No EHR connection: the front desk adds orders by hand, which is how most clinics would start
    const [clinic] = await db('clinics').insert({
      name: SETUP.clinicName, email: options.clinicEmail ?? SETUP.replyTo, timezone: TIMEZONE, ehr_system: 'none', language: SETUP.language, province: SETUP.province,
      phone: SETUP.clinicPhone, reply_to_email: SETUP.replyTo, // fictional 555-01xx number
      api_key_hash: apiKey.hash, api_key_prefix: apiKey.prefix, created_at: options.createdAt ?? addDays(new Date(), -220), // before the waiting lists' six months of history
    }).returning('*');

    const hash = (p: string) => bcrypt.hashSync(p, 10);
    const today = todayInClinic();
    const staffRows = [
      { name: SETUP.staff[0], email: options.loginEmail, role: 'admin', password_hash: hash(options.password), last_login_at: new Date() },
      { name: SETUP.staff[1], email: `staff1${tag}@example.com`, role: 'staff', password_hash: hash(`unused-${random()}`), last_login_at: clinicTime(today, 8, 52) },
      { name: SETUP.staff[2], email: `staff2${tag}@example.com`, role: 'staff', password_hash: hash(`unused-${random()}`), last_login_at: clinicTime(addDays(today, -1), 9, 4) },
      { name: SETUP.staff[3], email: `staff3${tag}@example.com`, role: 'staff', password_hash: null, last_login_at: null }, // invited, not joined yet
    ];
    const users = await db('users')
      .insert(staffRows.map((u) => ({ ...u, clinic_id: clinic.id, created_at: addDays(new Date(), -55) })))
      .returning(['id', 'name']);
    const [dana, sam, jordan] = users;
    const callers = [sam, sam, jordan, dana];
    // Each person works from their own desk
    const ipOf: Record<string, string> = { [dana.id]: '10.0.4.17', [sam.id]: '10.0.4.21', [jordan.id]: '10.0.4.33' };

    // ---- Callbacks: two weeks back to two business days ahead ----
    const audit: Record<string, unknown>[] = [];
    const now = new Date();
    let patientNo = 0;

    const days: Date[] = [];
    for (let d = -13; d <= 3; d++) if (isWeekday(addDays(today, d))) days.push(addDays(today, d));

    for (const day of days) {
      const isToday = day.getTime() === today.getTime();
      const count = isToday ? 7 : between(3, 5);

      for (let i = 0; i < count; i++) {
        patientNo++;
        const first = pick(SETUP.first);
        const last = pick(SETUP.last);
        // 555-0100 to 555-0199 is reserved for fiction
        const phone = `+1${SETUP.areaCodes[patientNo % SETUP.areaCodes.length]}55501${String(100 + (patientNo % 100)).slice(1)}`;
        // Most patients take the clinic's language; some have chosen the other one
        const language = random() < 0.15 ? OTHER_LANGUAGE : undefined;
        const orderNumber = orderCode();
        const enteredBy = pick(callers);
        const hasEmail = random() < 0.3;
        const emailOnly = hasEmail && random() < 0.25;

        const [testType, turnaround] = pickTest();
        const slot = SLOTS[i % SLOTS.length];
        const windowStart = clinicTime(day, slot);
        const windowEnd = clinicTime(day, slot + 2);
        // Ordered during office hours, roughly one turnaround before the result is ready at 8 AM on the callback day
        const readyAt = clinicTime(day, 8);
        const orderDay = businessDaysBefore(day, Math.ceil(turnaround / 24));
        const orderedAt = clinicTime(orderDay, between(9, 16), between(0, 59));
        const turnaroundHours = Math.max(1, Math.round((readyAt.getTime() - orderedAt.getTime()) / 3_600_000));
        const resulted = readyAt < now && random() < 0.95;

        // Pick this callback's story
        const story = random();
        const outcome =
          patientNo === 9 ? 'opted_out'
            : patientNo === 21 ? 'deleted'
              : patientNo === 14 || patientNo === 33 ? 'failed'
                : patientNo === 27 ? 'order_cancelled'
                  : 'normal';

        const [patient] = await db('patients').insert({
          ...toPatientInsert({
            clinicId: clinic.id,
            ehrPatientId: `C-${10_000 + patientNo}`, // the chart number
            name: `${first} ${last}`,
            phone: emailOnly ? undefined : phone,
            email: hasEmail ? `${first}.${last}${patientNo}@example.com`.toLowerCase() : undefined,
            preferredChannel: emailOnly ? 'email' : hasEmail ? 'both' : 'sms',
            language,
          }),
          created_at: orderedAt,
          updated_at: orderedAt,
        }).returning('id');

        const [test] = await db('tests_ordered').insert({
          ...toTestOrderInsert({ clinicId: clinic.id, patientId: patient.id, ehrOrderId: orderNumber, testType, orderedAt, turnaroundHours, source: 'manual' }),
          status: outcome === 'order_cancelled' ? 'cancelled' : resulted ? 'resulted' : 'ordered',
          resulted_at: resulted ? new Date(readyAt.getTime() - between(10, 90) * 60_000) : null,
          created_at: orderedAt,
          updated_at: orderedAt,
        }).returning('id');

        // Typed in by someone at the front desk
        audit.push({ occurred_at: orderedAt, actor_type: 'user', actor_id: enteredBy.id, clinic_id: clinic.id, action: 'create', resource: 'test_order',
          resource_id: test.id, new_value: { test_type: testType, expected_ready_at: readyAt }, ip_address: ipOf[enteredBy.id] });

        const channels = emailOnly ? ['email'] : hasEmail ? ['sms', 'email'] : ['sms'];
        const sentAt = new Date(orderedAt.getTime() + between(1, 4) * 60_000);
        const base = { clinic_id: clinic.id, test_id: test.id, callback_window_start: windowStart, callback_window_end: windowEnd, channels, created_at: orderedAt };

        // One order arrives "now" and is still waiting for the scheduler
        if (isToday && i === count - 1) {
          await db('notifications').insert({ ...base, status: 'pending', scheduled_for: new Date(now.getTime() + 2 * 60_000), callback_window_start: clinicTime(addDays(today, 2), 11), callback_window_end: clinicTime(addDays(today, 2), 13) });
          continue;
        }

        let notification: Record<string, unknown>;
        if (outcome === 'opted_out') {
          // Opt-outs are shared by every clinic (they're per phone number), so another demo copy may have added it already
          await db('sms_opt_outs').insert({ phone_hash: phoneHash(phone), source: 'reply', opted_out_at: addDays(orderedAt, -20) }).onConflict('phone_hash').ignore();
          notification = { status: 'cancelled', attempts: 1, last_error: 'sms: patient opted out of texts (replied STOP)' };
        } else if (outcome === 'failed') {
          notification = { status: 'failed', attempts: 1, sent_at: sentAt, last_error: 'sms: carrier reported undelivered (Twilio error 30003)', provider_message_id: `SMdemo${patientNo}` };
        } else if (outcome === 'order_cancelled') {
          notification = { status: 'cancelled', attempts: 0 };
        } else if (emailOnly) {
          notification = { status: 'sent', attempts: 1, sent_at: sentAt, provider_message_id: `demo-email-${patientNo}` };
        } else {
          notification = { status: 'delivered', attempts: 1, sent_at: sentAt, delivered_at: new Date(sentAt.getTime() + between(4, 40) * 1000), provider_message_id: `SMdemo${patientNo}` };
        }
        await db('notifications').insert({ ...base, scheduled_for: orderedAt, ...notification, updated_at: sentAt });

        // ---- Calls: past windows are mostly done; today's are done up to now ----
        if (outcome === 'order_cancelled' || windowStart > now) continue;
        const calls: [string, Date][] = [];
        const firstCall = new Date(windowStart.getTime() + between(5, 100) * 60_000);
        if (firstCall > now) continue;
        if (outcome === 'failed' || outcome === 'opted_out') calls.push(['reached', firstCall]);
        else if (story < 0.68) calls.push(['reached', firstCall]);
        else if (story < 0.84) {
          calls.push(['voicemail', firstCall]);
          const retry = clinicTime(businessDaysBefore(addDays(day, 2), 1), between(10, 15), between(0, 59));
          if (retry < now) calls.push(['reached', retry]);
        } else if (story < 0.92) calls.push(['no_answer', firstCall]);
        else if (story < 0.95) calls.push(['wrong_number', firstCall]);
        // else: nobody called yet (shows as overdue "Not called yet")

        for (const [callOutcome, callTime] of calls) {
          const [call] = await db('call_logs').insert({ clinic_id: clinic.id, test_id: test.id, call_time: callTime, outcome: callOutcome, created_at: callTime }).returning('id');
          const caller = pick(callers);
          audit.push({ occurred_at: callTime, actor_type: 'user', actor_id: caller.id, clinic_id: clinic.id, action: 'create', resource: 'call_log',
            resource_id: call.id, new_value: { test_id: test.id, outcome: callOutcome, call_time: callTime }, ip_address: ipOf[caller.id] });
        }

        if (outcome === 'deleted' && windowStart < addDays(now, -2)) {
          const deletedAt = new Date(windowEnd.getTime() + 26 * 3_600_000);
          await db('patients').where({ id: patient.id }).update({ name_encrypted: null, phone_encrypted: null, email_encrypted: null, ehr_patient_id_hash: `deleted:${patient.id}`, deleted_at: deletedAt });
          audit.push({ occurred_at: deletedAt, actor_type: 'user', actor_id: dana.id, clinic_id: clinic.id, action: 'delete', resource: 'patient', resource_id: patient.id,
            old_value: { name_encrypted: '[encrypted]', phone_encrypted: '[encrypted]', email_encrypted: null, ehr_patient_id_hash: '[encrypted]', deleted_at: null },
            new_value: { name_encrypted: null, phone_encrypted: null, email_encrypted: null, ehr_patient_id_hash: '[encrypted]', deleted_at: deletedAt, cancelledNotifications: 0 }, ip_address: '10.0.4.17' });
        }
      }
    }

    // Morning logins, so the audit log and Staff page look lived-in
    for (const day of days.filter((d) => d <= today)) {
      for (const [user, hour, ip] of [[sam, 8, '10.0.4.21'], [jordan, 9, '10.0.4.33'], [dana, 8, '10.0.4.17']] as const) {
        const at = clinicTime(day, hour, between(0, 25));
        if (at < now) audit.push({ occurred_at: at, actor_type: 'user', actor_id: user.id, clinic_id: clinic.id, action: 'login', resource: 'user', resource_id: user.id, ip_address: ip });
      }
    }
    await seedDemoWaitlists({
      db, clinicId: clinic.id, french, now, today, random, pick, between, clinicTime,
      firstNames: SETUP.first, lastNames: SETUP.last, areaCodes: SETUP.areaCodes, staff: callers, ipOf, audit,
    });

    audit.push({ occurred_at: addDays(now, -3), actor_type: 'user', actor_id: dana.id, clinic_id: clinic.id, action: 'create', resource: 'user',
      resource_id: users[3].id, new_value: { role: 'staff', invited: true }, ip_address: '10.0.4.17' });
    for (let i = 0; i < audit.length; i += 200) await db('audit_trail').insert(audit.slice(i, i + 200));

  return { clinicId: clinic.id, clinicName: SETUP.clinicName, adminId: dana.id, adminName: SETUP.staff[0], apiKey: apiKey.key };
};
