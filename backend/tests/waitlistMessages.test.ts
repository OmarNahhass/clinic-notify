import { db } from '../src/services/database';
import waitlistRoutes from '../src/routes/waitlist';
import statusRoutes from '../src/routes/patientStatus';
import { consoleEmailSender, consoleSmsSender, SendError } from '../src/services/notification/senders';
import { processDueWaitlistMessages, queueStillNeededChecks } from '../src/services/waitlist/messages';
import { buildWaitlistEmail, buildWaitlistSms } from '../src/services/waitlist/messageText';
import { refreshService } from '../src/services/waitlist/queue';
import { recordOptOut } from '../src/services/smsOptOut';
import { authHeader, createClinic, resetDb, serve } from './helpers';

// Texts and emails to patients on a waiting list (docs/WAITLIST.md, phase 4). Without provider credentials the
// console senders are used; spying on them shows what would have been sent. Nothing real is ever sent.

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000);
const TODAY = day(40); // Feb 10, 2026
const NOON = new Date(TODAY.getTime() + 17 * 3_600_000); // 12:00 in Montreal (EST)
const at = (days: number) => new Date(NOON.getTime() + days * 86_400_000);

describe('message text', () => {
  const base = { clinicName: 'Clinique Plateau', clinicPhone: '+15145550100', timeZone: 'America/Toronto', link: 'https://app.test/status/abc', data: null };

  it('says only the clinic, the news and the link: never the service, priority or patient', () => {
    const sms = buildWaitlistSms({ ...base, kind: 'joined', language: 'en' });
    expect(sms).toBe("Clinique Plateau: You're on our waiting list. See your place and estimated wait anytime: https://app.test/status/abc Reply STOP to opt out");
    expect(sms.length).toBeLessThanOrEqual(160);
  });

  it('keeps French texts to plain characters and French emails to proper accents', () => {
    const input = { ...base, kind: 'nearly_next' as const, language: 'fr' as const };
    expect(buildWaitlistSms(input)).toContain('Vous etes presque en tete');
    const email = buildWaitlistEmail(input);
    expect(email.text).toContain('Vous êtes presque en tête de notre liste d\'attente');
    expect(email.subject).toBe('Vous êtes presque en tête de liste · Clinique Plateau');
  });

  it('describes estimate changes as a range of weeks, and appointments in the clinic\'s time', () => {
    expect(buildWaitlistSms({ ...base, kind: 'estimate_changed', language: 'en', data: { low: 3, high: 5 } }))
      .toContain('Your estimated wait is now 3 to 5 weeks. Why it changed: https://');
    expect(buildWaitlistEmail({ ...base, kind: 'estimate_changed', language: 'fr', data: { low: 0, high: 2 } }).text)
      .toContain('Votre attente estimée est maintenant jusqu\'à 2 semaines');
    expect(buildWaitlistSms({ ...base, kind: 'booked', language: 'en', data: { bookedFor: '2026-03-03T19:30:00Z' } }))
      .toContain('Your appointment is Tuesday, March 3 at 2:30 p.m. To change it, call (514) 555-0100.');
  });
});

