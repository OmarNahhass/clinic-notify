import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import orderRoutes from '../src/routes/orders';
import { buildEmail, buildSmsText, MessageInput } from '../src/services/notification/messages';
import { formatCallbackWindow } from '../src/services/notification/callbackWindow';
import { processDueNotifications } from '../src/services/notification/scheduler';
import { consoleEmailSender, consoleSmsSender } from '../src/services/notification/senders';
import { ingestEvents } from '../src/services/ehr/ingest';
import { mockAdapter } from '../src/services/ehr/mock';
import { keywordOf } from '../src/services/smsOptOut';
import { encryptOptional } from '../src/services/crypto';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

// Patient messages in English or French

const TORONTO = 'America/Toronto';
const input = (overrides: Partial<MessageInput> = {}): MessageInput => ({
  clinicName: 'Clinique Érable',
  timeZone: TORONTO,
  resultsReadyAt: new Date('2026-09-30T12:00:00Z'), // mer. 30 sept.
  callbackWindow: { start: new Date('2026-09-30T14:00:00Z'), end: new Date('2026-09-30T16:00:00Z') }, // 10 h à 12 h
  language: 'fr',
  ...overrides,
});
// GSM-7, the character set that keeps a text at 160 characters per segment
const GSM7 = /^[A-Za-z0-9 @£$¥èéùìòÇØøÅå_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà\n\r]*$/;

describe('French messages', () => {
  it('SMS: when results are expected, when we call, from which number, and ARRET to opt out', () => {
    expect(buildSmsText(input({ clinicPhone: '+14165550123' }))).toBe(
      "Clinique Érable : résultats attendus d'ici le mer. 30 sept. " +
      'Appel prévu le mer. 30 sept., de 10 h à 12 h, du (416) 555-0123. ARRET pour vous désabonner'
    );
  });

  it('SMS stays in GSM-7: ê, ç, î and French quotes become plain letters; é, è, à stay', () => {
    const sms = buildSmsText(input({ clinicName: 'Clinique Saint-Benoît «Forêt» & Façade' }));
    expect(sms).toContain('Clinique Saint-Benoit "Foret" & Facade');
    expect(sms).toContain('résultats');
    expect(sms).toMatch(GSM7);
  });

  it('SMS stays in one 160-character segment: 24-character names with a phone, 43 without', () => {
    expect(buildSmsText(input({ clinicName: 'x'.repeat(24), clinicPhone: '+14165550123' })).length).toBeLessThanOrEqual(160);
    expect(buildSmsText(input({ clinicName: 'x'.repeat(43) })).length).toBeLessThanOrEqual(160);
  });

  it('email: French wording, a tap-to-call link, and lang="fr" for screen readers', () => {
    const email = buildEmail(input({ clinicPhone: '+14165550123', replyToEmail: 'accueil@example.com' }));
    expect(email.subject).toBe('Des nouvelles de Clinique Érable au sujet de votre examen');
    expect(email.text).toBe([
      'Bonjour,',
      '',
      "Les résultats de votre examen devraient être prêts d'ici le mer. 30 sept.",
      'Un membre de notre équipe vous appellera le mer. 30 sept., de 10 h à 12 h, du (416) 555-0123, pour en discuter.',
      '',
      "Inutile de nous appeler d'ici là. Si ce moment ne vous convient pas, appelez-nous au (416) 555-0123.",
      '',
      '- Clinique Érable',
    ].join('\n'));
    expect(email.html).toContain('<html lang="fr">');
    expect(email.html).toContain('appelez-nous au <a href="tel:+14165550123">(416) 555-0123</a>');
    expect(email).toMatchObject({ fromName: 'Clinique Érable', replyTo: 'accueil@example.com' });
  });

  it('email without a phone asks the patient to contact the clinic', () => {
    expect(buildEmail(input()).text).toContain('veuillez communiquer avec la clinique.');
  });

  it('never names the test or the patient (there is no input for either)', () => {
    const all = `${buildSmsText(input())} ${buildEmail(input()).text}`;
    expect(all).not.toMatch(/CBC|Lipid|Jane/);
  });

  it('callback windows read naturally in both languages', () => {
    const window = input().callbackWindow;
    expect(formatCallbackWindow(window, TORONTO, 'fr')).toBe('mer. 30 sept., de 10 h à 12 h');
    expect(formatCallbackWindow(window, TORONTO)).toBe('Wed, Sep 30, 10 AM – 12 PM');
  });

  it('English is the default, and unchanged', () => {
    expect(buildSmsText(input({ clinicName: 'Maple Clinic', language: undefined }))).toBe(
      "Maple Clinic: Your test results are expected by Wed, Sep 30. We'll call you Wed, Sep 30, 10 AM - 12 PM. Reply STOP to opt out"
    );
  });
});

