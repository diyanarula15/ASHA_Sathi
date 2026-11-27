/**
 * Agent D (independent QA) browser journeys for Phase 4 live voice.
 * Only the browser SpeechRecognition constructor and speechSynthesis are faked. The app, parser,
 * controller and confirmation engine run for real. Tests named "DEFECT: [Sx] ..." are expected to fail.
 */
import { expect, test, type Page } from '@playwright/test';

type SttVariant = 'ok' | 'denied' | 'absent';

type SttHook = {
  instances: unknown[];
  emit(text: string, isFinal: boolean): void;
  soundStart(): void;
  soundEnd(): void;
  end(): void;
  late(index: number, text: string, isFinal: boolean): void;
};

const PRIMARY = 'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
const BP_ONLY = 'BP 130 by 90, ek hafte baad follow-up.';

/**
 * Installs the fakes before the app loads. window.__stt drives the most recent recognition run.
 * Each run keeps its own result list, the way a browser does, and a run's end is explicit.
 */
async function installVoiceFakes(page: Page, variant: SttVariant = 'ok') {
  await page.addInitScript((mode: SttVariant) => {
    class StubUtterance {
      text: string; lang = ''; voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    const voices = [{ lang: 'hi-IN', name: 'Stub Hindi', voiceURI: 'stub-hi' }];
    // speechSynthesis: an utterance ends immediately and never answers a question by itself.
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => voices,
        speak: (utterance: StubUtterance) => { setTimeout(() => utterance.onend?.(), 0); },
        cancel: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: StubUtterance });

    if (mode === 'absent') {
      Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
      Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
      return;
    }

    type Handler = ((event?: unknown) => void) | null;
    type Result = { text: string; isFinal: boolean };
    const instances: FakeRecognition[] = [];

    class FakeRecognition {
      lang = ''; interimResults = false; continuous = false; maxAlternatives = 1;
      onstart: Handler = null; onaudiostart: Handler = null; onsoundstart: Handler = null;
      onspeechstart: Handler = null; onspeechend: Handler = null; onsoundend: Handler = null;
      onaudioend: Handler = null; onnomatch: Handler = null;
      onresult: Handler = null; onerror: Handler = null; onend: Handler = null;
      started = false; ended = false;
      results: Result[] = [];
      pending = 0;
      saved: { onresult: Handler; onerror: Handler; onend: Handler } = { onresult: null, onerror: null, onend: null };

      constructor() { instances.push(this); }

      start() {
        this.started = true;
        this.saved = { onresult: this.onresult, onerror: this.onerror, onend: this.onend };
        if (mode === 'denied') {
          setTimeout(() => { this.onerror?.({ error: 'not-allowed' }); this.onend?.(); }, 0);
          return;
        }
        setTimeout(() => { if (this.started && !this.ended) { this.onstart?.(); this.onaudiostart?.(); } }, 0);
      }
      stop() {
        // A browser delivers its last results and then ends shortly after stop().
        setTimeout(() => { if (!this.ended) { this.ended = true; this.onend?.(); } }, 30);
      }
      abort() { this.ended = true; }

      emit(text: string, isFinal: boolean) {
        this.results[this.pending] = { text, isFinal };
        const event = {
          resultIndex: this.pending,
          results: this.results.map((item) => Object.assign([{ transcript: item.text }], { isFinal: item.isFinal })),
        };
        if (isFinal) this.pending += 1;
        this.onresult?.(event);
      }
    }

    // Chromium exposes its own SpeechRecognition; replace both names so only the fake can run.
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, writable: true, value: FakeRecognition });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, writable: true, value: FakeRecognition });
    const hook = {
      instances,
      emit(text: string, isFinal: boolean) { instances.at(-1)?.emit(text, isFinal); },
      soundStart() { instances.at(-1)?.onsoundstart?.(); },
      soundEnd() { instances.at(-1)?.onsoundend?.(); },
      end() {
        const last = instances.at(-1);
        if (last && !last.ended) { last.ended = true; last.onend?.(); }
      },
      /** A late browser event for an earlier run, delivered through the handler that run still holds. */
      late(index: number, text: string, isFinal: boolean) {
        const run = instances[index];
        if (!run) return;
        run.saved.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
      },
    };
    Object.defineProperty(window, '__stt', { configurable: true, value: hook });
  }, variant);
}

const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const card = (page: Page, label: string) => page.locator('section.field-card', { has: page.getByRole('heading', { level: 2, name: label, exact: true }) });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });

