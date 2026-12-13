const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { test, expect } = require('@playwright/test');
const { BACKEND_URL, createTestUser, createTestTaxReturn, setAuthSession } = require('./helpers');

function headers(user) {
  return { Authorization: `Bearer ${user.accessToken}`, 'Content-Type': 'application/json' };
}

async function createPreparedReturn(request, user, { includeAhv = true, married = false } = {}) {
  const taxReturn = await createTestTaxReturn(user.accessToken, 'ZH', 2026, '223', 'Neftenbach');
  const url = `${BACKEND_URL}/tax-returns/${taxReturn.id}`;
  const profile = await request.patch(`${url}/profile`, {
    headers: headers(user),
    data: {
      personal_data: {
        first_name: 'Test', last_name: 'Musterperson', civil_status: married ? 'married' : 'single',
        date_of_birth: '1988-06-15', address_zip: '8413', address_city: 'Neftenbach',
        ...(includeAhv ? { ahv_number: '7561234567897' } : {}),
        ...(married ? {
          children_count: 1, spouse_first_name: 'Ada', spouse_last_name: 'Muster',
          spouse_ahv_number: '7569217076985', spouse_date_of_birth: '1990-02-19',
        } : {}),
      },
      income_data: { net_salary: 62055, gross_salary: 66897 },
      deductions_data: { pillar3a_contributions: 3000 },
    },
  });
  expect(profile.ok(), await profile.text()).toBeTruthy();
  const calculation = await request.post(`${url}/calculate`, { headers: headers(user) });
  expect(calculation.ok(), await calculation.text()).toBeTruthy();
  return { id: taxReturn.id, url };
}

async function sandboxPay(request, url, user) {
  const health = await request.get(`${BACKEND_URL}/health`);
  expect((await health.json()).environment).toBe('test');
  const payment = await request.post(`${url}/payment/sandbox-simulate`, {
    headers: headers(user), data: { method: 'twint' },
  });
  expect(payment.ok(), await payment.text()).toBeTruthy();
}

test.beforeEach(() => {
  expect(new URL(BACKEND_URL).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
});

test('rejects an invalid partner AHV and a future child birth year without saving either', async ({ page, context, request }) => {
  const user = await createTestUser('family_invalid');
  const { id } = await createPreparedReturn(request, user, { married: true });
  await setAuthSession(context, user);
  await page.goto(`/tax-returns/${id}?step=complete`);

  const ahv = page.getByLabel('AHV-Nummer Person 2');
  const birthYear = page.getByLabel('Geburtsjahr Kind 1');
  const save = page.getByRole('button', { name: 'Änderungen speichern' });

  await ahv.fill('7569217076986');
  await save.click();
  await expect(page.getByText('Angaben von Person 2 prüfen', { exact: true })).toBeVisible();
  await page.reload();
  await expect(ahv).toHaveValue('7569217076985');

  await birthYear.fill('2027');
  await save.click();
  await expect(page.getByText('Geburtsjahr der Kinder prüfen', { exact: true })).toBeVisible();
  await page.reload();
  await expect(birthYear).toHaveValue('');
});

test('blocks unpaid filing downloads and delivers the same validated XML in the paid archive', async ({ page, context, request }, testInfo) => {
  const user = await createTestUser('export_complete');
  const { id, url } = await createPreparedReturn(request, user);
  await setAuthSession(context, user);
  await page.goto(`/tax-returns/${id}?step=submit`);

  const pdf = page.getByRole('button', { name: 'Dossier als PDF herunterladen' });
  const xml = page.getByRole('button', { name: 'eCH-0119 Steuerdaten XML' });
  const zip = page.getByRole('button', { name: 'e-Tax Dossier (.zip mit Belegen)' });
  for (const button of [pdf, xml, zip]) await expect(button).toBeDisabled();
  const guideBeforePayment = await request.get(`${url}/filing-guide`, { headers: headers(user) });
  expect((await guideBeforePayment.json()).rows).toEqual([]);
  await expect(page.getByRole('button', { name: /Ziffer 100.*kopieren/ })).toHaveCount(0);
  await expect(page.getByText('Reiche die Ausfüllhilfe nicht beim Steueramt ein.', { exact: false })).toBeVisible();
  for (const name of ['pdf', 'xml', 'dossier']) {
    expect((await request.get(`${url}/export/${name}`, { headers: headers(user) })).status()).toBe(402);
  }

  await sandboxPay(request, url, user);
  await page.reload();
  await expect(pdf).toBeEnabled();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const copySalary = page.getByRole('button', { name: /Ziffer 100.*kopieren/ });
  await copySalary.click();
  await expect(page.getByText('Betrag kopiert', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('62055');
  const [pdfDownload] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), pdf.click()]);
  expect(readFileSync(await pdfDownload.path()).subarray(0, 5).toString()).toBe('%PDF-');

  const validated = await request.get(`${url}/export/xml`, { headers: headers(user) });
  expect(validated.ok(), await validated.text()).toBeTruthy();
  expect(validated.headers()['x-suntax-xsd-validation']).toBe('passed');
  await expect(xml).toBeEnabled();
  const [xmlDownload] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), xml.click()]);
  const xmlText = readFileSync(await xmlDownload.path(), 'utf8');
  expect(xmlText).toContain('<message xmlns="http://www.ech.ch/xmlns/eCH-0119/4"');
  expect(xmlText).toMatch(/<transactionDate>[^<]+<\/transactionDate>/);
  expect(xmlText).toContain('<partner1Amount>62055</partner1Amount>');
  expect(xmlText).not.toContain('>66897<');

  const archiveResponse = await request.get(`${url}/export/dossier`, { headers: headers(user) });
  expect(archiveResponse.ok(), archiveResponse.ok() ? '' : await archiveResponse.text()).toBeTruthy();
  await expect(zip).toBeEnabled();
  const [zipDownload] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), zip.click()]);
  const zipPath = await zipDownload.path();
  const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n');
  expect(entries).toEqual(expect.arrayContaining(['taxDeclaration.xml', 'attachments/']));
  const packagedXML = execFileSync('unzip', ['-p', zipPath, 'taxDeclaration.xml'], { encoding: 'utf8' });
  const withoutExportTime = value => value.replace(/<transactionDate>[^<]+<\/transactionDate>/, '');
  expect(withoutExportTime(packagedXML)).toBe(withoutExportTime(xmlText));

  const secondUser = await createTestUser('export_other');
  for (const name of ['pdf', 'xml', 'dossier']) {
    expect((await request.get(`${url}/export/${name}`, { headers: headers(secondUser) })).status()).toBe(404);
  }
  await page.screenshot({ path: testInfo.outputPath('paid-exports-de.png'), fullPage: true });
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByText('PDF after payment', { exact: true })).toBeVisible();
  await expect(page.getByText('Do not submit the filing guide to the tax office.', { exact: false })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('paid-exports-en.png'), fullPage: true });
});

test('paid XML and ZIP reject a return without a taxpayer AHV', async ({ request }) => {
  const user = await createTestUser('export_missing_ahv');
  const { url } = await createPreparedReturn(request, user, { includeAhv: false });
  await sandboxPay(request, url, user);
  for (const name of ['xml', 'dossier']) {
    const response = await request.get(`${url}/export/${name}`, { headers: headers(user) });
    expect(response.status()).toBe(400);
    expect(await response.text()).toContain('AHV');
  }
});
