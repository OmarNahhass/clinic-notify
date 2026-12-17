import { expect, test } from '@playwright/test';
import { login, noSidewaysScroll, seedClinic } from './support/fixtures';

// The staff screens in French (src/i18n): chosen with the switch in the header, remembered in this browser, and
// the default for a browser set to French. Quebec clinics must be able to work in French (Charter of the French language).

test('staff switch the dashboard to French, and it stays French', async ({ page }) => {
  const account = await seedClinic();
  await login(page, account.admin.email);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.getByRole('button', { name: 'Français' }).click();
  await expect(page.getByRole('heading', { name: 'Rappels' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.getByRole('link', { name: 'Liste d’attente' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Déconnexion' })).toBeVisible();

  // The waiting list, start to finish, in French
  await page.getByRole('link', { name: 'Liste d’attente' }).click();
  await expect(page.getByText('Pas encore de liste d’attente')).toBeVisible();
  await page.getByRole('button', { name: 'Ajouter un service' }).click();
  const services = page.getByRole('dialog', { name: 'Services de la liste d’attente' });
  await services.getByLabel('Nom').last().fill('Rhumatologie : nouvelle consultation');
  await services.getByLabel('Patients par semaine').last().fill('2');
  await services.getByRole('button', { name: 'Ajouter le service' }).click();
  await services.getByRole('button', { name: 'Fermer' }).click();

  await page.getByRole('button', { name: 'Ajouter une demande' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajouter une demande de consultation' });
  await dialog.getByLabel('Priorité').selectOption('D');
  await dialog.getByLabel('Cellulaire').fill('(514) 555-0142');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Ajouter à la liste' }).click();
  const added = page.getByRole('dialog', { name: 'Ajouté à la liste d’attente' });
  await expect(added).toContainText('1er sur 1');
  await expect(added).toContainText('Attente estimée : cette semaine');
  await added.getByRole('button', { name: 'Terminé' }).click();

  await expect(page.getByText('1er sur 1 en D')).toBeVisible();
  await page.getByText('1er sur 1 en D').click();
  const entry = page.getByRole('dialog', { name: 'Patient sur la liste' });
  await expect(entry.getByText('Ajouté à la liste (priorité D)')).toBeVisible();
  await expect(entry.getByText(/Bienvenue, avec son lien/)).toBeVisible();
  await entry.getByRole('button', { name: 'Fermer' }).click();

  await noSidewaysScroll(page); // French words are longer, so phones are tighter

  // Remembered after a reload, and switched back
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Liste d’attente' })).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting list' })).toBeVisible();
  await expect(page.getByText('#1 of 1 in D')).toBeVisible();
});

test.describe('a browser set to French', () => {
  test.use({ locale: 'fr-CA' });

  test('opens in French before anyone logs in', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible();
    await expect(page.getByLabel('Courriel')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  });
});