const stt = {
  emit: (page: Page, text: string, isFinal = true) => page.evaluate(([t, f]) => {
    (window as unknown as { __stt: SttHook }).__stt.emit(t, f);
  }, [text, isFinal] as const),
  soundStart: (page: Page) => page.evaluate(() => (window as unknown as { __stt: SttHook }).__stt.soundStart()),
  end: (page: Page) => page.evaluate(() => (window as unknown as { __stt: SttHook }).__stt.end()),
  late: (page: Page, index: number, text: string, isFinal = true) => page.evaluate(([i, t, f]) => {
    (window as unknown as { __stt: SttHook }).__stt.late(i, t, f);
  }, [index, text, isFinal] as const),
  instances: (page: Page) => page.evaluate(() => (window as unknown as { __stt: SttHook }).__stt.instances.length),
};

async function allowConsent(page: Page, beneficiaryId = 'P01') {
  await page.locator(`button[data-beneficiary-id="${beneficiaryId}"]`).click();
  await button(page, 'अनुमति दें').click();
}

async function listeningNow(page: Page) {
  await expect(page.locator('.mic-control-status')).toHaveText('रिकॉर्डिंग चल रही है');
}

/** Taps a voice control, speaks one final utterance, then taps stop. */
async function speakAndStop(page: Page, micName: string, text: string) {
  await button(page, micName).click();
  await listeningNow(page);
  await stt.emit(page, text, true);
  await button(page, 'रोकें').click();
}

async function answerYes(page: Page) {
  const yes = button(page, 'हाँ, सही है');
  await expect(yes).toBeEnabled();
  await yes.click();
}

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(widths.scroll, 'document scrollWidth must not exceed clientWidth').toBeLessThanOrEqual(widths.client);
}

async function expectMinSize(locator: ReturnType<Page['getByRole']>, minimum: number, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box?.height ?? 0, `${label} height`).toBeGreaterThanOrEqual(minimum);
  expect(box?.width ?? 0, `${label} width`).toBeGreaterThanOrEqual(minimum);
}

