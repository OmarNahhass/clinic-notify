import { expect, test } from '@playwright/test';
import { login, logSince, logSize, noSidewaysScroll, openCallbackDay, seedClinic, seedUser, sendOrders, twilioReply, waitForScheduler } from './support/fixtures';

const row = (page: import('@playwright/test').Page, orderId: string) => page.locator('main ul > li', { hasText: orderId });

test('orders from the EHR show up masked; staff log calls in two steps', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [
    { orderId: 'ORD-1001', testType: 'Lipid Panel', patient: { id: 'E1', name: 'Jane Doe', phone: '+12025550142' } },
    { orderId: 'ORD-1002', patient: { id: 'E2', name: 'Sam Roe', phone: '+12025550177', email: 'sam@example.com' } },
  ]);
  await login(page, account.admin.email);
  await openCallbackDay(page, account);

  const first = row(page, 'ORD-1001');
  await expect(first).toContainText('Lipid Panel');
  await expect(first).toContainText('***-***-0142');
  await expect(row(page, 'ORD-1002')).toContainText('s***@example.com');
  await expect(first).toContainText('Not called yet');
  // Nothing on the page identifies a patient
  expect(await page.content()).not.toMatch(/Jane|Doe|Sam Roe|2025550142|sam@example/);

  const logButton = first.getByRole('button', { name: 'Log call' });
  await expect(logButton).toBeDisabled();
  await first.getByRole('combobox').selectOption('voicemail');
  await logButton.click();
  await expect(first).toContainText('Last call: Voicemail');
  await expect(first.getByRole('combobox')).toHaveValue('');

  await first.getByRole('combobox').selectOption('reached');
  await logButton.click();
  await expect(first).toContainText('Last call: Reached');
  await first.getByRole('button', { name: 'All calls' }).click();
  await expect(first.locator('ul li')).toHaveCount(2);
  await expect(row(page, 'ORD-1002')).toContainText('Not called yet');

  await page.getByLabel('Message status').selectOption('failed');
  await expect(page.getByText('No callbacks with this status on this day')).toBeVisible();
  await page.getByLabel('Message status').selectOption('');

  await noSidewaysScroll(page);
});

test('a call that fails to save says so and keeps the choice', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [{ orderId: 'ORD-2001', patient: { id: 'E1', phone: '+12025550142' } }]);
  await login(page, account.admin.email);
  await openCallbackDay(page, account);

  await page.route('**/calls', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  const r = row(page, 'ORD-2001');
  await r.getByRole('combobox').selectOption('no_answer');
  await r.getByRole('button', { name: 'Log call' }).click();
  await expect(r).toContainText("wasn't saved");
  await expect(r.getByRole('combobox')).toHaveValue('no_answer');
});

test('admins delete patient data only after typing the order number', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [
    { orderId: 'ORD-3001', patient: { id: 'E1', phone: '+12025550142' } },
    { orderId: 'ORD-3002', patient: { id: 'E2', phone: '+12025550188' } },
  ]);
  await login(page, account.admin.email);
  await openCallbackDay(page, account);

  const target = row(page, 'ORD-3002');
  await target.getByRole('button', { name: 'Delete patient data' }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Delete patient' });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox').fill('ORD-3001'); // the other patient's order
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button', { name: 'Keep patient' }).click();
  await expect(target).toContainText('***-***-0188');

  await target.getByRole('button', { name: 'Delete patient data' }).click();
  await dialog.getByRole('textbox').fill('ORD-3002');
  await confirm.click();
  await expect(target).toContainText('Patient data deleted');
  await expect(target).not.toContainText('0188');
  await expect(row(page, 'ORD-3001')).toContainText('***-***-0142');
});

