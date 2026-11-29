import { expect, test, type Page } from '@playwright/test';

const TYPED_HIGH_BP = 'BP 150 by 100, sir dard.';
const TYPED_INVALID_BP = 'BP 13 by 90, saat mahine, ek hafte baad.';
const TYPED_FULL = 'Saat mahine, BP 150/100, sir dard hai, bleeding nahi hai, IFA aur TT de diya, ek hafte baad.';

/** Calendar dates are computed from the real browser clock, in IST, the same zone the app uses. */
function istToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function formatHi(isoDate: string): string {
  return new Intl.DateTimeFormat('hi-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
    .format(new Date(`${isoDate}T00:00:00+05:30`));
}

type SpeechMode = 'ends' | 'silent' | 'absent';

/** ends: Hindi voice exists and utterance end fires immediately; silent: voice exists, never ends; absent: no API. */
async function installSpeech(page: Page, mode: SpeechMode) {
  await page.addInitScript((variant: SpeechMode) => {
    if (variant === 'absent') {
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined });
      return;
    }
    class StubUtterance { text: string; lang = ''; voice: unknown = null; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(text: string) { this.text = text; } }
    const voices = [{ lang: 'hi-IN', name: 'Stub Hindi', voiceURI: 'stub-hi' }];
    const stub = {
      getVoices: () => voices,
      speak: (utterance: StubUtterance) => { if (variant === 'ends') setTimeout(() => utterance.onend?.(), 0); },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: stub });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: StubUtterance });
  }, mode);
}

const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const card = (page: Page, label: string) => page.locator('section.field-card', { has: page.getByRole('heading', { level: 2, name: label, exact: true }) });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** Phase 5 persists drafts and consent; a segment that needs a fresh visit clears only the app's own key. */
async function freshStart(page: Page) {
  await page.goto('/');
  await page.evaluate(() => localStorage.removeItem('asha-sathi:v1'));
  await page.goto('/');
}

async function allowConsent(page: Page) {
  await page.locator('button[data-beneficiary-id="P01"]').click();
  await button(page, 'अनुमति दें').click();
}

async function answerYes(page: Page) {
  const yes = button(page, 'हाँ, सही है');
  await expect(yes).toBeEnabled();
  await yes.click();
}

/** Canonical sample path up to final review; the speech stub never confirms anything. */
async function sampleToFinalReview(page: Page) {
  await allowConsent(page);
  await button(page, 'नमूना चलाएँ').click();
  await button(page, 'जानकारी की पुष्टि करें').click();
  for (let index = 0; index < 3; index += 1) await answerYes(page);
  await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
  await expect(h1(page, 'अंतिम जाँच')).toBeVisible();
}

async function tickAllAcknowledgements(page: Page) {
  for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
}

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(widths.scroll, 'document scrollWidth must not exceed clientWidth').toBeLessThanOrEqual(widths.client);
}

async function expectMinHeight(locator: ReturnType<Page['getByRole']>, minimum: number, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box?.height ?? 0, `${label} height`).toBeGreaterThanOrEqual(minimum);
}

