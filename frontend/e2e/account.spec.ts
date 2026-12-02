import { expect, test } from '@playwright/test';
import { API } from './support/env';
import { callbackDay, emailLink, login, logSize, PASSWORD, seedClinic, seedUser, sendOrders, waitForScheduler } from './support/fixtures';

test('forgot password: emailed link, token kept out of the address bar and Referer, works once', async ({ page }) => {
  const account = await seedClinic();
  const NEW = 'a-brand-new-password-123';

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  // The login page has an "Email" field too: don't fill that one while the page is still changing
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill(account.admin.email);
  const since = logSize();
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await emailLink(since, 'reset-password');

  const referers: string[] = [];
  page.on('request', (r) => {
    // Vite's dev-only client script loads before the referrer rule; it's same-origin and absent from production builds
    if (!r.url().includes('/@vite/')) referers.push(r.headers()['referer'] ?? '');
  });
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await expect(page).not.toHaveURL(/token=/);
  await page.getByLabel('New password', { exact: true }).fill(NEW);
  await page.getByLabel('Confirm new password').fill(NEW);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible();
  expect(referers.filter((r) => r.includes('token='))).toEqual([]);

  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(account.admin.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Incorrect email or password.')).toBeVisible();
  await login(page, account.admin.email, NEW);

  // The same link again
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.goto(link);
  await page.getByLabel('New password', { exact: true }).fill('yet-another-password-1');
  await page.getByLabel('Confirm new password').fill('yet-another-password-1');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByText('invalid or has expired')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask for a new link' })).toBeVisible();
});

test('changing the password logs out the person\'s other sessions', async ({ page, browser }) => {
  const account = await seedClinic();
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await login(other, account.admin.email);
  await new Promise((r) => setTimeout(r, 1100)); // tokens count whole seconds: the other session must predate the change

  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByLabel('New password', { exact: true }).fill('a-changed-password-456');
  await page.getByLabel('Confirm new password').fill('does-not-match-at-all');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Passwords do not match')).toBeVisible();
  await page.getByLabel('Confirm new password').fill('a-changed-password-456');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Password changed.')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible(); // this tab got a fresh token
  await other.reload();
  await expect(other.getByText('Your session expired.')).toBeVisible();
  await otherContext.close(); // a leaked context ends up in the next test's failure screenshots
});

test('replacing the API key: password required, shown once, old key stops at once', async ({ page }) => {
  const account = await seedClinic();
  const hook = (key: string) => fetch(`${API}/integrations/mock/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify([]),
  });
  expect((await hook(account.apiKey)).status).toBe(400); // accepted key (empty batch is a 400, not a 401)

  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.locator('main')).toContainText(account.apiKey.slice(0, 12));
  await page.getByRole('button', { name: 'Replace API key…' }).click();
  await page.getByLabel('Your password').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Replace key' }).click();
  await expect(page.getByText('Password is incorrect')).toBeVisible();

  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Replace key' }).click();
  await expect(page.getByText('Your previous key has stopped working')).toBeVisible();
  const newKey = await page.locator('code', { hasText: 'cn_live_' }).last().innerText();
  expect(newKey).not.toBe(account.apiKey);
  expect((await hook(account.apiKey)).status).toBe(401);
  expect((await hook(newKey)).status).toBe(400);
});

test('admins set the clinic phone and message language patients see; staff only see them', async ({ page, browser }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Settings' }).click();

  const phone = page.getByLabel('Phone', { exact: true });
  await phone.fill('call reception');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('must be a phone number, e.g. (416) 555-0123')).toBeVisible();

  await phone.fill('416.555.0123');
  await page.getByLabel('Reply-to email').fill('frontdesk@example.com');
  await page.getByLabel('Message language').selectOption('fr');
  await page.getByLabel('Province').selectOption('QC');
  // Callback hours: a two-hour window has to fit
  await page.getByLabel('From').selectOption('8');
  await page.getByLabel('Until').selectOption('9');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Leave at least two hours between the first and last callback time')).toBeVisible();
  await page.getByLabel('Until').selectOption('12');
  await page.getByRole('checkbox', { name: 'Sat' }).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. New messages use these details.')).toBeVisible();
  await expect(phone).toHaveValue('(416) 555-0123'); // stored once, shown the same way everywhere

  const staffUser = await seedUser(account.clinicId);
  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await login(staff, staffUser.email);
  await staff.getByRole('link', { name: 'Settings' }).click();
  await expect(staff.locator('main')).toContainText('(416) 555-0123');
  await expect(staff.locator('main')).toContainText('French (Français)');
  await expect(staff.locator('main')).toContainText('Quebec');
  await expect(staff.locator('main')).toContainText('Mon–Sat, 8 AM – 12 PM');
  await expect(staff.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await staffContext.close();
});

test('admins close days; patients already promised a call then are flagged on both screens', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [{ orderId: 'ORD-CLOSED', patient: { id: 'E1', phone: '+14165550142' } }]);
  await waitForScheduler(account.clinicId); // the patient has their message, with a day for the call
  const day = await callbackDay(account);

  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('No upcoming closures.')).toBeVisible();
  await page.getByLabel('First closed day').fill(day);
  await page.getByRole('button', { name: 'Add closed days' }).click();
  await expect(page.getByRole('status')).toContainText('1 patient was already told to expect a call during this closure');
  await expect(page.locator('main')).toContainText('1 patient was told before this was added to expect a call then');

  await page.getByRole('link', { name: 'Callbacks' }).click();
  await page.getByLabel('Day', { exact: true }).fill(day);
  await expect(page.getByText('Your clinic is closed this day')).toBeVisible();
  await expect(page.locator('main ul > li', { hasText: 'ORD-CLOSED' })).toBeVisible();

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /Remove closure/ }).click();
  await expect(page.getByText('No upcoming closures.')).toBeVisible();
});
