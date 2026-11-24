import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { expect, type Page } from '@playwright/test';
import { API, E2E } from './env';

// ============================================
// E2E HELPERS
// ============================================
// Accounts are created straight in the database: fast, and it keeps the sign-up rate limit (5 per hour)
// for the one test that goes through the sign-up form.

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRequire = createRequire(path.resolve(here, '../../../backend/package.json'));
const knex = backendRequire('knex');
const bcrypt = backendRequire('bcryptjs');
const twilio = backendRequire('twilio');

export const db = knex({ client: 'pg', connection: E2E.databaseUrl, pool: { min: 0, max: 2 } });

export const PASSWORD = 'e2e-password-123456';
const unique = () => `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

// A timezone where it's currently daytime, so quiet hours (9 PM to 8 AM) never hold a message mid-test
export const daytimeZone = () => {
  const zones = ['America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'Asia/Kolkata', 'America/Sao_Paulo'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 17) ?? 'America/New_York';
};

export interface Account {
  clinicId: string;
  clinicName: string;
  timezone: string;
  apiKey: string;
  admin: { id: string; email: string; name: string };
}

export const seedClinic = async (opts: { name?: string; adminName?: string; timezone?: string } = {}): Promise<Account> => {
  const n = unique();
  const apiKey = `cn_live_${crypto.randomBytes(32).toString('base64url')}`;
  const timezone = opts.timezone ?? daytimeZone();
  const clinicName = opts.name ?? 'Maple Family Clinic';
  const [clinic] = await db('clinics')
    .insert({ name: clinicName, email: `clinic-${n}@example.com`, api_key_hash: sha256(apiKey), api_key_prefix: apiKey.slice(0, 12), timezone })
    .returning('id');
  const admin = await seedUser(clinic.id, { name: opts.adminName ?? 'Dana Admin', role: 'admin' });
  return { clinicId: clinic.id, clinicName, timezone, apiKey, admin };
};

export const seedUser = async (clinicId: string, opts: { name?: string; role?: 'admin' | 'staff' } = {}) => {
  const email = `user-${unique()}@example.com`;
  const name = opts.name ?? 'Sam Nurse';
  const [user] = await db('users')
    .insert({ clinic_id: clinicId, email, name, role: opts.role ?? 'staff', password_hash: bcrypt.hashSync(PASSWORD, 4) })
    .returning('id');
  return { id: user.id as string, email, name };
};

export const login = async (page: Page, email: string, password = PASSWORD) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Callbacks' })).toBeVisible();
};

// Orders as the clinic's EHR would send them, through the real webhook
export const sendOrders = async (apiKey: string, orders: { orderId: string; testType?: string; patient: Record<string, string> }[]) => {
  const res = await fetch(`${API}/integrations/mock/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify(orders.map((o) => ({
      type: 'order_placed', orderId: o.orderId, testType: o.testType ?? 'CBC', orderedAt: new Date().toISOString(), turnaroundHours: 48, patient: o.patient,
    }))),
  });
  expect(res.status).toBe(200);
};

// The clinic day (YYYY-MM-DD) its first callback window falls on
export const callbackDay = async (account: Account) => {
  const row = await db('notifications').where({ clinic_id: account.clinicId }).min('callback_window_start as start').first();
  return new Intl.DateTimeFormat('en-CA', { timeZone: account.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(row.start);
};

export const openCallbackDay = async (page: Page, account: Account) => {
  await page.getByLabel('Day', { exact: true }).fill(await callbackDay(account));
};

// Waits until the scheduler (every 2 s in e2e) has handled every notification of the clinic
export const waitForScheduler = async (clinicId: string) => {
  await expect.poll(async () => (await db('notifications').where({ clinic_id: clinicId, status: 'pending' }).count('* as c'))[0].c, { timeout: 30_000 })
    .toBe('0');
};

// In development, emails are logged instead of sent; pick a link out of the e2e API's log
const LOG = path.resolve(here, '../.output/backend.log');
export const logSize = () => fs.statSync(LOG).size;
export const logSince = (since: number) => fs.readFileSync(LOG, 'utf8').slice(since);
export const emailLink = async (since: number, page: 'reset-password' | 'accept-invite') => {
  let link: string | undefined;
  await expect.poll(() => {
    link = new RegExp(`(http://localhost:${E2E.webPort}/${page}\\?token=[A-Za-z0-9_%-]+)`).exec(fs.readFileSync(LOG, 'utf8').slice(since))?.[1];
    return !!link;
  }, { timeout: 10_000 }).toBe(true);
  return link!;
};

// A patient's reply to our text, signed the way Twilio signs it
export const twilioReply = async (from: string, body: string) => {
  const url = `${API}/webhooks/twilio/inbound`;
  const params = { From: from, Body: body, MessageSid: `SM${unique()}` };
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilio.getExpectedTwilioSignature(E2E.twilioToken, url, params) },
    body: new URLSearchParams(params).toString(),
  });
};

export const noSidewaysScroll = async (page: Page) => {
  // 320 px: the narrowest common phone, and wide enough a margin that wider system fonts (Linux CI, Android) pass too
  await page.setViewportSize({ width: 320, height: 800 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
};
