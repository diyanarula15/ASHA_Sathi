import { expect, test, type Page } from '@playwright/test';

const KEY = 'asha-sathi:v1';
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const state = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), KEY);

async function boot(page: Page, fixture = false) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined });
  });
  await page.goto(fixture ? '/tests/e2e/fixtures/phase5.html' : '/');
  await expect(page.locator('[data-beneficiary-id]')).toHaveCount(8);
}
async function setOfflineDemo(page: Page, enabled: boolean) {
  await btn(page, 'सेटिंग्स').click();
  const toggle = page.getByRole('switch', { name: 'ऑफ़लाइन डेमो', exact: true });
  if (await toggle.getAttribute('aria-checked') !== String(enabled)) await toggle.click();
  await btn(page, 'वापस').click();
}
async function startSample(page: Page) {
  await page.locator('button[data-beneficiary-id="P01"]').click();
  if (await btn(page, 'अनुमति दें').isVisible()) await btn(page, 'अनुमति दें').click();
  await btn(page, 'नमूना चलाएँ').click();
}
async function confirmSample(page: Page) {
  await btn(page, 'जानकारी की पुष्टि करें').click();
  for (let index = 0; index < 3; index += 1) await btn(page, 'हाँ, सही है').click();
  await btn(page, 'आगे बढ़ें — अंतिम जाँच').click();
  for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
}
async function saveSample(page: Page) {
  await startSample(page);
  await confirmSample(page);
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect(page.getByRole('heading', { name: 'मुलाक़ात सेव हो गई।', exact: true })).toBeVisible();
}
async function history(page: Page) {
  await btn(page, 'आज की सूची पर जाएँ').click();
  // The nav button's accessible name is the Hindi label plus its English subtitle.
  await page.getByRole('button', { name: new RegExp('मुलाक़ातें') }).click();
}

test('P5 journey A/B: offline save survives reload and repeated online transitions sync exactly once', async ({ page }) => {
  await boot(page);
  await setOfflineDemo(page, true);
  await saveSample(page);
  let snapshot = await state(page);
  const saved = snapshot.savedVisits[0];
  expect(saved).toMatchObject({ beneficiaryId: 'P01', bp: { value: { systolic: 130, diastolic: 90 } }, monthsPregnant: { value: 7 },
    status: 'saved', syncStatus: 'queued', verificationStatus: 'not_submitted', flags: [{ code: 'BP_REVIEW' }] });
  expect(saved.symptoms.findings).toEqual(expect.arrayContaining([expect.objectContaining({ concept: 'swelling', status: 'present' })]));
  expect(saved.medicinesGiven.findings).toEqual(expect.arrayContaining([expect.objectContaining({ concept: 'IFA', status: 'present' })]));
  expect(Date.parse(`${saved.followUpDate.value}T00:00:00Z`) - Date.parse(`${saved.visitDate}T00:00:00Z`)).toBe(7 * 86_400_000);
  expect(snapshot.outbox).toHaveLength(1);
  expect(snapshot.remoteVisits).toHaveLength(0);
  await page.reload();
  await page.getByRole('button', { name: new RegExp('मुलाक़ातें') }).click();
  await expect(page.getByText('फ़ोन में सेव', { exact: true })).toBeVisible();
  expect((await state(page)).savedVisits[0].id).toBe(saved.id);
  await btn(page, 'विवरण देखें').click();
  await expect(page.getByText('130 / 90', { exact: true })).toBeVisible();
  await expect(page.locator('main input, main textarea, main select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /बदलें/ })).toHaveCount(0);
  await btn(page, 'मुलाक़ातों की सूची पर जाएँ').click();
  await btn(page, 'सेटिंग्स').click();
  await page.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }).click();
  await expect.poll(async () => (await state(page)).outbox.length).toBe(0);
  for (let index = 0; index < 4; index += 1) await page.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }).click();
  snapshot = await state(page);
  expect(snapshot.savedVisits).toHaveLength(1);
  expect(snapshot.remoteVisits).toHaveLength(1);
  expect(snapshot.savedVisits[0]).toMatchObject({ id: saved.id, syncStatus: 'synced', verificationStatus: 'pending', verifiedAt: null });
  await btn(page, 'वापस').click();
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
});

test('P5 journey C: interrupted confirmations recover same draft with no automatic speech', async ({ page }) => {
  await boot(page);
  await startSample(page);
  await btn(page, 'जानकारी की पुष्टि करें').click();
  await btn(page, 'हाँ, सही है').click();
  const before = (await state(page)).workingDraft.visit;
  expect(before.bp.state).toBe('confirmed');
  await page.reload();
  await page.getByRole('button', { name: /अधूरी मुलाक़ात जारी रखें/ }).click();
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-visit-id', before.id);
  // Phase 6 rule (p6-independent "cannot restore live consent on reload"): voice consent is asked again after a reload.
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-phase', 'consent_required');
  await btn(page, 'अनुमति दें').click();
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-phase', 'extracted');
  expect((await state(page)).workingDraft.visit.bp.state).toBe('confirmed');
  expect((await state(page)).outbox).toHaveLength(0);
  await confirmSample(page);
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect.poll(async () => (await state(page)).savedVisits.length).toBe(1);
  expect((await state(page)).savedVisits[0].id).toBe(before.id);
});

