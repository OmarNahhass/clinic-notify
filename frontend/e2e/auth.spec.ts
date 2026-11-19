import { expect, test } from '@playwright/test';
import { login, PASSWORD, seedClinic } from './support/fixtures';

// A browser reporting "UTC" (as CI's does) once got an empty, unsubmittable timezone dropdown
test.describe('with the browser in UTC', () => {
  test.use({ timezoneId: 'UTC' });

  test('sign up through the form: the API key is shown once, then an empty Callbacks screen', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByRole('link', { name: 'Create an account' }).click();

    await page.getByLabel('Clinic name').fill('Maple Family Clinic');
    await page.getByLabel('Your name').fill('Dana Admin');
    await page.getByLabel('Your email').fill(`signup-${Date.now()}@example.com`);
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('At least 12 characters')).toBeVisible();

    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Save your API key' })).toBeVisible();
    await expect(page.locator('code')).toHaveText(/^cn_live_/);

    await page.getByRole('button', { name: /saved it/ }).click();
    await expect(page.getByText('No callbacks on this day')).toBeVisible();
    await expect(page.locator('header')).toContainText('Dana Admin');
    // The login token lives only in this tab
    expect(await page.evaluate(() => [!!sessionStorage.getItem('clinic-notify.token'), localStorage.length])).toEqual([true, 0]);
  });

  test("the timezone defaults to the browser's own, even when it's UTC", async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByLabel('Clinic timezone')).toHaveValue('UTC');
  });
});

test('wrong password, then log in and out', async ({ page }) => {
  const account = await seedClinic();
  await page.goto('/login');
  await page.getByLabel('Email').fill(account.admin.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Incorrect email or password.')).toBeVisible();

  await login(page, account.admin.email);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Callbacks' })).toBeVisible(); // reload keeps the session

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('clinic-notify.token'))).toBeNull();
  await page.goBack();
  await expect(page.locator('main')).toHaveCount(0); // back button doesn't reopen the dashboard
});

test('idle logout after 15 minutes without activity', async ({ page }) => {
  const account = await seedClinic();
  await page.clock.install();
  await login(page, account.admin.email);

  await page.clock.fastForward('14:00');
  await expect(page.getByRole('heading', { name: 'Callbacks' })).toBeVisible();
  await page.mouse.click(5, 5); // activity resets the timer
  await page.clock.fastForward('14:00');
  await expect(page.getByRole('heading', { name: 'Callbacks' })).toBeVisible();

  await page.clock.fastForward('01:30');
  await expect(page.getByText('You were logged out after 15 minutes of inactivity.')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('clinic-notify.token'))).toBeNull();
});
