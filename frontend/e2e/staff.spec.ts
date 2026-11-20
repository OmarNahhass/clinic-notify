import { expect, test } from '@playwright/test';
import { emailLink, login, logSize, noSidewaysScroll, PASSWORD, seedClinic } from './support/fixtures';

test('an admin invites a colleague, who joins as staff; deactivating them ends their session', async ({ page, browser }) => {
  const account = await seedClinic();
  const colleagueEmail = `sam-${Date.now()}@example.com`;
  await login(page, account.admin.email);
  await expect(page.locator('header nav')).toContainText('Staff');
  await expect(page.locator('header nav')).toContainText('Audit log');

  // ---- Invite ----
  await page.getByRole('link', { name: 'Staff' }).click();
  await page.getByRole('button', { name: 'Invite someone' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Sam Nurse');
  await page.getByLabel('Email', { exact: true }).fill(colleagueEmail);
  const since = logSize();
  await page.getByRole('button', { name: 'Send invitation' }).click();
  const colleagueRow = page.locator('main ul > li', { hasText: colleagueEmail });
  await expect(colleagueRow).toContainText('Invited');
  const invite = await emailLink(since, 'accept-invite');

  // ---- The colleague accepts, in their own browser ----
  const theirs = await browser.newContext();
  const colleague = await theirs.newPage();
  await colleague.goto(invite);
  await expect(colleague.getByRole('heading', { name: 'Set up your account' })).toBeVisible();
  await expect(colleague).not.toHaveURL(/token=/);
  await colleague.getByLabel('New password', { exact: true }).fill(PASSWORD);
  await colleague.getByLabel('Confirm new password').fill(PASSWORD);
  await colleague.getByRole('button', { name: 'Set password' }).click();
  await colleague.getByRole('button', { name: 'Log in' }).click();
  await login(colleague, colleagueEmail);
  await expect(colleague.locator('header')).toContainText('Sam Nurse');

  // Staff don't see admin pages, and a direct link sends them back to Callbacks
  await expect(colleague.locator('header nav')).not.toContainText('Audit log');
  await expect(colleague.locator('header nav')).not.toContainText('Staff');
  await colleague.goto('/audit-log');
  await expect(colleague.getByRole('heading', { name: 'Callbacks' })).toBeVisible();
  await colleague.getByRole('link', { name: 'Settings' }).click();
  await expect(colleague.locator('main')).toContainText('Sam Nurse');
  await expect(colleague.locator('main')).not.toContainText('EHR API key');
  await expect(colleague.locator('main')).not.toContainText('Export your data');

  // ---- The last admin can't step down ----
  await page.reload();
  await expect(colleagueRow).toContainText('Active');
  const myRow = page.locator('main ul > li', { hasText: account.admin.email });
  await myRow.getByRole('combobox').selectOption('staff');
  await expect(myRow).toContainText('Make someone else an admin first');
  await expect(myRow.getByRole('combobox')).toHaveValue('admin');

  // ---- Deactivate: their open session ends on their next click ----
  page.once('dialog', (d) => d.accept());
  await colleagueRow.getByRole('button', { name: 'Deactivate' }).click();
  await expect(colleagueRow).toContainText('Deactivated');
  await colleague.getByRole('link', { name: 'Callbacks' }).click();
  await expect(colleague.getByRole('heading', { name: 'Log in' })).toBeVisible();
  await colleague.getByLabel('Email').fill(colleagueEmail);
  await colleague.getByLabel('Password').fill(PASSWORD);
  await colleague.getByRole('button', { name: 'Log in' }).click();
  await expect(colleague.getByText('Incorrect email or password.')).toBeVisible();
  await theirs.close();

  // ---- The audit log names each person ----
  await page.getByRole('link', { name: 'Audit log' }).click();
  await page.getByLabel('Person').selectOption({ label: 'Sam Nurse' });
  await expect(page.locator('tbody tr').first()).toContainText('Sam Nurse');
  for (const text of await page.locator('tbody tr').allInnerTexts()) expect(text).toContain('Sam Nurse');
  await page.getByLabel('Person').selectOption('');
  await page.getByLabel('Record type').selectOption('user');
  await expect(page.locator('tbody tr', { hasText: 'Dana Admin' }).filter({ hasText: 'Update' }).first()).toBeVisible();

  await page.getByRole('link', { name: 'Staff' }).click();
  await noSidewaysScroll(page);
});
