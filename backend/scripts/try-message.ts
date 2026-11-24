/* eslint-disable @typescript-eslint/no-var-requires */
// ============================================
// TRY A REAL MESSAGE
// ============================================
// Sends one fake lab order to YOUR email (and/or phone) through the real pipeline, as a patient would get it:
//   npm run try:message -- --email you@example.com
//   npm run try:message -- --phone +15551234567          (needs Twilio settings in .env)
//   add --french for the French version of the message
// It uses the settings in backend/.env and the development database, in a "Try-it Clinic" of its own.
export {}; // a module, so its names don't clash with globals like `crypto`
// The order is fake; the only real data is the address you give it.

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const email = option('email');
const phone = option('phone');
const french = args.includes('--french');

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run in production.');
  process.exit(1);
}
if (!email && !phone) {
  console.error('Tell it where to send: npm run try:message -- --email you@example.com   (or --phone +15551234567)');
  process.exit(1);
}

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { env } = require('../src/config/env');
const { db } = require('../src/services/database');
const { ingestEvents } = require('../src/services/ehr/ingest');
const { minutesUntilSendAllowed, processDueNotifications } = require('../src/services/notification/scheduler');

// Messages go out 8 AM to 9 PM clinic time. If it's night here, use a timezone where it's daytime,
// so you don't have to wait until morning.
const pickTimezone = () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const candidates = [own, 'America/Los_Angeles', 'Pacific/Honolulu', 'Asia/Tokyo', 'Australia/Sydney', 'Asia/Kolkata', 'Europe/London'];
  return candidates.find((tz) => minutesUntilSendAllowed(new Date(), tz) === 0) ?? own;
};

(async () => {
  const smsReady = !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_PHONE_NUMBER);
  const emailReady = !!(env.SENDGRID_API_KEY && env.SENDGRID_FROM_EMAIL);
  if (email && !emailReady) {
    console.error('SendGrid isn\'t set up in backend/.env yet: fill in SENDGRID_API_KEY and SENDGRID_FROM_EMAIL, then run this again.');
    process.exit(1);
  }
  if (phone && !smsReady) {
    console.error('Twilio isn\'t set up in backend/.env yet: fill in TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER.');
    process.exit(1);
  }

  try {
    await db.migrate.latest();
  } catch (err) {
    console.error(`Cannot reach the database. Is Docker running? (docker compose up -d postgres)\n${err}`);
    process.exit(1);
  }

  // ---- A clinic of its own, with a login so you can see the result in the dashboard ----
  const timezone = pickTimezone();
  const password = `try-${crypto.randomBytes(6).toString('hex')}`;
  let clinic = await db('clinics').where({ email: 'try-it-clinic@example.com' }).first();
  if (!clinic) {
    [clinic] = await db('clinics').insert({ name: 'Try-it Clinic', email: 'try-it-clinic@example.com', timezone }).returning('*');
  }
  // A fictional number (555-01xx is reserved for fiction), so the message shows where the clinic's number goes
  await db('clinics').where({ id: clinic.id }).update({ timezone, phone: clinic.phone ?? '+14165550100' });
  const login = await db('users').where({ email: 'try-it@example.com' }).first();
  if (login) await db('users').where({ id: login.id }).update({ password_hash: bcrypt.hashSync(password, 10), deactivated_at: null });
  else await db('users').insert({ clinic_id: clinic.id, email: 'try-it@example.com', name: 'Try-it Admin', role: 'admin', password_hash: bcrypt.hashSync(password, 10) });

  // ---- The order, exactly as an EHR would send it ----
  const orderId = `TRY-${Date.now()}`;
  const [result] = await ingestEvents(clinic.id, [{
    type: 'order_placed',
    ehrOrderId: orderId,
    testType: 'Lipid Panel', // staff see this; the patient's message never names the test
    orderedAt: new Date(),
    expectedTurnaroundHours: 24,
    patient: { ehrPatientId: `TRY-PATIENT-${Date.now()}`, name: 'Test Patient', email, phone, language: french ? 'fr' : 'en' },
  }], { actorType: 'system', actorId: 'try-message' });
  if (!result.notificationId) {
    console.error(`The order was saved but no message was scheduled (${result.outcome}).`);
    process.exit(1);
  }

  // ---- What the scheduler does every minute, right now ----
  console.log(`Sending via ${[email && 'SendGrid', phone && 'Twilio'].filter(Boolean).join(' and ')} (clinic time: ${timezone})...`);
  await processDueNotifications(new Date());
  const n = await db('notifications').where({ id: result.notificationId }).first();

  if (n.status === 'sent' || n.status === 'delivered') {
    console.log(`\nSent! Order ${orderId}.`);
    const subject = french ? 'Des nouvelles de Try-it Clinic au sujet de votre examen' : 'An update from Try-it Clinic about your test';
    if (email) console.log(`  Check ${email}, including the spam folder. The subject is "${subject}".`);
    if (phone) console.log(`  Check your phone (${phone}). Trial texts start with "Sent from your Twilio trial account".`);
    if (n.last_error) console.log(`  Note: ${n.last_error}`);
  } else if (n.status === 'pending' && n.attempts === 0) {
    console.log(`\nIt's quiet hours in ${timezone}, so the message waits until 8 AM there. Try again in the daytime.`);
  } else {
    console.log(`\nNot sent (${n.status}): ${n.last_error}`);
    if (/SendGrid error \(HTTP 401\)/.test(n.last_error ?? '')) console.log('  -> The SENDGRID_API_KEY is wrong. Create a new key and paste it again.');
    if (/SendGrid error \(HTTP 403\)/.test(n.last_error ?? '')) {
      console.log('  -> SendGrid refused: either SENDGRID_FROM_EMAIL isn\'t a verified sender (Settings -> Sender Authentication),');
      console.log('     or the key lacks "Mail Send" permission.');
    }
    if (/Twilio error 21608/.test(n.last_error ?? '')) console.log('  -> Trial accounts can only text numbers you verified in the Twilio console.');
  }

  console.log(`
See it in the dashboard (cd frontend && npm run dev, then http://localhost:3000):
  email:    try-it@example.com
  password: ${password}   (new each run)`);
  await db.destroy();
})().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