test('P5 journey D: failed final snapshot keeps review and draft, then retry saves once', async ({ page }) => {
  await boot(page);
  await setOfflineDemo(page, true);
  await startSample(page);
  await confirmSample(page);
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && JSON.parse(value).savedVisits.length) throw new DOMException('Injected quota failure', 'QuotaExceededError');
      return original.call(this, name, value);
    };
    (window as unknown as { restoreStorage: () => void }).restoreStorage = () => { Storage.prototype.setItem = original; };
  }, KEY);
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect(page.getByRole('alert')).toContainText('सेव नहीं हो पाया। फिर कोशिश करें।');
  const failed = await state(page);
  expect(failed.savedVisits).toHaveLength(0);
  expect(failed.outbox).toHaveLength(0);
  expect(failed.workingDraft).not.toBeNull();
  await page.evaluate(() => (window as unknown as { restoreStorage: () => void }).restoreStorage());
  await expect(btn(page, 'पुष्टि करके सेव करें')).toBeEnabled();
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect(page.getByRole('heading', { name: 'मुलाक़ात सेव हो गई।' })).toBeVisible();
  expect((await state(page)).savedVisits).toHaveLength(1);
});

test('P5 journey E: simulated failure stays durable, explicit Retry creates one remote copy', async ({ page }) => {
  await boot(page, true);
  await page.evaluate(() => { (window as unknown as { phase5Fixture: { faults: { failRemote: boolean } } }).phase5Fixture.faults.failRemote = true; });
  await saveSample(page);
  await expect.poll(async () => (await state(page)).savedVisits[0].syncStatus).toBe('failed');
  await history(page);
  await page.evaluate(() => { (window as unknown as { phase5Fixture: { faults: { failRemote: boolean } } }).phase5Fixture.faults.failRemote = false; });
  await page.getByRole('button', { name: /फिर.*सिंक|सिंक.*फिर|सिंक.*कोशिश/ }).click();
  await expect.poll(async () => (await state(page)).remoteVisits.length).toBe(1);
  expect((await state(page)).savedVisits).toHaveLength(1);
});

test('P5 journey F: reset rejects late parse and remote completion and preserves unrelated storage', async ({ page }) => {
  await boot(page, true);
  await page.evaluate(() => {
    localStorage.setItem('unrelated-origin-data', 'keep');
    (window as unknown as { phase5Fixture: { faults: { holdParse: boolean } } }).phase5Fixture.faults.holdParse = true;
  });
  await startSample(page);
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-phase', 'processing');
  await btn(page, 'वापस').click();
  await btn(page, 'सेटिंग्स').click();
  await btn(page, 'डेमो रीसेट करें').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'डेमो रीसेट करें', exact: true }).click();
  await page.evaluate(() => {
    const faults = (window as unknown as { phase5Fixture: { faults: { holdParse: boolean; releaseParse: () => void } } }).phase5Fixture.faults;
    faults.holdParse = false; faults.releaseParse();
  });
  expect((await state(page)).workingDraft).toBeNull();
  await page.evaluate(() => { (window as unknown as { phase5Fixture: { faults: { holdFinalize: boolean } } }).phase5Fixture.faults.holdFinalize = true; });
  await startSample(page);
  await confirmSample(page);
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect(page.getByTestId('working-draft')).toHaveAttribute('data-phase', 'finalizing');
  await btn(page, 'वापस').click();
  await btn(page, 'सेटिंग्स').click();
  await btn(page, 'डेमो रीसेट करें').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'डेमो रीसेट करें', exact: true }).click();
  await page.evaluate(() => {
    const faults = (window as unknown as { phase5Fixture: { faults: { holdFinalize: boolean; releaseFinalize: () => void } } }).phase5Fixture.faults;
    faults.holdFinalize = false; faults.releaseFinalize();
  });
  expect((await state(page)).savedVisits).toHaveLength(0);
  await page.evaluate(() => { (window as unknown as { phase5Fixture: { faults: { holdRemote: boolean } } }).phase5Fixture.faults.holdRemote = true; });
  await saveSample(page);
  await expect.poll(async () => (await state(page)).savedVisits[0].syncStatus).toBe('syncing');
  await btn(page, 'आज की सूची पर जाएँ').click();
  await btn(page, 'सेटिंग्स').click();
  await btn(page, 'डेमो रीसेट करें').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'डेमो रीसेट करें', exact: true }).click();
  await page.evaluate(() => (window as unknown as { phase5Fixture: { faults: { releaseRemote: () => void } } }).phase5Fixture.faults.releaseRemote());
  await expect.poll(async () => (await state(page)).savedVisits.length).toBe(0);
  const reset = await state(page);
  expect(reset).toMatchObject({ workingDraft: null, savedVisits: [], remoteVisits: [], outbox: [], consent: 'unknown', settings: { simulatedOffline: false } });
  expect(reset.beneficiaries).toHaveLength(8);
  expect(await page.evaluate(() => localStorage.getItem('unrelated-origin-data'))).toBe('keep');
});

test('P5 journey G: already loaded app saves without actual network, syncs on reconnect', async ({ page, context }) => {
  await boot(page);
  await context.setOffline(true);
  await expect(page.getByTestId('actual-network')).toContainText('ऑफ़लाइन');
  await saveSample(page);
  expect((await state(page)).savedVisits[0].syncStatus).toBe('queued');
  expect((await state(page)).remoteVisits).toHaveLength(0);
  await context.setOffline(false);
  await expect.poll(async () => (await state(page)).remoteVisits.length).toBe(1);
  expect((await state(page)).savedVisits[0].verificationStatus).toBe('pending');
});

test('P5 corrupted snapshot requires an explicit confirmed reset and keeps unrelated data', async ({ page }) => {
  await boot(page);
  await page.evaluate((key) => { localStorage.setItem(key, '{ corrupt'); localStorage.setItem('other-app', 'retained'); }, KEY);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'डेमो की जानकारी नहीं खुल सकी' })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe('{ corrupt');
  await btn(page, 'डेमो रीसेट करें').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'डेमो रीसेट करें', exact: true }).click();
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
  expect(await page.evaluate(() => localStorage.getItem('other-app'))).toBe('retained');
});
