import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-27T06:30:00.000Z'));
  await page.goto('/');
});

for (const width of [320, 360, 390, 430]) {
  test(`FND-04/06/07/15: due list fits ${width}px and exposes all eight identities`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const cards = page.locator('button[data-beneficiary-id]');
    await expect(cards).toHaveCount(8);
    await expect(cards.filter({ hasText: 'सुनीता देवी' })).toHaveCount(2);
    await expect(page.locator('[data-beneficiary-id="P01"]')).toContainText('रमेश');
    await expect(page.locator('[data-beneficiary-id="P01"]')).toContainText('12');
    await expect(page.locator('[data-beneficiary-id="P05"]')).toContainText('महेश');
    await expect(page.locator('[data-beneficiary-id="P05"]')).toContainText('27');
    for (const stage of [1, 2, 3, 4]) {
      expect(await cards.filter({ hasText: `ANC-${stage}` }).count()).toBeGreaterThan(0);
    }
    const measurements = await page.evaluate(() => ({
      viewport: window.innerWidth,
      page: document.documentElement.scrollWidth,
      controls: [...document.querySelectorAll('button')].map((button) => {
        const rect = button.getBoundingClientRect();
        return { text: button.textContent, width: rect.width, height: rect.height };
      }),
      primaryFont: getComputedStyle(document.body).fontSize,
    }));
    expect(measurements.page).toBeLessThanOrEqual(measurements.viewport);
    expect(Number.parseFloat(measurements.primaryFont)).toBeGreaterThanOrEqual(18);
    for (const control of measurements.controls) {
      expect(control.width, `${control.text} touch width`).toBeGreaterThanOrEqual(56);
      expect(control.height, `${control.text} touch height`).toBeGreaterThanOrEqual(56);
    }
    await page.screenshot({ path: testInfo.outputPath(`today-${width}.png`), fullPage: true });
  });
}

test('FND-08/11/18/21: patient selection and consent never request the microphone', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const attempts = { recognition: 0, microphone: 0 };
    Object.assign(window, { __foundationMicAttempts: attempts });
    const recognition = class {
      constructor() { attempts.recognition += 1; }
      start() { attempts.microphone += 1; }
    };
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: recognition });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: recognition });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => { attempts.microphone += 1; return Promise.reject(new Error('Unexpected microphone request')); } },
    });
  });
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await expect(page.getByText('रिकॉर्डिंग आपकी अनुमति से होगी।')).toBeVisible();
  await expect(page.getByText('ऑनलाइन पहचान के लिए आवाज़ सेवा को भेजी जा सकती है।')).toBeVisible();
  await expect(page.getByText('ऐप आवाज़ सेव नहीं करता।', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('consent.png'), fullPage: true });
  await page.getByRole('button', { name: 'अनुमति दें', exact: true }).click();
  const draft = page.getByTestId('working-draft');
  await expect(draft).toHaveAttribute('data-beneficiary-id', 'P01');
  await expect(draft).toHaveAttribute('data-visit-id', /\S+/);
  await expect(draft).toContainText('रमेश');
  // Phase 4: the mic may now be offered, but consent alone must never start recognition or the microphone.
  await expect(page.getByRole('button', { name: /बोलना शुरू करें/ })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, '__foundationMicAttempts'))).toEqual({ recognition: 0, microphone: 0 });
  await page.screenshot({ path: testInfo.outputPath('capture-foundation.png'), fullPage: true });
});

test('FND-09/10: resume preserves the first Sunita; discard starts the second with a fresh draft', async ({ page }, testInfo) => {
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await page.getByRole('button', { name: 'लिखकर भरें', exact: true }).click();
  const firstId = await page.getByTestId('working-draft').getAttribute('data-visit-id');
  await page.getByRole('textbox').fill('P01 only: BP 130 by 90');
  await page.getByRole('button', { name: /वापस/ }).click();
  await page.locator('button[data-beneficiary-id="P05"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('draft-switch.png'), fullPage: true });
  await page.getByRole('button', { name: 'पुराना ड्राफ्ट जारी रखें', exact: true }).click();
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-visit-id', firstId!);
  await expect(page.getByRole('textbox')).toHaveValue('P01 only: BP 130 by 90');
  await page.getByRole('button', { name: /वापस/ }).click();
  await page.locator('button[data-beneficiary-id="P05"]').click();
  await page.getByRole('button', { name: 'ड्राफ्ट हटाकर बदलें', exact: true }).click();
  await page.getByRole('button', { name: 'लिखकर भरें', exact: true }).click();
  const draft = page.getByTestId('working-draft');
  await expect(draft).toHaveAttribute('data-beneficiary-id', 'P05');
  expect(await draft.getAttribute('data-visit-id')).not.toBe(firstId);
  await expect(draft).toContainText('महेश');
  await expect(page.getByRole('textbox')).toHaveValue('');
});

test('FND-16/19/21: navigation, real network, simulation, and ANM role remain distinct', async ({ page, context }, testInfo) => {
  await page.getByRole('button', { name: /मुलाक़ातें/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('मुलाक़ातें');
  await page.getByRole('button', { name: /दावा/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('दावा');
  await page.getByRole('button', { name: /सेटिंग्स/ }).click();
  const offline = page.getByRole('switch', { name: /ऑफ़लाइन डेमो/ });
  await expect(offline).toHaveAttribute('aria-checked', 'false');
  await offline.click();
  await expect(offline).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('actual-network')).toContainText('ऑनलाइन');
  await context.setOffline(true);
  await expect(page.getByTestId('actual-network')).toContainText('ऑफ़लाइन');
  await expect(offline).toHaveAttribute('aria-checked', 'true');
  await context.setOffline(false);
  await expect(page.getByTestId('actual-network')).toContainText('ऑनलाइन');
  await page.screenshot({ path: testInfo.outputPath('settings.png'), fullPage: true });
  await page.getByRole('button', { name: /ANM डेमो/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('ANM');
  await page.getByRole('button', { name: 'ASHA मोड पर लौटें', exact: true }).click();
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
});

test('FND-12: unavailable recognition has a truthful foundation state', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
  });
  await page.reload();
  await page.getByRole('button', { name: /सेटिंग्स/ }).click();
  await expect(page.getByTestId('speech-capability')).toContainText('उपलब्ध नहीं');
});
