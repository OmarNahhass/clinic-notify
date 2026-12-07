import fs from 'fs';
import { expect, test, type Page } from '@playwright/test';
import { API } from './support/env';
import { db, login, noSidewaysScroll, seedClinic, sendOrders, waitForScheduler } from './support/fixtures';

// A stat tile's big number: the line right after its label
const tileValue = (page: Page, label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::p[1]');

test('analytics: n/a when empty, real numbers once messages go out, and every chart has a table', async ({ page }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Analytics' }).click();
  await expect(page.getByText('Messages by hour')).toBeVisible();
  await expect(page.getByText('No data in this period.')).toHaveCount(3);
  await expect(page.locator('main')).not.toContainText('0%'); // nothing to divide by: n/a, never a misleading 0%

  await sendOrders(account.apiKey, [
    { orderId: 'A-1', testType: 'Lipid Panel', patient: { id: 'A1', phone: '+12025550142' } },
    { orderId: 'A-2', patient: { id: 'A2', phone: '+12025550177' } },
    { orderId: 'A-3', patient: { id: 'A3', phone: '+12025550188' } },
  ]);
  await waitForScheduler(account.clinicId);
  const tests = await db('tests_ordered').where({ clinic_id: account.clinicId }).orderBy('ehr_order_id').select('id');
  await db('call_logs').insert([
    { clinic_id: account.clinicId, test_id: tests[0].id, call_time: new Date(), outcome: 'reached' },
    { clinic_id: account.clinicId, test_id: tests[1].id, call_time: new Date(), outcome: 'voicemail' },
  ]);

  await page.reload();
  await expect(tileValue(page, 'Messages attempted')).toHaveText('3');
  await expect(tileValue(page, 'Calls that reached the patient')).toHaveText('50%');
  await expect(tileValue(page, 'Patients called')).toHaveText('66.7%'); // 2 of 3 notified tests
  // Zero-height bars draw nothing, so look for a drawn one
  await expect(page.locator('.recharts-bar-rectangle path').first()).toBeVisible();

  const outcomes = page.locator('section', { hasText: 'Call outcomes' });
  await outcomes.getByRole('button', { name: 'Show table' }).click();
  const count = (label: string) => outcomes.locator('tr', { hasText: label }).locator('td').first();
  await expect(count('Reached')).toHaveText('1');
  await expect(count('Voicemail')).toHaveText('1');
  await expect(count('No answer')).toHaveText('0');

  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
  await noSidewaysScroll(page);
});

test('audit log: filters, redacted details, and its own reads are recorded', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [{ orderId: 'D-1', patient: { id: 'D1', name: 'Ann Poe', phone: '+12025550188' } }]);
  const patient = await db('patients').where({ clinic_id: account.clinicId }).first('id');

  await login(page, account.admin.email);
  // Delete through the API as this admin, so there is something to look at
  const token = await page.evaluate(() => sessionStorage.getItem('clinic-notify.token'));
  await fetch(`${API}/admin/patients/${patient.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });

  await page.getByRole('link', { name: 'Audit log' }).click();
  await page.getByLabel('Action').selectOption('delete');
  await page.getByLabel('Record type').selectOption('patient');
  await expect(page.getByText(/Page 1 of 1 · 1 record$/)).toBeVisible();
  await expect(page.locator('tbody tr').first()).toContainText('Dana Admin');
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.locator('pre')).toContainText('[encrypted]');
  await expect(page.locator('pre')).not.toContainText(/Ann|Poe|0188/);

  await page.getByLabel('Action').selectOption('');
  await page.getByLabel('Record type').selectOption('audit_log');
  await expect(page.locator('tbody tr').first()).toContainText('Audit log');
  await noSidewaysScroll(page);
});

test('admins download all clinic data as a ZIP', async ({ page }) => {
  const account = await seedClinic();
  await sendOrders(account.apiKey, [{ orderId: 'EXP-1', testType: 'Lipid Panel', patient: { id: 'X1', name: 'Ann Poe', phone: '+12025550188' } }]);
  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Settings' }).click();

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all data' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^clinic-notify-export-\d{4}-\d{2}-\d{2}\.zip$/);
  await expect(page.getByText(/^Downloaded clinic-notify-export-/)).toBeVisible();

  const file = await fs.promises.readFile(await download.path());
  expect(file.subarray(0, 2).toString()).toBe('PK'); // a ZIP archive
  for (const name of ['README.txt', 'orders.csv', 'notifications.csv', 'calls.csv', 'staff.csv', 'audit_log.csv', 'clinic_settings.csv', 'closed_days.csv']) {
    expect(file.includes(Buffer.from(name))).toBe(true); // entry names are stored uncompressed
  }
});
