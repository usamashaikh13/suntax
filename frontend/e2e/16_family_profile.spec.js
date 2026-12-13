const { test, expect } = require('@playwright/test');
const { BACKEND_URL, createTestUser, createTestTaxReturn, setAuthSession } = require('./helpers');

test('Zürich family details and both salaries persist and appear in the calculation', async ({ page, context }) => {
  const user = await createTestUser('family_profile');
  const taxReturn = await createTestTaxReturn(user.accessToken, 'ZH', 2026, '261', 'Zürich');
  const profile = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/profile`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${user.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personal_data: { civil_status: 'married', children_count: 1 },
      income_data: { net_salary: 80000 },
      deductions_data: { spouse_works: 'yes' },
    }),
  });
  expect(profile.ok).toBeTruthy();
  await setAuthSession(context, user);
  const returnPath = `/tax-returns/${taxReturn.id}`;
  await page.goto(`${returnPath}?step=questions`);
  await page.getByLabel('Nettolohn Person 2').fill('50000');
  await page.getByLabel('Säule 3a Person 2 (CHF)').fill('3000');
  await page.getByRole('combobox', { name: 'Arbeitsweg Person 2', exact: true }).selectOption('pt');
  await page.getByLabel('ÖV-Kosten Person 2 pro Jahr (CHF)').fill('1000');
  await page.getByRole('combobox', { name: 'Mittagsverpflegung Person 2', exact: true }).selectOption('out');
  await page.getByLabel('Arbeitstage Person 2').fill('120');
  await page.getByLabel('Ferientage Person 2').fill('10');
  await page.getByLabel('Homeoffice-Tage Person 2').fill('10');
  await page.getByRole('button', { name: 'Antworten speichern', exact: true }).first().click();
  await expect(page.getByText('Angaben erfolgreich gespeichert', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Nettolohn Person 2')).toHaveValue('50000');
  await expect(page.getByLabel('Säule 3a Person 2 (CHF)')).toHaveValue('3000');

  await page.goto(`${returnPath}?step=complete`);
  await page.getByLabel('Vorname Person 2').fill('Ada');
  await page.getByLabel('Nachname Person 2').fill('Muster');
  await page.getByLabel('AHV-Nummer Person 2').fill('756.9217.0769.85');
  await page.getByLabel('Geburtsdatum Person 2').fill('1990-02-19');
  await page.getByLabel('Name Kind 1', { exact: true }).fill('Lina Muster');
  await page.getByLabel('Geburtsjahr Kind 1').fill('2018');
  await page.getByRole('button', { name: 'Änderungen speichern' }).click();
  await expect(page.getByText('Angaben gespeichert', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Vorname Person 2')).toHaveValue('Ada');
  await expect(page.getByLabel('Geburtsdatum Person 2')).toHaveValue('1990-02-19');
  await expect(page.getByLabel('Name Kind 1', { exact: true })).toHaveValue('Lina Muster');
  await expect(page.getByLabel('Geburtsjahr Kind 1')).toHaveValue('2018');

  await page.goto(`${returnPath}?step=review`);
  const row = label => page.getByRole('row').filter({ hasText: label });
  await expect(row('Total der Einkünfte')).toContainText(/130.000/);
  await expect(row('Verheiratetenabzug')).toContainText(/2.800/);
  await expect(row('Zweiverdienerabzug')).toContainText(/6.200/);
  await expect(row('Übrige Berufskosten (Person 2)')).toContainText(/2.000/);
  await expect(row('Mehrkosten Verpflegung (100 Tage) (Person 2)')).toContainText(/1.500/);
});
