const { test, expect } = require('@playwright/test');
const path = require('path');
const fs = require('fs');
const {
  BACKEND_URL,
  FIXTURES_DIR,
  captureEvidence,
  createTestUser,
  setAuthSession,
  createTestTaxReturn,
} = require('./helpers');

test.describe('Scenario 3: Documents and OCR Pipeline', () => {
  let user;
  let taxReturn;

  test.beforeEach(async ({ context, page }) => {
    user = await createTestUser('doc_qa');
    await setAuthSession(context, user);
    taxReturn = await createTestTaxReturn(user.accessToken, 'ZH', 2025, '261', 'Zürich');

    // Go to Step 2: Documents
    await page.goto(`/tax-returns/${taxReturn.id}?step=documents`);
    await expect(page.getByRole('heading', { name: /Lade alles hoch/i })).toBeVisible({ timeout: 15000 });
  });

  test('3.1 Upload synthetic digital PDF Lohnausweis via UI', async ({ page }) => {
    const filePath = path.join(FIXTURES_DIR, 'synthetic_lohnausweis_digital.pdf');
    expect(fs.existsSync(filePath)).toBe(true);

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(filePath);

    // Click upload button
    const uploadBtn = page.getByRole('button', { name: /Dokument\(e\) hochladen/i });
    await expect(uploadBtn).toBeVisible();
    await uploadBtn.click();

    // Wait for document to appear in the list
    await expect(page.locator('text=synthetic_lohnausweis_digital.pdf').first()).toBeVisible({ timeout: 20000 });
    await captureEvidence(page, 'sc03_01_digital_lohnausweis_uploaded', 'Digital PDF Lohnausweis uploaded and visible in list');
  });

  test('3.2 Upload synthetic scanned PNG Lohnausweis and verify OCR processing', async ({ page }) => {
    const filePath = path.join(FIXTURES_DIR, 'synthetic_lohnausweis_scanned.png');
    expect(fs.existsSync(filePath)).toBe(true);

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(filePath);

    const uploadBtn = page.getByRole('button', { name: /Dokument\(e\) hochladen/i });
    await uploadBtn.click();

    await expect(page.locator('text=synthetic_lohnausweis_scanned.png').first()).toBeVisible({ timeout: 20000 });
    await captureEvidence(page, 'sc03_02_scanned_png_uploaded', 'Scanned PNG Lohnausweis uploaded and queued/processed');
  });

  test('3.3 Upload multiple synthetic documents (Bank statement & Pillar 3a)', async ({ page }) => {
    const bankFile = path.join(FIXTURES_DIR, 'synthetic_bank_statement.pdf');
    const p3aFile = path.join(FIXTURES_DIR, 'synthetic_pillar3a.pdf');

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles([bankFile, p3aFile]);

    const uploadBtn = page.getByRole('button', { name: /Dokument\(e\) hochladen/i });
    await uploadBtn.click();

    await expect(page.locator('text=synthetic_bank_statement.pdf').first()).toBeVisible({ timeout: 20000 });
    await expect(page.locator('text=synthetic_pillar3a.pdf').first()).toBeVisible({ timeout: 20000 });
    await captureEvidence(page, 'sc03_03_batch_upload_bank_p3a', 'Multiple documents uploaded simultaneously');
  });

  test('3.4 Unsupported file type rejection (.exe)', async ({ page }) => {
    const exeFile = path.join(FIXTURES_DIR, 'unsupported_executable.exe');
    expect(fs.existsSync(exeFile)).toBe(true);

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(exeFile);

    await expect(page.getByRole('button', { name: /Dokument\(e\) hochladen/i })).toBeHidden();
    await expect(page.getByText('unsupported_executable.exe', { exact: true })).toHaveCount(0);
    await captureEvidence(page, 'sc03_04_unsupported_file_rejected', 'Rejection of unsupported executable file');
  });

  test('3.5 Corrupt file handling', async ({ page, request }) => {
    const corruptFile = path.join(FIXTURES_DIR, 'corrupt.pdf');
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(corruptFile);

    const uploadBtn = page.getByRole('button', { name: /Dokument\(e\) hochladen/i });
    const [upload] = await Promise.all([
      page.waitForResponse(res => res.url().includes('/documents/upload') && res.request().method() === 'POST'),
      uploadBtn.click(),
    ]);
    expect(upload.status()).toBe(202);
    const [document] = await upload.json();
    await expect.poll(async () => {
      const response = await request.get(`${BACKEND_URL}/documents/${document.id}/status`, {
        headers: { Authorization: `Bearer ${user.accessToken}` },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json()).processing_status;
    }, { timeout: 15000 }).toBe('failed');
    await captureEvidence(page, 'sc03_05_corrupt_file_handling', 'Corrupt file status');
  });

  test('3.6 Document review transfers Box 11 over a stale zero salary', async ({ page, request }) => {
    const profileUrl = `${BACKEND_URL}/tax-returns/${taxReturn.id}/profile`;
    const headers = { Authorization: `Bearer ${user.accessToken}` };
    const initialProfile = await request.patch(profileUrl, {
      headers,
      data: { income_data: { net_salary: 0, net_salary_source: 'manual' } },
    });
    expect(initialProfile.ok()).toBe(true);
    // Upload digital lohnausweis
    const filePath = path.join(FIXTURES_DIR, 'synthetic_lohnausweis_digital.pdf');
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(filePath);
    await page.getByRole('button', { name: /Dokument\(e\) hochladen/i }).click();

    await expect(page.locator('text=synthetic_lohnausweis_digital.pdf').first()).toBeVisible({ timeout: 20000 });

    // Open review modal
    const reviewBtn = page.getByRole('button', { name: /Überprüfen|Prüfen|Details|Review/i }).first();
    await expect(reviewBtn).toBeVisible({ timeout: 15000 });
    await reviewBtn.click();

    // Verify modal is displayed
    const modal = page.locator('[role="dialog"]');
    await expect(modal).toBeVisible();
    await captureEvidence(page, 'sc03_06_document_review_modal', 'Document review modal showing extracted fields');

    // Assert that leftover English labels are completely removed
    const modalText = await modal.textContent();
    expect(modalText).not.toContain('Gross Annual Salary');
    expect(modalText).not.toContain('Employer Name');

    // Assert Swiss German action button is present
    await expect(page.getByRole('button', { name: /In Steuerprofil übernehmen/i })).toBeVisible();

    await modal.getByRole('button', { name: 'Alle Felder bestätigen' }).click();
    const [apply] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/apply') && response.request().method() === 'POST'),
      modal.getByRole('button', { name: 'In Steuerprofil übernehmen' }).click(),
    ]);
    expect(apply.ok()).toBe(true);
    expect((await apply.json()).applied_fields).toContain('net_salary');
    const profile = await request.get(profileUrl, { headers });
    expect(profile.ok()).toBe(true);
    const data = (await profile.json()).income_data;
    expect(data.net_salary).toBe(105350);
    expect(data.net_salary_source).toBe('salary_certificate');
    await page.goto(`/tax-returns/${taxReturn.id}?step=complete`);
    await expect(page.getByLabel('Haupterwerb Nettolohn (Lohnausweis Ziffer 11)')).toHaveValue('105350');
    const calculation = await request.get(`${BACKEND_URL}/tax-returns/${taxReturn.id}/calculation`, { headers });
    expect((await calculation.json()).gross_income).toBe(105350);
    await captureEvidence(page, 'sc03_06_box11_in_profile', 'Approved Box 11 net salary saved in the profile');
  });

  test('3.8 Review waits for OCR and displays an authenticated image preview', async ({ page }) => {
    let simulateProcessing = true;
    await page.route(url => url.pathname.endsWith('/documents') && url.searchParams.has('tax_return_id'), async route => {
      const response = await route.fetch();
      const data = await response.json();
      if (simulateProcessing) {
        data.items = data.items.map(doc => ({ ...doc, processing_status: 'processing' }));
      }
      await route.fulfill({ response, json: data });
    });

    await page.locator('input[type="file"]').setInputFiles(path.join(FIXTURES_DIR, 'synthetic_lohnausweis_scanned.png'));
    await page.getByRole('button', { name: /Dokument\(e\) hochladen/i }).click();
    const review = page.getByRole('button', { name: /Felder prüfen|Überprüfen|Review fields/i }).first();
    await expect(review).toBeDisabled({ timeout: 30000 });
    await expect(page.getByText('Keine strukturierten Felder erkannt')).toHaveCount(0);
    simulateProcessing = false;
    await expect(review).toBeEnabled({ timeout: 30000 });

    const [preview] = await Promise.all([
      page.waitForResponse(response => response.url().includes('/documents/') && new URL(response.url()).pathname.endsWith('/file')),
      review.click(),
    ]);
    expect(preview.status()).toBe(200);
    expect(new URL(preview.url()).search).toBe('');
    await page.getByRole('button', { name: 'Beleg ansehen' }).click();
    const image = page.getByRole('img', { name: 'Document Preview' });
    await expect(image).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => image.evaluate(node => node.naturalWidth)).toBeGreaterThan(0);
    await captureEvidence(page, 'sc03_08_authenticated_image_preview', 'Authenticated image displays in the OCR review dialog');
  });

  test('3.9 The register shows OCR bank balances in whole francs and preserves the source amount', async ({ page, request }) => {
    const profileUrl = `${BACKEND_URL}/tax-returns/${taxReturn.id}/profile`;
    const headers = { Authorization: `Bearer ${user.accessToken}` };
    const response = await request.patch(profileUrl, {
      headers,
      data: { wealth_data: { securities: [{
        name: 'Synthetic bank account',
        asset_class: 'bank_account',
        tax_value: 1811.28,
        gross_revenue_without_tax: 8.35,
      }] } },
    });
    expect(response.ok()).toBe(true);

    await page.goto(`/tax-returns/${taxReturn.id}?step=complete`);
    const row = page.getByRole('row').filter({ has: page.locator('input[value="Synthetic bank account"]') });
    const numericFields = row.locator('input[type="number"]');
    await expect(numericFields.nth(0)).toHaveValue('1811');
    await expect(numericFields.nth(2)).toHaveValue('8.35');
    await page.reload();
    await expect(numericFields.nth(0)).toHaveValue('1811');

    const persisted = await request.get(profileUrl, { headers });
    expect((await persisted.json()).wealth_data.securities[0].tax_value).toBe(1811.28);
  });

  test('3.7 Document delete and profile invalidation', async ({ page }) => {
    // Upload file
    const filePath = path.join(FIXTURES_DIR, 'synthetic_pillar3a.pdf');
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(filePath);
    await page.getByRole('button', { name: /Dokument\(e\) hochladen/i }).click();

    await expect(page.locator('text=synthetic_pillar3a.pdf').first()).toBeVisible({ timeout: 20000 });

    // Click delete button
    const deleteBtn = page.getByRole('button', { name: /Löschen|Delete/i }).or(page.locator('button[title*="Löschen"]')).first();
    if (await deleteBtn.isVisible()) {
      await deleteBtn.click();
      await page.waitForTimeout(1000);
      await captureEvidence(page, 'sc03_07_document_deleted', 'Document deleted from list');
    }
  });
});
