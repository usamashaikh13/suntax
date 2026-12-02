/**
 * Scenario 08: PDF and Data Exports
 * Tests the paid-export gate, dossier PDF generation & inspection (magic bytes
 * %PDF-, size > 1KB, entered data), eCH-0119 XML generation, and the cantonal
 * direct-submission guard. The dossier must never be represented as an official
 * cantonal form or a confirmed government submission.
 */
const { test, expect } = require('@playwright/test');
const {
  FRONTEND_URL,
  BACKEND_URL,
  captureEvidence,
  createTestUser,
  setAuthSession,
  createTestTaxReturn,
} = require('./helpers');

test.describe('Scenario 08: PDF and Data Exports', () => {
  let user;
  let taxReturn;

  test.beforeAll(async () => {
    user = await createTestUser('export_user');
    taxReturn = await createTestTaxReturn(user.accessToken, 'ZH', 2025, '261', 'Zürich');

    // Seed profile data
    await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      },
      body: JSON.stringify({
        personal_data: {
          first_name: 'Sabine',
          last_name: 'Muster',
          name: 'Sabine Muster',
          date_of_birth: '1988-06-15',
          ahv_number: '756.9217.0769.85',
          address_street: 'Bahnhofstrasse 12',
          address_zip: '8001',
          address_city: 'Zürich',
          marital_status: 'single',
          civil_status: 'ledig',
          postal_code: '8001',
          canton_code: 'ZH',
          confession: 'none',
        },
        income_data: {
          gross_salary: 102000,
          employment_income: 102000,
          net_salary: 89000,
        },
        deductions_data: {
          pillar3a_contributions: 7056,
          travel_expenses: 2100,
        },
      }),
    });

    // Run calculation
    const calculation = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/calculate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    if (!calculation.ok) throw new Error(`Calculation failed: ${calculation.status}`);
  });

  test('8.1 PDF/XML exports are blocked until payment is confirmed', async () => {
    const res = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/export/pdf`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${user.accessToken}`,
      },
    });

    expect(res.status).toBe(402);

    const xmlRes = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/export/xml`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    expect(xmlRes.status).toBe(402);

    // Test environments use an explicit provider simulation only. This route
    // is prohibited in production and therefore cannot create a real payment.
    const payment = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/payment/sandbox-simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      },
      body: JSON.stringify({ method: 'twint' }),
    });
    expect(payment.ok).toBe(true);
  });

  test('8.2 PDF Export API after sandbox payment: magic bytes %PDF-, size > 1KB, and content inspection', async () => {
    const res = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/export/pdf`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${user.accessToken}`,
      },
    });

    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toContain('application/pdf');

    const buffer = await res.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    // 1. Verify %PDF- magic bytes (0x25, 0x50, 0x44, 0x46, 0x2D)
    const header = String.fromCharCode(...bytes.slice(0, 5));
    expect(header).toBe('%PDF-');

    // 2. Verify file size > 1KB
    expect(bytes.length).toBeGreaterThan(1024);

    // 3. Inspect text content inside PDF streams
    const rawContent = new TextDecoder('latin1').decode(bytes);
    expect(rawContent).toContain('ZH');
    expect(rawContent).toContain('2025');
  });

  test('8.3 Browser UI dossier download and postal filing guidance', async ({ page, context }) => {
    await setAuthSession(context, user);
    await page.goto(`${FRONTEND_URL}/tax-returns/${taxReturn.id}?step=submit`);
    await page.waitForLoadState('networkidle');

    // Verify paper filing guide
    await expect(page.locator('text=Einreichung per Postversand')).toBeVisible();
    await expect(page.locator('text=1. PDF herunterladen')).toBeVisible();
    await expect(page.locator('text=2. Unterschreiben')).toBeVisible();
    await expect(page.locator('text=3. Per Post absenden')).toBeVisible();

    // Verify PDF download button
    const pdfBtn = page.locator('button:has-text("Dossier als PDF herunterladen")');
    await expect(pdfBtn).toBeVisible();

    // Intercept download
    const downloadPromise = page.waitForEvent('download');
    await pdfBtn.click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    await captureEvidence(page, 'sc08_01_pdf_download_ui', 'PDF download button and filing guide');
  });

  test('8.4 eCH-0119 XML export verification: valid XML structure', async () => {
    const res = await fetch(`${BACKEND_URL}/tax-returns/${taxReturn.id}/export/xml`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${user.accessToken}`,
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('xml');

    const xmlText = await res.text();

    // 1. Check valid XML prologue
    expect(xmlText).toContain('<?xml version="1.0"');

    // 2. Check official eCH-0119 namespace declaration
    expect(xmlText).toContain('http://www.ech.ch/xmlns/eCH-0119/4');

    // 3. Check header fields (tax period, canton, transaction)
    expect(xmlText).toContain('<taxPeriod>2025</taxPeriod>');
    expect(xmlText).toContain('<canton>ZH</canton>');
    expect(xmlText).toContain('<sourceDescription>SunTax 1.0</sourceDescription>');

    // 4. Check main form and taxpayer details from profile
    expect(xmlText).toContain('<mainForm>');
    expect(xmlText).toContain('<personDataPartner1>');
    expect(xmlText).toContain('<officialName>Muster</officialName>');
    expect(xmlText).toContain('<firstName>Sabine</firstName>');
  });

  test('8.5 Cantonal direct submission guard: no unsupported filing claim', async ({ page, context }) => {
    await setAuthSession(context, user);
    await page.goto(`${FRONTEND_URL}/tax-returns/${taxReturn.id}?step=submit`);
    await page.waitForLoadState('networkidle');

    // Verify no fake simulated government submission button exists in redesign
    const fakeSubmitBtn = page.locator('button:has-text("Direkt ans Steueramt übermitteln")');
    await expect(fakeSubmitBtn).toHaveCount(0);

    // State the actual staging boundary; do not suggest a successful transfer.
    await expect(
      page.locator('text=Eine direkte elektronische Übermittlung an das Zürcher Steueramt ist in dieser Staging-Umgebung nicht verfügbar')
    ).toBeVisible();

    await captureEvidence(page, 'sc08_02_cantonal_submission_blocked', 'No simulated direct filing controls');
  });
});
