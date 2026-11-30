import { expect, test, type Page } from '@playwright/test';

async function assertAccessibleLayout(page: Page) {
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    controls: Array.from(document.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>('button, textarea'))
      .filter((element) => element.getBoundingClientRect().width > 0)
      .map((element) => {
        const box = element.getBoundingClientRect();
        return { text: element.textContent?.trim().slice(0, 60), width: box.width, height: box.height };
      }),
  }));
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewport);
  for (const control of layout.controls) {
    expect(control.width, `${control.text} target width`).toBeGreaterThanOrEqual(56);
    expect(control.height, `${control.text} target height`).toBeGreaterThanOrEqual(56);
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-27T04:30:00.000Z'));
  await page.goto('/');
});

test('Independent QA: switch dialog traps focus, Escape/cancel preserve draft and restore trigger focus', async ({ page }, testInfo) => {
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await page.getByRole('button', { name: 'लिखकर भरें', exact: true }).click();
  await page.getByRole('textbox').fill('P01 only: Sunita Mahesh cannot change identity.');
  const draftId = await page.getByTestId('working-draft').getAttribute('data-visit-id');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.getByRole('button', { name: /वापस/ }).click();
  const trigger = page.locator('button[data-beneficiary-id="P05"]');
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('qa-modal-390.png') });
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  for (let press = 0; press < 6; press += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('button', { name: 'यहीं रहें', exact: true }).click();
  await expect(trigger).toBeFocused();
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-visit-id', draftId!);
  await expect(page.getByRole('textbox')).toHaveValue('P01 only: Sunita Mahesh cannot change identity.');
});

for (const width of [320, 360, 390, 430]) {
  test(`Independent QA: consent/capture/settings/ANM fit ${width}px with usable controls`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('button[data-beneficiary-id="P05"]').click();
    await assertAccessibleLayout(page);
    await page.getByRole('button', { name: 'लिखकर भरें', exact: true }).click();
    await expect(page.getByTestId('working-draft')).toContainText('सुनीता देवी');
    await expect(page.getByTestId('working-draft')).toContainText('महेश');
    await page.getByRole('textbox').fill('कृत्रिम नमूना '.repeat(40));
    await page.getByRole('textbox').scrollIntoViewIfNeeded();
    await assertAccessibleLayout(page);
    await page.screenshot({ path: testInfo.outputPath(`qa-capture-${width}.png`) });
    await expect(page.getByTestId('working-draft').locator(':scope > .patient-header')).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: /वापस/ }).click();
    await page.locator('button[data-beneficiary-id="P01"]').click();
    await assertAccessibleLayout(page);
    await page.getByRole('button', { name: 'यहीं रहें', exact: true }).click();
    await page.getByRole('button', { name: /सेटिंग्स/ }).click();
    await assertAccessibleLayout(page);
    await page.getByRole('button', { name: /ANM डेमो/ }).click();
    await assertAccessibleLayout(page);
    await expect(page.getByRole('button', { name: 'ASHA मोड पर लौटें', exact: true })).toBeVisible();
  });
}

function luminance(hex: string): number {
  const rgb = hex.replace('#', '').match(/.{2}/g)?.map((part) => Number.parseInt(part, 16) / 255);
  if (!rgb || rgb.length !== 3) throw new Error(`Unexpected color ${hex}`);
  const linear = rgb.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrast(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

test('Independent QA: approved text/control/focus color pairs meet contrast fundamentals', async ({ page }) => {
  const palette = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const names = ['canvas', 'surface', 'primary', 'primary-pressed', 'primary-soft', 'ink', 'muted', 'border', 'control-border', 'coral', 'coral-soft', 'amber', 'amber-soft', 'focus'];
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(`--color-${name}`).trim().toUpperCase()]));
  });
  // Approved "soft black + buttercream, cobalt accent" palette (Phase 7 redesign).
  expect(palette).toEqual({
    canvas: '#F7EFDA', surface: '#FFFAEE', primary: '#1F1D1A', 'primary-pressed': '#3A3631',
    'primary-soft': '#E9DEC3', ink: '#1F1D1A', muted: '#5C5548', border: '#E4D7BB',
    'control-border': '#857B6A', coral: '#A3301D', 'coral-soft': '#F6DCD2',
    amber: '#744605', 'amber-soft': '#F1D9A6', focus: '#2F4BE8',
  });
  for (const [foreground, background] of [
    ['ink', 'canvas'], ['muted', 'canvas'], ['muted', 'surface'], ['surface', 'primary'],
    ['surface', 'primary-pressed'], ['primary', 'primary-soft'], ['ink', 'coral-soft'], ['amber', 'amber-soft'],
  ]) {
    expect(contrast(palette[foreground!]!, palette[background!]!), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
  }
  // The exact coral/soft pair is 4.37:1: use it for icons/large text, ink for body text.
  expect(contrast(palette.coral!, palette['coral-soft']!)).toBeGreaterThanOrEqual(3);
  expect(contrast(palette['control-border']!, palette.surface!)).toBeGreaterThanOrEqual(3);
  expect(contrast(palette.focus!, palette.canvas!)).toBeGreaterThanOrEqual(3);
});
