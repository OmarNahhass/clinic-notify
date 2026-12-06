import { expect, test } from '@playwright/test';
import { login, noSidewaysScroll, seedClinic, seedUser } from './support/fixtures';

// The transparent waiting list: staff screens (docs/WAITLIST.md)

const addReferral = async (page: import('@playwright/test').Page, priority: string, phone: string) => {
  await page.getByRole('button', { name: 'Add referral' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a referral' });
  await dialog.getByLabel('Priority').selectOption(priority);
  await dialog.getByLabel('Mobile phone').fill(phone);
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Add to the list' }).click();
  const added = page.getByRole('dialog', { name: 'Added to the waiting list' });
  await expect(added).toBeVisible();
  return added;
};

test('admins set up a service, add referrals, and work a patient through to being seen', async ({ page }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Waiting list' }).click();
  await expect(page.getByText('No waiting list yet')).toBeVisible();

  // A service with a stated capacity, so there are estimates from day one
  await page.getByRole('button', { name: 'Add a service' }).click();
  const services = page.getByRole('dialog', { name: 'Waiting list services' });
  await services.getByLabel('Name').last().fill('Rheumatology: new consultation');
  await services.getByLabel('Patients per week').last().fill('2');
  await services.getByRole('button', { name: 'Add service' }).click();
  await expect(services.getByLabel('Name').first()).toHaveValue('Rheumatology: new consultation');
  await services.getByRole('button', { name: 'Close' }).click();

  // A routine referral: first in line, with its private link to send the patient
  const first = await addReferral(page, 'D', '(514) 555-0142');
  await expect(first).toContainText('#1 of 1');
  await expect(first.getByLabel('Private status link')).toHaveValue(/\/status\/[A-Za-z0-9_-]{32}$/);
  await first.getByRole('button', { name: 'Done' }).click();

  // An urgent one goes ahead of it
  const second = await addReferral(page, 'B', '(514) 555-0177');
  await second.getByRole('button', { name: 'Done' }).click();
  const rows = page.locator('main ul > li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('#1 of 1 in B');
  await expect(rows.nth(1)).toContainText('#1 of 1 in D · 1 more urgent ahead');
  await expect(rows.nth(1)).toContainText('Estimate:');
  await expect(page.getByRole('button', { name: /Urgent|Very soon/ }).first()).toBeVisible();

  // Work the routine patient: priority change (explained in the timeline), booking, seen
  await rows.nth(1).getByRole('button').click();
  const entry = page.getByRole('dialog', { name: 'Patient on the list' });
  await entry.getByRole('button', { name: 'Change priority' }).click();
  await entry.getByLabel('New priority').selectOption('C');
  await entry.getByRole('button', { name: 'Save priority' }).click();
  await expect(entry).toContainText('Priority changed from D to C: New clinical information');

  await entry.getByRole('button', { name: 'Book appointment' }).click();
  await entry.getByLabel('Appointment').fill('2030-03-04T10:30');
  await entry.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(entry).toContainText('Appointment booked for Mar 4');
  await entry.getByRole('button', { name: 'Mark as seen' }).click();
  await entry.getByRole('button', { name: 'Yes, mark as seen' }).click();
  await expect(entry).toContainText('Seen by the clinic');
  await expect(entry.getByRole('button', { name: 'Change priority' })).toHaveCount(0); // done: no more actions
  await entry.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('tab', { name: 'Seen' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('tab', { name: 'Waiting' }).click();
  await expect(rows).toHaveCount(1);

  await noSidewaysScroll(page);
});

test('staff work the list but can\'t change the services', async ({ page }) => {
  const account = await seedClinic();
  const staff = await seedUser(account.clinicId);
  await login(page, staff.email);
  await page.getByRole('link', { name: 'Waiting list' }).click();
  await expect(page.getByText('Ask a clinic admin to add the services patients wait for.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Services' })).toHaveCount(0);
});
