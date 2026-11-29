import { expect, test } from '@playwright/test';

test.use({ reducedMotion: 'reduce', viewport: { width: 320, height: 844 } });

test('language stays one tap away on Today and during a draft', async ({ page }) => {
  await page.goto('/');
  const language = page.getByRole('button', { name: 'English में देखें' });
  await expect(language).toBeVisible();
  const box = await language.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  await language.click();
  await expect(page.getByRole('heading', { name: "Today's visits" })).toBeVisible();
  await page.getByRole('button', { name: 'हिन्दी में देखें (View in Hindi)' }).click();
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await page.getByRole('button', { name: 'लिखकर भरें', exact: true }).click();
  const input = page.getByLabel('मुलाक़ात का विवरण लिखें');
  await input.fill('BP 120 by 80');
  await page.getByRole('button', { name: 'English में देखें' }).click();
  await expect(page.getByLabel('Type the visit description')).toHaveValue('BP 120 by 80');
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('briefing details can be expanded without losing the due list', async ({ page }) => {
  await page.goto('/');
  const summary = page.getByText('सभी गिनती देखें', { exact: true });
  await expect(summary).toBeVisible();
  await summary.click();
  await expect(page.getByTestId('briefing-saved-today')).toBeVisible();
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
  await summary.click();
  await expect(page.getByTestId('briefing-saved-today')).not.toBeVisible();
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
});

test('claim and visit filters remain reachable and show active selections when closed', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'दावा', exact: true }).click();
  const claimFilters = page.locator('.claims-filters');
  await expect(claimFilters.locator('summary')).toContainText('सभी चरण');
  await claimFilters.locator('summary').click();
  await claimFilters.getByRole('button', { name: 'ANC-2', exact: true }).click();
  await claimFilters.locator('summary').click();
  await expect(claimFilters.locator('summary')).toContainText('ANC-2');
  await page.getByRole('button', { name: /मुलाक़ातें/ }).click();
  const filters = page.locator('details').filter({ has: page.locator('.history-filters') });
  await filters.locator('summary').click();
  await filters.getByRole('combobox', { name: 'मुलाक़ात की स्थिति' }).selectOption('flagged');
  await filters.locator('summary').click();
  await expect(filters.locator('summary')).toContainText('चिह्नित');
});

for (const width of [390, 430]) {
  test(`header language control fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const language = page.getByRole('button', { name: 'English में देखें' });
    await expect(language).toBeVisible();
    const box = await language.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole('button', { name: 'सेटिंग्स' }).click();
    await expect(page.getByRole('button', { name: 'English में देखें' })).toBeVisible();
  });
}