describe('waiting list messages', () => {
  let api: ReturnType<typeof serve>;
  let status: ReturnType<typeof serve>;
  let clinicId: string;
  let serviceId: string;
  let sms: jest.SpyInstance;
  let email: jest.SpyInstance;

  beforeAll(() => {
    api = serve('/api/v1/waitlist', waitlistRoutes);
    status = serve('/api/v1/status', statusRoutes);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'], now: TODAY });
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: 'America/Toronto', name: 'Clinique Plateau' })).id;
    serviceId = (await call('POST', '/services', { name: 'Rheumatology: new consultation', weeklyCapacity: 5 })).body.service.id;
    sms = jest.spyOn(consoleSmsSender, 'sendSms');
    email = jest.spyOn(consoleEmailSender, 'sendEmail');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    jest.useRealTimers();
    await api.close();
    await status.close();
    await db.destroy();
  });

  async function call(method: string, path: string, body?: unknown, base = api.base, headers: Record<string, string> = authHeader(clinicId)) {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  const refer = (over: Record<string, unknown> = {}) => call('POST', '/', {
    serviceId, priority: 'D', referredAt: day(30).toISOString(), phone: '(514) 555-0142', patientConsented: true, ...over,
  });
  const messagesOf = (entryId: string) => db('waitlist_messages').where({ entry_id: entryId }).orderBy('created_at');

  it('texts a new patient their private link, which opens their status page', async () => {
    const res = await refer({ patientName: 'Jeanne Roy' });
    expect(await processDueWaitlistMessages(NOON)).toMatchObject({ sent: 1 });
    const text: string = sms.mock.calls[0][1];
    expect(sms.mock.calls[0][0]).toBe('+15145550142');
    expect(text).toContain(res.body.statusUrl);
    expect(text).not.toMatch(/Rheumatology|consultation|Jeanne|Roy|priority/i);
    expect((await call('GET', `/${res.body.statusUrl.split('/status/')[1]}`, undefined, status.base, {})).status).toBe(200);
    // The token is stored encrypted for messages; never in plain text
    const stored = await db('waitlist_entries').where({ id: res.body.entry.id }).first();
    expect(stored.status_token_encrypted).not.toContain(res.body.statusUrl.split('/status/')[1]);
  });

  it('follows the patient\'s channels and language, and audits reading their contact details', async () => {
    const res = await refer({ email: 'jeanne@example.com', language: 'fr' });
    await processDueWaitlistMessages(NOON);
    expect(sms.mock.calls[0][1]).toContain('Vous etes sur notre liste d\'attente');
    expect(email).toHaveBeenCalledWith('jeanne@example.com', expect.objectContaining({ subject: 'Vous êtes sur notre liste d\'attente · Clinique Plateau' }));
    const audit = await db('audit_trail').where({ resource: 'patient', action: 'read', actor_id: 'waitlist-messages' }).first();
    expect(audit.new_value).toMatchObject({ purpose: 'send_waitlist_message' });
    const [message] = await messagesOf(res.body.entry.id);
    expect(message).toMatchObject({ kind: 'joined', status: 'sent', channels: ['sms', 'email'], attempts: 1 });
  });

  it('waits for quiet hours to end, and respects STOP', async () => {
    const res = await refer();
    const tenPm = new Date(TODAY.getTime() + 27 * 3_600_000); // 22:00 in Montreal
    expect(await processDueWaitlistMessages(tenPm)).toMatchObject({ deferred: 1 });
    const [held] = await messagesOf(res.body.entry.id);
    expect(held.scheduled_for).toEqual(new Date(TODAY.getTime() + 37 * 3_600_000)); // 8 AM next day

    await recordOptOut('+15145550142', 'reply');
    expect(await processDueWaitlistMessages(at(1))).toMatchObject({ cancelled: 1 });
    expect(sms).not.toHaveBeenCalled();
  });

  it('retries a send that failed for a passing reason', async () => {
    const res = await refer();
    sms.mockRejectedValue(new SendError('Carrier unavailable', true));
    expect(await processDueWaitlistMessages(NOON)).toMatchObject({ retrying: 1 });
    const [message] = await messagesOf(res.body.entry.id);
    expect(message).toMatchObject({ status: 'pending', attempts: 1, last_error: 'sms: Carrier unavailable' });
  });

  it('sends the appointment time, and only the newest one if it moves before the message goes out', async () => {
    const { body } = await refer();
    await processDueWaitlistMessages(NOON); // "joined"
    await call('POST', `/${body.entry.id}/book`, { bookedFor: '2026-03-03T19:30:00Z' });
    await call('POST', `/${body.entry.id}/book`, { bookedFor: '2026-03-05T14:00:00Z' });
    expect(await processDueWaitlistMessages(NOON)).toMatchObject({ sent: 1, cancelled: 0 });
    expect(sms.mock.calls[1][1]).toContain('Your appointment moved to Thursday, March 5 at 9:00 a.m.');
    const kinds = (await messagesOf(body.entry.id)).map((m) => `${m.kind}:${m.status}`);
    expect(kinds).toEqual(['joined:sent', 'booked:cancelled', 'rebooked:sent']);
  });

  it('cancels messages that no longer apply when their time comes', async () => {
    const { body } = await refer();
    await call('POST', `/${body.entry.id}/seen`);
    expect(await processDueWaitlistMessages(NOON)).toMatchObject({ sent: 0, cancelled: 1 });
    const [message] = await messagesOf(body.entry.id);
    expect(message).toMatchObject({ status: 'cancelled', last_error: 'No longer applies (patient is seen)' });
  });

  it('a new link is sent right away, and older unsent links are dropped', async () => {
    const { body } = await refer();
    const link = await call('POST', `/${body.entry.id}/link`);
    await processDueWaitlistMessages(NOON);
    expect(sms).toHaveBeenCalledTimes(1);
    expect(sms.mock.calls[0][1]).toContain(`Here is your new link to follow your place on our waiting list: ${link.body.statusUrl}`);
  });

  it('tells patients when a more urgent referral moves their estimate, at most once a week', async () => {
    const entries = [];
    for (let i = 0; i < 20; i++) entries.push((await refer({ referredAt: day(10 + i).toISOString(), chartNumber: `C-${i}` })).body.entry);
    const last = entries[19];
    await processDueWaitlistMessages(NOON); // the "joined" messages
    sms.mockClear();

    // A few urgent referrals go ahead (one alone moves the range too little to bother the patient)
    for (let i = 1; i <= 3; i++) await refer({ priority: 'A', chartNumber: `urgent-${i}` });
    const [change] = (await messagesOf(last.id)).filter((m) => m.kind === 'estimate_changed');
    expect(change.data).toMatchObject({ reason: 'more_urgent_patients' });
    await processDueWaitlistMessages(NOON);
    expect(sms.mock.calls.some(([, text]) => text.includes('Your estimated wait is now'))).toBe(true);

    // Another change two days later waits until a week after the last message
    await db('waitlist_entries').where({ id: last.id }).update({ estimate_low_weeks: 1, estimate_high_weeks: 1 });
    await db.transaction((trx) => refreshService(trx, clinicId, serviceId, at(2)));
    const next = (await messagesOf(last.id)).filter((m) => m.kind === 'estimate_changed' && m.status === 'pending');
    expect(next).toHaveLength(1);
    expect(next[0].scheduled_for).toEqual(at(7));
  });

  it('tells a patient once when they are nearly at the top', async () => {
    const { body } = await refer();
    await processDueWaitlistMessages(NOON);
    // Their stored estimate was further out; now they're up this week
    await db('waitlist_entries').where({ id: body.entry.id }).update({ estimate_low_weeks: 4, estimate_high_weeks: 5 });
    await db.transaction((trx) => refreshService(trx, clinicId, serviceId, NOON));
    await db('waitlist_entries').where({ id: body.entry.id }).update({ estimate_low_weeks: 4, estimate_high_weeks: 5 });
    await db.transaction((trx) => refreshService(trx, clinicId, serviceId, NOON));
    const kinds = (await messagesOf(body.entry.id)).map((m) => m.kind);
    expect(kinds.filter((k) => k === 'nearly_next')).toHaveLength(1);
    expect(kinds).toContain('estimate_changed'); // the second move is an ordinary change
  });

  it('asks patients not heard from in 8 weeks if they still need it, once, unless they confirm', async () => {
    const quiet = (await refer({ chartNumber: 'quiet' })).body.entry;
    const confirmed = await refer({ chartNumber: 'confirmed' });
    await db('waitlist_entries').update({ last_confirmed_at: day(-30) });

    expect(await queueStillNeededChecks(NOON)).toBe(2);
    expect(await queueStillNeededChecks(NOON)).toBe(0); // not asked twice
    await call('POST', `/${confirmed.body.statusUrl.split('/status/')[1]}/confirm`, undefined, status.base, {});
    await processDueWaitlistMessages(NOON);

    const ask = (await messagesOf(quiet.id)).find((m) => m.kind === 'still_needed');
    expect(ask.status).toBe('sent');
    const other = (await messagesOf(confirmed.body.entry.id)).find((m) => m.kind === 'still_needed');
    expect(other).toMatchObject({ status: 'cancelled', last_error: 'Patient already confirmed' });
  });

  it('shows staff what was sent and when, but never the text or link', async () => {
    const { body } = await refer();
    await processDueWaitlistMessages(NOON);
    const res = await call('GET', `/${body.entry.id}`);
    expect(res.body.messages).toEqual([expect.objectContaining({ kind: 'joined', status: 'sent', channels: ['sms'], sentAt: NOON.toISOString() })]);
    expect(JSON.stringify(res.body.messages)).not.toContain('/status/');
  });
});
