/* eslint-disable @typescript-eslint/no-var-requires */
// ============================================
// BENCHMARK: ORDER INTAKE AND MESSAGE SENDING
// ============================================
// Measures, on its own scratch database:
//   - how fast orders are taken in (each one a transaction: patient, order, message, audit records)
//   - how fast messages go out with 1 scheduler worker, and with several running at once
//   - that no message is ever sent twice when workers overlap (FOR UPDATE SKIP LOCKED)
//
//   npm run bench                         1,000 orders per run, 1 and 4 workers, 2 rounds
//   npm run bench -- --orders 500 --workers 8 --rounds 1
//
// Nothing is really sent: messages go to a counting console sender. The scratch database
// (clinic_notify_bench) is dropped and recreated on every run; the script refuses any other name.
// Rates depend on the machine and Postgres setup, so compare them with each other, not across machines.
export {}; // a module, so its names don't clash with other scripts'

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  if (!Number.isInteger(value) || value < 1) {
    console.error(`--${name} must be a whole number of at least 1`);
    process.exit(1);
  }
  return value;
};
const ORDERS = arg('orders', 1000);
const WORKERS = arg('workers', 4);
const ROUNDS = arg('rounds', 2);

const BENCH_DB = process.env.BENCH_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/clinic_notify_bench';
const dbName = new URL(BENCH_DB).pathname.slice(1);
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run the benchmark in production.');
  process.exit(1);
}
if (!dbName.includes('bench')) {
  console.error(`Refusing to use "${dbName}": the name must contain "bench", because this script drops it first.`);
  process.exit(1);
}

// Set before any app module loads (config/env.ts reads these once). Own keys, no providers: never sends anything.
Object.assign(process.env, {
  NODE_ENV: 'development', DATABASE_URL: BENCH_DB, LOG_LEVEL: 'error', QUIET_ENV_WARNING: '1',
  JWT_SECRET: 'bench-only-secret-that-is-at-least-32-characters-long', ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_PHONE_NUMBER: '', SENDGRID_API_KEY: '', SENDGRID_FROM_EMAIL: '',
});

const knex = require('knex');
const TZ = 'America/Toronto';
// 10 area codes x 100 fictional 555-01xx numbers = 1,000 different phones per run; more orders reuse them
const AREA_CODES = ['416', '647', '437', '905', '514', '438', '450', '613', '343', '289'];
const phoneFor = (i: number) => `+1${AREA_CODES[i % 10]}55501${String(Math.floor(i / 10) % 100).padStart(2, '0')}`;

(async () => {
  const admin = knex({ client: 'pg', connection: BENCH_DB.replace(`/${dbName}`, '/postgres') });
  try {
    await admin.raw('DROP DATABASE IF EXISTS ??', [dbName]);
    await admin.raw('CREATE DATABASE ??', [dbName]);
  } catch (err) {
    console.error(`Cannot reach Postgres. Is Docker running? (docker compose up -d postgres)\n${err}`);
    process.exit(1);
  } finally {
    await admin.destroy();
  }

  const { db } = require('../src/services/database');
  const { ingestEvents } = require('../src/services/ehr/ingest');
  const { processDueNotifications } = require('../src/services/notification/scheduler');
  const { consoleSmsSender } = require('../src/services/notification/senders');
  await db.migrate.latest();

  // Count every send per order: a duplicate would show up as an order sent twice
  const sends = new Map<string, number>();
  const original = consoleSmsSender.sendSms.bind(consoleSmsSender);
  consoleSmsSender.sendSms = async (to: string, body: string) => {
    sends.set(body + to, (sends.get(body + to) ?? 0) + 1);
    return original(to, body);
  };

  // A send time inside quiet-hours-free daytime in Toronto, after the orders and before their callback windows
  const noonToronto = (daysAhead: number) => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + daysAhead * 86_400_000));
    return new Date(`${day}T17:00:00Z`);
  };

  const run = async (label: string, workers: number) => {
    const [clinic] = await db('clinics').insert({ name: `Bench ${label}`, email: `${label}@example.com`, timezone: TZ }).returning('*');
    sends.clear();

    const t0 = process.hrtime.bigint();
    for (let i = 0; i < ORDERS; i++) {
      await ingestEvents(clinic.id, [{
        type: 'order_placed', ehrOrderId: `B-${label}-${i}`, testType: 'CBC', orderedAt: new Date(), expectedTurnaroundHours: 48,
        patient: { ehrPatientId: `P-${label}-${i}`, phone: phoneFor(i) },
      }], { actorType: 'system', actorId: 'bench' });
    }
    const ingestSeconds = Number(process.hrtime.bigint() - t0) / 1e9;

    const now = noonToronto(0) > new Date() ? noonToronto(0) : noonToronto(1);
    const t1 = process.hrtime.bigint();
    await Promise.all(Array.from({ length: workers }, async () => {
      for (;;) {
        const s = await processDueNotifications(now);
        if (s.sent + s.deferred + s.retrying + s.failed + s.cancelled === 0) break;
      }
    }));
    const sendSeconds = Number(process.hrtime.bigint() - t1) / 1e9;

    const [{ sent }] = await db('notifications').where({ clinic_id: clinic.id, status: 'sent' }).count('* as sent');
    return {
      workers,
      ordersPerSecond: Math.round(ORDERS / ingestSeconds),
      messagesPerSecond: Math.round(ORDERS / sendSeconds),
      sendCalls: [...sends.values()].reduce((a, b) => a + b, 0),
      sentTwice: [...sends.values()].filter((n) => n > 1).length,
      markedSent: Number(sent),
    };
  };

  const results: Awaited<ReturnType<typeof run>>[] = [];
  for (let round = 1; round <= ROUNDS; round++) {
    for (const workers of [1, WORKERS]) results.push(await run(`r${round}w${workers}`, workers));
  }
  await db.destroy();

  console.table(results);
  const avg = (w: number) => {
    const rows = results.filter((r) => r.workers === w);
    return rows.reduce((a, r) => a + r.messagesPerSecond, 0) / rows.length;
  };
  const total = results.reduce((a, r) => a + r.sendCalls, 0);
  const dupes = results.reduce((a, r) => a + r.sentTwice, 0);
  const allSent = results.every((r) => r.markedSent === ORDERS && r.sendCalls === ORDERS);
  console.log(`\n${total} messages, ${dupes} sent twice, every order sent exactly once: ${allSent ? 'yes' : 'NO'}`);
  if (WORKERS > 1) console.log(`${WORKERS} workers sent ${(avg(WORKERS) / avg(1)).toFixed(1)}x as fast as 1 (averaged over ${ROUNDS} round(s))`);
  process.exit(allSent && dupes === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