test.describe('Phase 3 guided visit workflow', () => {
  for (const [answer, days] of [['पांच दिन', 5], ['पांच हफ्ते', 35]] as const) {
    test(`a follow-up answer of ${answer} resolves and requires confirmation`, async ({ page }) => {
      await installSpeech(page, 'absent');
      await page.goto('/');
      await allowConsent(page);
      await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill('BP 120 by 80, saat mahine');
      await button(page, 'जानकारी तैयार करें').click();
      await button(page, 'जानकारी की पुष्टि करें').click();
      await answerYes(page);
      await answerYes(page);
      await expect(h1(page, 'अगली मुलाक़ात कब है?')).toBeVisible();
      const visitDate = await page.evaluate(() => JSON.parse(localStorage.getItem('asha-sathi:v1')!).workingDraft.visit.visitDate as string);
      await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill(answer);
      await button(page, 'जानकारी जाँचें').click();
      await expect(h1(page, 'अगली मुलाक़ात')).toBeVisible();
      await expect(page.locator('.confirmation-value')).toHaveText(formatHi(addDays(visitDate, days)));
      await answerYes(page);
      await expect(button(page, 'आगे बढ़ें — अंतिम जाँच')).toBeVisible();
    });
  }

  test('A: canonical sample reaches a session-only receipt with TTS never confirming by itself', async ({ page }) => {
    await installSpeech(page, 'ends');
    await page.goto('/');
    const followUp = addDays(istToday(), 7);

    await page.locator('button[data-beneficiary-id="P01"]').click();
    await expect(page.getByText('रिकॉर्डिंग आपकी अनुमति से होगी।')).toBeVisible();
    await button(page, 'अनुमति दें').click();
    await button(page, 'नमूना चलाएँ').click();

    await expect(h1(page, 'निकाली गई जानकारी')).toBeFocused();
    await expect(card(page, 'ब्लड प्रेशर').getByText('130 / 90', { exact: true })).toBeVisible();
    await expect(card(page, 'गर्भावस्था').getByText('7 महीने', { exact: true })).toBeVisible();
    await expect(card(page, 'अगली मुलाक़ात').getByText(formatHi(followUp), { exact: true })).toBeVisible();
    await expect(page.locator('[data-finding-concept="swelling"][data-finding-status="present"]')).toBeVisible();
    await expect(page.locator('[data-finding-concept="IFA"][data-finding-status="present"]')).toBeVisible();

    await button(page, 'जानकारी की पुष्टि करें').click();
    await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
    await expect(page.getByTestId('confirmation-readback')).toContainText('एक सौ तीस बाय नब्बे');
    // The stub fires utterance end immediately; waiting must not confirm or advance.
    await page.waitForTimeout(1500);
    await expect(h1(page, 'ब्लड प्रेशर')).toBeVisible();
    await expect(page.getByTestId('confirmation-readback')).toBeVisible();
    await answerYes(page);

    await expect(h1(page, 'गर्भावस्था')).toBeFocused();
    await expect(page.locator('.confirmation-value')).toHaveText('7');
    await answerYes(page);

    await expect(h1(page, 'अगली मुलाक़ात')).toBeFocused();
    await expect(page.locator('.confirmation-value')).toHaveText(formatHi(followUp));
    await answerYes(page);

    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeFocused();
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toBeVisible();
    await expect(page.getByText('BP सीमा तक पहुँचा')).toBeVisible();

    await tickAllAcknowledgements(page);
    await button(page, 'पुष्टि करके सेव करें').click();
    // Phase 5: the production receipt is a durable local save; it must never claim ANM verification.
    await expect(h1(page, 'मुलाक़ात सेव हो गई।')).toBeFocused();
    await expect(page.getByText('फ़ोन में सेव', { exact: true })).toBeVisible();
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toBeVisible();

    const text = await page.locator('main').innerText();
    for (const claim of ['सत्यापित', 'ANM ने समीक्षा की', 'सफलतापूर्वक सेव']) {
      expect(text, `receipt must not claim "${claim}"`).not.toContain(claim);
    }
  });

  test('B: typed high BP with symptoms asks months and follow-up one at a time and reports both review reasons', async ({ page }) => {
    await installSpeech(page, 'silent');
    await page.goto('/');
    await allowConsent(page);
    await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill(TYPED_HIGH_BP);
    await button(page, 'जानकारी तैयार करें').click();
    await button(page, 'जानकारी की पुष्टि करें').click();

    await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
    await answerYes(page);

    await expect(h1(page, 'गर्भ कितने महीने का है?')).toBeFocused();
    await expect(h1(page, 'अगली मुलाक़ात कब है?')).toHaveCount(0);
    await expect(h1(page, 'अंतिम जाँच')).toHaveCount(0);
    await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill('सात महीने');
    await button(page, 'जानकारी जाँचें').click();
    await answerYes(page);

    await expect(h1(page, 'अगली मुलाक़ात कब है?')).toBeFocused();
    await expect(h1(page, 'अंतिम जाँच')).toHaveCount(0);
    await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill('एक हफ्ते बाद');
    await button(page, 'जानकारी जाँचें').click();
    await answerYes(page);

    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
    await page.locator('[data-finding-concept="headache"][data-finding-status="present"]').waitFor();
    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeFocused();
    await expect(page.getByText('BP सीमा तक पहुँचा')).toBeVisible();
    await expect(page.getByText('बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया')).toBeVisible();
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toHaveCount(2);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('C: invalid BP blocks, failed corrections reach the keypad, and keypad entry needs read-back', async ({ page }) => {
    await installSpeech(page, 'silent');
    await page.goto('/');
    await allowConsent(page);
    await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill(TYPED_INVALID_BP);
    await button(page, 'जानकारी तैयार करें').click();
    await expect(card(page, 'ब्लड प्रेशर').locator('[data-field-state="invalid"]')).toHaveCount(0);
    await expect(page.locator('section.field-card[data-field-state="invalid"]')).toHaveCount(1);
    await button(page, 'जानकारी की पुष्टि करें').click();

    // Months and follow-up are confirmed first; the invalid BP is asked last.
    await expect(h1(page, 'गर्भावस्था')).toBeFocused();
    await answerYes(page);
    await expect(h1(page, 'अगली मुलाक़ात')).toBeFocused();
    await answerYes(page);

    await expect(h1(page, 'BP दोबारा बोलिए।')).toBeFocused();
    await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill('13 by 90');
    await button(page, 'जानकारी जाँचें').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill('13 by 90');
    await button(page, 'जानकारी जाँचें').click();

    const keypad = page.getByRole('group', { name: 'बड़े अंकों का कीपैड' });
    await expect(keypad).toBeVisible();
    await expect(page.getByLabel('ऊपर वाला BP', { exact: true })).toBeVisible();
    await expect(page.getByLabel('नीचे वाला BP', { exact: true })).toBeVisible();
    await expectMinHeight(keypad.getByRole('button', { name: '5', exact: true }), 64, 'keypad digit');
    await expectMinHeight(button(page, 'अंकों की जाँच करें'), 56, 'keypad submit');

    for (const digit of ['1', '3', '0']) await keypad.getByRole('button', { name: digit, exact: true }).click();
    await button(page, 'अगला').click();
    for (const digit of ['9', '0']) await keypad.getByRole('button', { name: digit, exact: true }).click();
    await button(page, 'अंकों की जाँच करें').click();

    await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
    await expect(page.getByTestId('confirmation-readback')).toContainText('एक सौ तीस बाय नब्बे');
    await expect(h1(page, 'अंतिम जाँच')).toHaveCount(0);
    await answerYes(page);
    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
  });

  test('D: editing BP at final review clears the flag only after reconfirmation and blocks finalization in between', async ({ page }) => {
    await installSpeech(page, 'silent');
    await page.goto('/');
    await sampleToFinalReview(page);
    await tickAllAcknowledgements(page);
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toBeVisible();

    await page.getByRole('button', { name: 'ब्लड प्रेशर बदलें', exact: true }).click();
    await expect(h1(page, 'BP दोबारा बोलिए।')).toBeFocused();
    await expect(button(page, 'पुष्टि करके सेव करें')).toHaveCount(0);
    await page.getByLabel('सही जानकारी लिखें', { exact: true }).fill('120 by 80');
    await button(page, 'जानकारी जाँचें').click();
    await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
    await expect(button(page, 'पुष्टि करके सेव करें')).toHaveCount(0);
    await answerYes(page);

    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeFocused();
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toHaveCount(0);
    for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      await expect(page.getByRole('checkbox', { name, exact: true })).not.toBeChecked();
    }
    await expect(card(page, 'ब्लड प्रेशर').getByText('120 / 80', { exact: true })).toBeVisible();
  });

  test('E: switching to the other Sunita discards the first patient draft and shows no P01 values', async ({ page }) => {
    await installSpeech(page, 'silent');
    await page.goto('/');
    await allowConsent(page);
    await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill('P01 only: BP 130 by 90, saat mahine');
    await button(page, 'जानकारी तैयार करें').click();
    await expect(card(page, 'ब्लड प्रेशर').getByText('130 / 90', { exact: true })).toBeVisible();
    const firstVisit = await page.getByTestId('working-draft').getAttribute('data-visit-id');

    await page.getByRole('button', { name: /वापस/ }).click();
    await page.locator('button[data-beneficiary-id="P05"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await button(page, 'ड्राफ्ट हटाकर बदलें').click();

    const draft = page.getByTestId('working-draft');
    await expect(draft).toHaveAttribute('data-beneficiary-id', 'P05');
    await expect(draft).toContainText('महेश');
    expect(await draft.getAttribute('data-visit-id')).not.toBe(firstVisit);
    await expect(page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true })).toHaveValue('');
    await expect(page.getByText('130 / 90', { exact: true })).toHaveCount(0);
    await expect(page.getByText('P01 only')).toHaveCount(0);
  });

  test('F: negated bleeding, IFA absent and TT given are recorded as stated, with no bleeding flag', async ({ page }) => {
    await installSpeech(page, 'silent');
    await page.goto('/');
    await allowConsent(page);
    await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill(TYPED_FULL);
    await button(page, 'जानकारी तैयार करें').click();
    await button(page, 'जानकारी की पुष्टि करें').click();
    for (let index = 0; index < 3; index += 1) await answerYes(page);

    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
    await expect(page.locator('[data-finding-concept="headache"][data-finding-status="present"]')).toBeVisible();
    await expect(page.locator('[data-finding-concept="bleeding"][data-finding-status="absent"]')).toBeVisible();
    await expect(page.locator('[data-finding-concept="bleeding"][data-finding-status="present"]')).toHaveCount(0);
    await expect(page.locator('[data-finding-concept="IFA"][data-finding-status="present"]')).toBeVisible();
    await expect(page.locator('[data-finding-concept="TT"][data-finding-status="present"]')).toBeVisible();

    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeFocused();
    await expect(page.getByText('खून आना बताया गया')).toHaveCount(0);
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toHaveCount(2);
    await expect(page.getByText('बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया')).toBeVisible();
  });

  test('G: declined consent with no speech synthesis completes with written prompts and buttons only', async ({ page }) => {
    await installSpeech(page, 'absent');
    await page.goto('/');
    await page.locator('button[data-beneficiary-id="P01"]').click();
    await button(page, 'लिखकर भरें').click();
    await button(page, 'नमूना चलाएँ').click();
    await button(page, 'जानकारी की पुष्टि करें').click();

    await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
    await expect(page.getByText('आवाज़ उपलब्ध नहीं है। लिखी हुई जानकारी देखकर नीचे जवाब चुनें।')).toBeVisible();
    await expect(button(page, 'हाँ, सही है')).toBeVisible();
    await expect(button(page, 'नहीं, बदलें')).toBeVisible();
    await answerYes(page);
    await answerYes(page);
    await answerYes(page);
    await expect(h1(page, 'लक्षण और दवा की जाँच')).toBeVisible();
    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await tickAllAcknowledgements(page);
    await button(page, 'पुष्टि करके सेव करें').click();
    await expect(h1(page, 'मुलाक़ात सेव हो गई।')).toBeVisible();
  });
});