describe('ARRET opts out like STOP', () => {
  it.each(['ARRET', 'arrêt', ' Arrêt. ', 'Arret!'])('"%s" is a stop keyword', (body) => expect(keywordOf(body)).toBe('stop'));
  it('a sentence containing it is not', () => expect(keywordOf("n'arrêtez pas")).toBeNull());
});

describe('choosing the language', () => {
  let admin: ReturnType<typeof serve>;
  let orders: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    admin = serve('/api/v1/admin', adminRoutes);
    orders = serve('/api/v1/orders', orderRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: TORONTO })).id;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await admin.close();
    await orders.close();
    await db.destroy();
  });

  const request = async (method: string, url: string, body: unknown) => {
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json', ...authHeader(clinicId) }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('clinics start in English; admins switch to French, and the change is audited', async () => {
    expect((await db('clinics').where({ id: clinicId }).first()).language).toBe('en');
    const res = await request('PATCH', `${admin.base}/clinic`, { language: 'fr' });
    expect(res.status).toBe(200);
    expect(res.body.clinic.language).toBe('fr');
    const audit = await db('audit_trail').where({ clinic_id: clinicId, resource: 'clinic', action: 'update' }).orderBy('id', 'desc').first();
    expect(audit.old_value.language).toBe('en');
    expect(audit.new_value.language).toBe('fr');
    expect((await request('PATCH', `${admin.base}/clinic`, { language: 'de' })).status).toBe(422);
  });

  it('a hand-added order can set the patient\'s language; empty means the clinic\'s', async () => {
    const base = { testType: 'CBC', turnaroundDays: 2, phone: '4165550142', patientConsented: true };
    const french = await request('POST', orders.base, { ...base, language: 'fr' });
    const clinicDefault = await request('POST', orders.base, { ...base, language: '' });
    const patientOf = async (orderId: string) => {
      const order = await db('tests_ordered').where({ id: orderId }).first();
      return db('patients').where({ id: order.patient_id }).first();
    };
    expect((await patientOf(french.body.order.id)).language).toBe('fr');
    expect((await patientOf(clinicDefault.body.order.id)).language).toBeNull();
    expect((await request('POST', orders.base, { ...base, language: 'es' })).status).toBe(422);
  });

  it('an EHR can send the patient\'s language', async () => {
    const events = mockAdapter.parseMessage({ type: 'order_placed', orderId: 'ORD-FR', testType: 'CBC', orderedAt: new Date().toISOString(),
      patient: { id: 'E1', phone: '+14165550142', language: 'fr' } });
    const [result] = await ingestEvents(clinicId, events, { actorType: 'api_key', actorId: clinicId });
    const order = await db('tests_ordered').where({ id: result.testOrderId }).first();
    expect((await db('patients').where({ id: order.patient_id }).first()).language).toBe('fr');
  });

  it('the scheduler sends in the patient\'s language, or else the clinic\'s', async () => {
    const sms = jest.spyOn(consoleSmsSender, 'sendSms');
    const email = jest.spyOn(consoleEmailSender, 'sendEmail');
    const noon = new Date('2026-10-20T16:00:00Z');
    const later = new Date('2026-10-20T22:00:00Z');
    const due = { status: 'pending', scheduled_for: noon, callback_window_start: later, callback_window_end: later };

    // English clinic: a French patient gets French, a patient with no preference gets English
    await createPatientWithNotification(clinicId, { patient: { language: 'fr' }, notification: due });
    await createPatientWithNotification(clinicId, { notification: due });
    await processDueNotifications(noon);
    const texts = sms.mock.calls.map((call) => call[1]);
    expect(texts.filter((t) => t.includes('ARRET pour vous désabonner'))).toHaveLength(1);
    expect(texts.filter((t) => t.includes('Reply STOP to opt out'))).toHaveLength(1);

    // French clinic: no preference means French; an English patient still gets English
    sms.mockClear();
    await db('clinics').where({ id: clinicId }).update({ language: 'fr' });
    await createPatientWithNotification(clinicId, {
      patient: { email_encrypted: encryptOptional('jean@example.com') },
      notification: { ...due, channels: '{sms,email}' },
    });
    await createPatientWithNotification(clinicId, { patient: { language: 'en' }, notification: due });
    await processDueNotifications(noon);
    const frenchClinicTexts = sms.mock.calls.map((call) => call[1]);
    expect(frenchClinicTexts.filter((t) => t.includes('ARRET'))).toHaveLength(1);
    expect(frenchClinicTexts.filter((t) => t.includes('Reply STOP'))).toHaveLength(1);
    expect(email.mock.calls[0][1].subject).toMatch(/^Des nouvelles de/);
  });
});