test.describe('Phase 4 live browser voice (independent QA)', () => {
  test('A: voice-first P01 visit: spoken haan for BP, months and date, then a session-only receipt', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await speakAndStop(page, 'बोलना शुरू करें', PRIMARY);

    await expect(h1(page, 'निकाली गई जानकारी')).toBeVisible();
    await expect(card(page, 'ब्लड प्रेशर').getByText('130 / 90', { exact: true })).toBeVisible();
    await button(page, 'जानकारी की पुष्टि करें').click();

    for (const heading of ['ब्लड प्रेशर', 'गर्भावस्था', 'अगली मुलाक़ात']) {
      await expect(h1(page, heading)).toBeVisible();
      await expect(page.getByTestId('confirmation-readback')).toBeVisible();
      await speakAndStop(page, 'बोलकर जवाब दें', 'haan');
    }

    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeVisible();
    // Control: a 130/90 record is flagged for ANM review before the BP is corrected.
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित').first()).toBeVisible();
    for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      await checkbox(page, name).check();
    }
    await button(page, 'पुष्टि करके सेव करें').click();
    await expect(h1(page, 'मुलाक़ात सेव हो गई।')).toBeVisible();
  });

  test('B: natural pauses: two browser runs are joined once into one transcript', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    await stt.emit(page, 'Saat mahine', true);
    await expect(page.getByTestId('mic-transcript')).toContainText('Saat mahine');
    await stt.end(page); // the browser ends at a pause while the session is still active
    await expect.poll(() => stt.instances(page)).toBe(2);
    await listeningNow(page);
    await stt.emit(page, 'BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.', true);
    await expect(page.getByTestId('mic-transcript')).toHaveText(/^Saat mahine BP 130 by 90, pairon/);
    await button(page, 'रोकें').click();
    await expect(h1(page, 'निकाली गई जानकारी')).toBeVisible();
    await expect(card(page, 'गर्भावस्था').getByText('7 महीने', { exact: true })).toBeVisible();
    await expect(card(page, 'ब्लड प्रेशर').getByText('130 / 90', { exact: true })).toBeVisible();
  });

  test('C: a missing months value is answered by voice after BP and follow-up are confirmed', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await speakAndStop(page, 'बोलना शुरू करें', BP_ONLY);
    await button(page, 'जानकारी की पुष्टि करें').click();
    await answerYes(page); // BP
    await answerYes(page); // follow-up
    await expect(h1(page, 'गर्भ कितने महीने का है?')).toBeVisible();
    await speakAndStop(page, 'बोलकर बताइए', 'Saat mahine');
    await expect(h1(page, 'गर्भावस्था')).toBeVisible();
    await expect(page.locator('.confirmation-value')).toHaveText('7');
    await answerYes(page);
    await expect(button(page, 'आगे बढ़ें — अंतिम जाँच')).toBeVisible();
  });

  test('D: "BP 13 by 90" fails the voice correction, falls to the keypad, and reads back the keypad value', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await speakAndStop(page, 'बोलना शुरू करें', BP_ONLY);
    await button(page, 'जानकारी की पुष्टि करें').click();
    await expect(h1(page, 'ब्लड प्रेशर')).toBeVisible();
    await button(page, 'नहीं, बदलें').click();
    await expect(h1(page, 'BP दोबारा बोलिए।')).toBeVisible();
    await speakAndStop(page, 'बोलकर बताइए', 'BP 13 by 90');
    await expect(page.getByRole('group', { name: 'बड़े अंकों का कीपैड', exact: true })).toBeVisible();

    const keypad = page.getByRole('group', { name: 'बड़े अंकों का कीपैड', exact: true });
    for (const digit of ['1', '3', '0']) await keypad.getByRole('button', { name: digit, exact: true }).click();
    await button(page, 'अगला').click();
    for (const digit of ['9', '0']) await keypad.getByRole('button', { name: digit, exact: true }).click();
    await button(page, 'अंकों की जाँच करें').click();

    await expect(h1(page, 'ब्लड प्रेशर')).toBeVisible();
    await expect(page.getByTestId('confirmation-readback')).toContainText('एक सौ तीस बाय नब्बे');
  });

  test('E: "nahin", then 120/80 by voice, then "haan" removes the BP review flag', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await speakAndStop(page, 'बोलना शुरू करें', PRIMARY);
    await button(page, 'जानकारी की पुष्टि करें').click();
    await expect(h1(page, 'ब्लड प्रेशर')).toBeVisible();
    await speakAndStop(page, 'बोलकर जवाब दें', 'nahin');
    await expect(h1(page, 'BP दोबारा बोलिए।')).toBeVisible();
    await speakAndStop(page, 'बोलकर बताइए', 'BP 120 by 80');
    await expect(h1(page, 'ब्लड प्रेशर')).toBeVisible();
    await expect(page.getByTestId('confirmation-readback')).toContainText('एक सौ बीस बाय अस्सी');
    await speakAndStop(page, 'बोलकर जवाब दें', 'haan');
    await answerYes(page); // months
    await answerYes(page); // follow-up
    await button(page, 'आगे बढ़ें — अंतिम जाँच').click();
    await expect(h1(page, 'अंतिम जाँच')).toBeVisible();
    await expect(page.getByText('ANM की समीक्षा के लिए चिह्नित')).toHaveCount(0);
  });

  test('F: microphone not allowed gives one clear message; typed or sample still completes; no second permission request', async ({ page }) => {
    await installVoiceFakes(page, 'denied');
    await page.goto('/');
    await allowConsent(page);
    await button(page, 'बोलना शुरू करें').click();
    await expect(page.locator('.mic-control-status')).toHaveText('माइक की अनुमति नहीं मिली। लिखकर भरें।');
    await expect(page.locator('.mic-control-reason')).toHaveText('माइक की अनुमति नहीं मिली। लिखकर भरें।');
    await expect(button(page, 'बोलना शुरू करें')).toBeDisabled();
    expect(await stt.instances(page)).toBe(1);
    await button(page, 'नमूना चलाएँ').click();
    await expect(h1(page, 'निकाली गई जानकारी')).toBeVisible();
    expect(await stt.instances(page)).toBe(1);
  });

  test('FIXED (D1): G: going offline during a recording stops it and keeps the heard text for typed recovery', async ({ page, context }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    await stt.emit(page, 'Saat mahine', false);
    await context.setOffline(true);
    await expect(button(page, 'रोकें')).toHaveCount(0);
    await expect(page.getByText('इंटरनेट नहीं है। आवाज़ पहचान बंद है; लिखकर भरें।')).toBeVisible();
    // The heard text is still offered for typed recovery after the connection drops.
    await expect(page.locator('.mic-control-recovered-text')).toHaveText('Saat mahine');
  });

  // WAIVED by lead (D2): docs/02_APP_FLOW.md §1 hides navigation/settings during an active capture, so the
  // simulated-offline toggle is intentionally unreachable mid-recording. Actual offline is covered by journey G
  // and simulated-offline refusal by the unit test (P4-29). Kept, not deleted, so the decision stays visible.
  test.skip('WAIVED (D2): [S2] simulated offline can be switched on while a recording is open (I26 simulated offline)', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    // Expected: the Settings control that holds the simulated offline toggle is reachable during capture.
    await expect(page.getByRole('button', { name: 'सेटिंग्स', exact: true })).toBeVisible();
  });

  test('H: a P01 recording discarded, switch to P05, late P01 event leaves P05 untouched', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    await stt.emit(page, 'BP 150 by 100', false);
    await page.locator('button.workflow-discard').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'ड्राफ्ट छोड़ें', exact: true }).click();
    await page.locator('button[data-beneficiary-id="P05"]').click();
    await expect(page.getByText('महेश')).toBeVisible();
    await stt.late(page, 0, 'BP 150 by 100', true);
    await page.waitForTimeout(300);
    await expect(page.getByText('150 / 100', { exact: true })).toHaveCount(0);
    await expect(h1(page, 'निकाली गई जानकारी')).toHaveCount(0);
    await expect(button(page, 'बोलना शुरू करें')).toBeEnabled();
    await expect(page.locator('.mic-control-status')).toHaveText('');
  });

  test('I24: with no SpeechRecognition API the mic is unavailable and sample completes a visit', async ({ page }) => {
    await installVoiceFakes(page, 'absent');
    await page.goto('/');
    await allowConsent(page);
    await expect(page.getByText('इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ।')).toBeVisible();
    await expect(button(page, 'बोलना शुरू करें')).toBeDisabled();
    await button(page, 'नमूना चलाएँ').click();
    await expect(h1(page, 'निकाली गई जानकारी')).toBeVisible();
  });

  test('N: no recording starts without a tap, and the sound chip shows only after a sound event', async ({ page }) => {
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await page.waitForTimeout(1_500);
    expect(await stt.instances(page)).toBe(0);
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    await expect(page.getByText('आवाज़ आ रही है')).toHaveCount(0);
    await expect(page.getByText('आवाज़ नहीं आ रही')).toHaveCount(0);
    await stt.soundStart(page);
    await expect(page.getByText('आवाज़ आ रही है')).toBeVisible();
  });

  test('K: while listening the elapsed time advances, controls are at least 56px, and nothing overflows at 320-430px', async ({ page }) => {
    await installVoiceFakes(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await allowConsent(page);
    await expectMinSize(page.locator('button.mic-control-button').first(), 56, 'microphone');
    await button(page, 'बोलना शुरू करें').click();
    await listeningNow(page);
    await stt.emit(page, 'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.', false);
    const elapsed = page.locator('.mic-control-elapsed');
    const first = await elapsed.textContent();
    await page.waitForTimeout(2_200);
    expect(await elapsed.textContent()).not.toBe(first);
    await expectMinSize(page.locator('button.mic-control-button--stop'), 56, 'stop button');
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalOverflow(page);
    }
  });

  // Phase 5 persists the working draft (incl. transcript and evidence) for recovery, inside the app's own key only.
  // Audio, IndexedDB, other keys and the console must stay free of it.
  test('M: no audio is persisted; transcript text exists only in the app-owned draft key, never IndexedDB or the console', async ({ page }) => {
    const logs: string[] = [];
    page.on('console', (message) => logs.push(message.text()));
    await installVoiceFakes(page);
    await page.goto('/');
    await allowConsent(page);
    await speakAndStop(page, 'बोलना शुरू करें', PRIMARY);
    await expect(h1(page, 'निकाली गई जानकारी')).toBeVisible();
    const persisted = await page.evaluate(async () => {
      const others = Object.keys(localStorage).filter((key) => key !== 'asha-sathi:v1');
      const stores = others.map((key) => localStorage.getItem(key) ?? '').join('') + JSON.stringify({ ...sessionStorage });
      const own = localStorage.getItem('asha-sathi:v1') ?? '';
      const databases = indexedDB.databases ? await indexedDB.databases() : [];
      return { stores, own, databases: databases.length };
    });
    expect(persisted.stores).not.toContain('Saat mahine');
    expect(persisted.own).not.toMatch(/audio|blob|data:audio|webm|wav/i);
    expect(persisted.databases).toBe(0);
    expect(logs.join('\n')).not.toContain('Saat mahine');
  });
});
