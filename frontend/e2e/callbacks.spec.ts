import { expect, test } from '@playwright/test';
import { login, noSidewaysScroll, openCallbackDay, seedClinic, sendOrders, twilioReply, waitForScheduler } from './support/fixtures';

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