test('a patient who replied STOP is not texted, and staff are told to call', async ({ page }) => {
  const account = await seedClinic();
  const phone = `+1202555${String(1000 + Math.floor(Math.random() * 8999))}`;
  expect((await twilioReply(phone, 'STOP')).status).toBe(200);
  await sendOrders(account.apiKey, [
    { orderId: 'ORD-STOP', patient: { id: 'S1', phone } },
    { orderId: 'ORD-OK', patient: { id: 'S2', phone: '+12025550177' } },
  ]);
  await waitForScheduler(account.clinicId);

  await login(page, account.admin.email);
  await openCallbackDay(page, account);
  await expect(row(page, 'ORD-STOP')).toContainText('Cancelled');
  await expect(row(page, 'ORD-STOP')).toContainText('Opted out of texts');
  await expect(row(page, 'ORD-STOP')).toContainText('replied STOP to texts. Call them directly.');
  await expect(row(page, 'ORD-OK')).toContainText('Sent');
  await expect(row(page, 'ORD-OK')).not.toContainText('Opted out');
});

test('staff add an order by hand, find it on the callback list, and can cancel it', async ({ page }) => {
  const account = await seedClinic();
  const staff = await seedUser(account.clinicId);
  await login(page, staff.email);

  await page.getByRole('button', { name: 'Add order' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an order' });
  // Nothing filled in: every required thing is pointed out, and nothing is saved
  await dialog.getByRole('button', { name: 'Add order' }).click();
  await expect(dialog).toContainText('Enter the test');
  await expect(dialog).toContainText('Confirm the patient agreed to get messages');

  await dialog.getByLabel('Test', { exact: true }).fill('Lipid panel');
  await dialog.getByLabel('Results expected in').selectOption('2');
  await dialog.getByLabel('Name (optional)').fill('Jane Doe');
  await dialog.getByLabel('Chart number (optional)').fill('C-1001');
  await dialog.getByLabel('Email', { exact: true }).fill('jane@example.com');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Add order' }).click();

  const done = page.getByRole('dialog', { name: 'Order added' });
  await expect(done).toContainText('Order number M-');
  await expect(done).toContainText('The patient gets a message shortly');
  const orderNumber = (await done.locator('.font-mono').textContent())!.trim();

  await done.getByRole('button', { name: 'Show on callback list' }).click();
  await expect(done).toBeHidden();
  const r = row(page, orderNumber);
  await expect(r).toContainText('Lipid panel');
  await expect(r).toContainText('Added by hand');
  await expect(r).toContainText('j***@example.com');
  expect(await page.content()).not.toMatch(/Jane|C-1001/);

  await r.getByRole('button', { name: 'Cancel order' }).click();
  await r.getByRole('button', { name: 'Keep it' }).click();
  await r.getByRole('button', { name: 'Cancel order' }).click();
  await r.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(r).toContainText('Order cancelled: no callback needed');
  await expect(r.getByRole('button', { name: 'Cancel order' })).toHaveCount(0);

  await noSidewaysScroll(page);
});

test('the add-order form explains what the patient needs', async ({ page }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('button', { name: 'Add order' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an order' });
  await dialog.getByLabel('Test', { exact: true }).fill('CBC');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Add order' }).click();
  await expect(dialog.getByText('Enter a phone number or an email so we can reach the patient')).toBeVisible();

  await dialog.getByLabel('Mobile phone').fill('call reception');
  await dialog.getByRole('button', { name: 'Add order' }).click();
  await expect(dialog.getByText('phone must be a phone number, e.g. (416) 555-0123')).toBeVisible();

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test("a patient added in French gets their text in French, whatever the clinic's language", async ({ page }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('button', { name: 'Add order' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an order' });
  await expect(dialog.getByLabel('Message language')).toHaveValue(''); // the clinic's, which is English
  await expect(dialog.getByLabel('Message language')).toContainText('Clinic default (English)');

  const since = logSize();
  await dialog.getByLabel('Test', { exact: true }).fill('CBC');
  await dialog.getByLabel('Mobile phone').fill('514 555 0142');
  await dialog.getByLabel('Message language').selectOption('fr');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Add order' }).click();
  await expect(page.getByRole('dialog', { name: 'Order added' })).toBeVisible();

  await waitForScheduler(account.clinicId);
  await expect.poll(() => logSince(since)).toContain('ARRET pour vous désabonner');
  expect(logSince(since)).not.toContain('Reply STOP');
});
