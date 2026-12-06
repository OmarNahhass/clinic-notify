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
  // The patient is told by text: once when they joined, once for the appointment (sent by the scheduler)
  const messages = entry.getByRole('list').last();
  await expect(messages).toContainText('Welcome, with their link');
  await expect(messages).toContainText('Appointment booked');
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

test('patients follow their place through their private link, in English or French, without logging in', async ({ page, browser }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await page.getByRole('link', { name: 'Waiting list' }).click();
  await page.getByRole('button', { name: 'Add a service' }).click();
  const services = page.getByRole('dialog', { name: 'Waiting list services' });
  await services.getByLabel('Name').last().fill('Cardiology: first visit');
  await services.getByLabel('Patients per week').last().fill('3');
  await services.getByRole('button', { name: 'Add service' }).click();
  await expect(services.getByLabel('Name').first()).toHaveValue('Cardiology: first visit');
  await services.getByRole('button', { name: 'Close' }).click();

  const added = await addReferral(page, 'D', '(514) 555-0142');
  const link = await added.getByLabel('Private status link').inputValue();
  await added.getByRole('button', { name: 'Done' }).click();

  // The patient, on their own phone: no session at all
  const patientContext = await browser.newContext({ viewport: { width: 375, height: 800 }, locale: 'en-CA' });
  const patient = await patientContext.newPage();
  await patient.goto(link);
  await expect(patient.getByRole('heading', { name: 'Your place on the waiting list' })).toBeVisible();
  await expect(patient.locator('main')).toContainText('You are #1 of 1');
  await expect(patient.locator('main')).toContainText('Cardiology: first visit');
  await expect(patient.locator('main')).toContainText('Estimated wait');
  await expect(patient.locator('main')).toContainText('The provincial target for priority D is 3 months');
  expect(await patient.locator('body').innerText()).not.toMatch(/0142|555/);

  await patient.getByRole('button', { name: 'Yes, I still need it' }).click();
  await expect(patient.getByText('Thank you. The clinic knows you still need it.')).toBeVisible();

  // A more urgent patient arrives: the page says so
  const urgent = await addReferral(page, 'B', '(514) 555-0177');
  await urgent.getByRole('button', { name: 'Done' }).click();
  await patient.reload();
  await expect(patient.locator('main')).toContainText('1 more urgent patient is also waiting. They are seen first.');

  await patient.getByRole('button', { name: 'Français' }).click();
  await expect(patient.getByRole('heading', { name: 'Votre place sur la liste d\'attente' })).toBeVisible();
  await expect(patient.locator('main')).toContainText('Vous êtes 1er sur 1');
  await expect(patient.locator('html')).toHaveAttribute('lang', 'fr');
  await patient.getByRole('button', { name: 'English' }).click();

  await patient.getByRole('button', { name: 'I no longer need it' }).click();
  await patient.getByRole('button', { name: 'Yes, take me off the list' }).click();
  await expect(patient.getByText('You\'re no longer on this waiting list')).toBeVisible();
  await expect(patient.locator('main')).toContainText('You left the waiting list.');
  await noSidewaysScroll(patient);

  // Staff see them leave
  await page.getByRole('tab', { name: 'Removed' }).click();
  await expect(page.locator('main ul > li')).toHaveCount(1);
  await expect(page.locator('main ul > li')).toContainText('Removed: Patient left the list');

  // A wrong link explains itself instead of failing silently
  await patient.goto(link.replace(/[A-Za-z0-9_-]{32}$/, 'x'.repeat(32)));
  await expect(patient.getByText('This link doesn\'t work')).toBeVisible();
  await patientContext.close();
});