for (const width of [320, 360, 390, 430]) {
  test.describe(`Phase 3 responsive ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test(`${width}px: capture, keypad, confirmation and final review fit without horizontal scroll`, async ({ page }) => {
      await installSpeech(page, 'silent');
      await page.setViewportSize({ width, height: 844 });

      // Capture with patient identity visible.
      await freshStart(page);
      await allowConsent(page);
      await expect(page.locator('.patient-header strong').first()).toBeVisible();
      await expect(page.locator('.patient-header strong').first()).toHaveText('सुनीता देवी');
      await expect(h1(page, 'मुलाक़ात की जानकारी')).toBeFocused();
      await expectNoHorizontalOverflow(page);

      // Keypad via one-by-one manual entry.
      await button(page, 'एक-एक जानकारी भरें').click();
      await button(page, 'अंकों से भरें').click();
      await expect(page.getByRole('group', { name: 'बड़े अंकों का कीपैड' })).toBeVisible();
      await expect(h1(page, 'ब्लड प्रेशर')).toHaveCount(0);
      await expect(page.locator('.patient-header strong').first()).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectMinHeight(page.getByRole('group', { name: 'बड़े अंकों का कीपैड' }).getByRole('button', { name: '7', exact: true }), 64, 'keypad digit');

      // Confirmation after a fresh sample run.
      await freshStart(page);
      await allowConsent(page);
      await button(page, 'नमूना चलाएँ').click();
      await button(page, 'जानकारी की पुष्टि करें').click();
      await expect(h1(page, 'ब्लड प्रेशर')).toBeFocused();
      await expect(page.locator('.patient-header strong').first()).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectMinHeight(button(page, 'हाँ, सही है'), 56, 'Yes button');
      await expectMinHeight(button(page, 'नहीं, बदलें'), 56, 'No button');

      // Final review with finalize control.
      await freshStart(page);
      await sampleToFinalReview(page);
      await expect(page.locator('.patient-header strong').first()).toBeVisible();
      await expect(page.getByText('सुनीता देवी', { exact: true }).first()).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectMinHeight(button(page, 'पुष्टि करके सेव करें'), 56, 'finalize button');
    });
  });
}

test('FIXED (4): [S2] final save CTA is disabled while acknowledgements are missing (spec D07)', async ({ page }) => {
  await installSpeech(page, 'silent');
  await page.goto('/');
  await sampleToFinalReview(page);
  await expect(button(page, 'पुष्टि करके सेव करें')).toBeDisabled();
});
