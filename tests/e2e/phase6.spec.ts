import { expect, test, type Page } from '@playwright/test';
import type { LocalVisitRepository, VerifyVisitRequest } from '../../src/services/persistence/contracts';
import type { Visit } from '../../src/domain/types';

const KEY = 'asha-sathi:v1';
const HIGH = 'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
const NORMAL = 'Aath mahine, BP 120 by 80, teen din baad follow-up.';
type Fixture = { repository: LocalVisitRepository; request: (visit: Visit) => VerifyVisitRequest;
  makeVisit: (id: string, text: string) => Promise<string>; sync: () => Promise<void>; setTime: (time: string) => void };
declare global { interface Window { phase6Fixture: Fixture; restoreP6Storage?: () => void } }
const btn = (page: Page, name: string) => page.getByRole('button', { name: name === 'दावा' ? /^दावा/ : name, exact: name !== 'दावा' });
const snapshot = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), KEY);
async function boot(page: Page, fixture = false) {
  await page.addInitScript(() => Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined }));
  await page.goto(fixture ? '/tests/e2e/fixtures/phase6.html' : '/');
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
}
async function settings(page: Page) { await btn(page, 'सेटिंग्स').click(); }
async function offline(page: Page, enabled: boolean) {
  await settings(page);
  const toggle = page.getByRole('switch', { name: 'ऑफ़लाइन डेमो' });
  if (await toggle.getAttribute('aria-checked') !== String(enabled)) await toggle.click();
  await btn(page, 'वापस').click();
}
async function sampleSave(page: Page, patient = 'P01', typed?: string) {
  await page.locator(`button[data-beneficiary-id="${patient}"]`).click();
  if (await btn(page, 'लिखकर भरें').isVisible()) await btn(page, 'लिखकर भरें').click();
  if (typed) {
    await page.getByLabel('मुलाक़ात का विवरण लिखें', { exact: true }).fill(typed);
    await btn(page, 'जानकारी तैयार करें').click();
  } else await btn(page, 'नमूना चलाएँ').click();
  await btn(page, 'जानकारी की पुष्टि करें').click();
  for (let i = 0; i < 3; i++) await btn(page, 'हाँ, सही है').click();
  await btn(page, 'आगे बढ़ें — अंतिम जाँच').click();
  for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
  await btn(page, 'पुष्टि करके सेव करें').click();
  await expect(page.getByRole('heading', { name: 'मुलाक़ात सेव हो गई।' })).toBeVisible();
  await btn(page, 'आज की सूची पर जाएँ').click();
}
async function anm(page: Page) { await settings(page); await btn(page, 'ANM डेमो खोलें').click(); }
async function counts(page: Page, recorded: number, queued: number, pending: number, verified: number) {
  for (const [name, value] of Object.entries({ recorded, localQueued: queued, syncedPending: pending, verified, claimReady: verified })) {
    await expect(page.getByTestId(`claim-total-${name}`)).toHaveText(String(value));
  }
  await expect(page.getByTestId('claim-total-amount')).toHaveText('—');
}

test('P6 A / E02: offline save → sync → explicit ANM verification → durable claim-ready', async ({ page }) => {
  await boot(page);
  await offline(page, true);
  await sampleSave(page);
  const saved = (await snapshot(page)).savedVisits[0];
  expect(saved.flags[0].code).toBe('BP_REVIEW');
  await btn(page, 'दावा').click();
  await counts(page, 1, 1, 0, 0);
  await anm(page);
  await expect(page.getByText('अभी समीक्षा के लिए कोई मुलाक़ात नहीं है।', { exact: true })).toBeVisible();
  await expect(btn(page, 'समीक्षा खोलें')).toHaveCount(0);
  await btn(page, 'ASHA मोड पर लौटें').click();
  await offline(page, false);
  await expect.poll(async () => (await snapshot(page)).outbox.length).toBe(0);
  await anm(page);
  await btn(page, 'समीक्षा खोलें').click();
  await expect(page.getByText('सुनीता देवी', { exact: true })).toBeVisible();
  await expect(page.getByText('पति: रमेश', { exact: true })).toBeVisible();
  await expect(page.getByText('130 / 90', { exact: true })).toBeVisible();
  await expect(page.getByText('BP_REVIEW', { exact: true })).toBeVisible();
  await btn(page, 'सत्यापित करें').click();
  await expect(page.locator('.anm-announcement')).toContainText('दर्ज जानकारी सत्यापित हो गई।');
  await expect(btn(page, 'सत्यापित करें')).toHaveCount(0);
  await expect(page.getByText('BP_REVIEW', { exact: true })).toBeVisible();
  await btn(page, 'ASHA मोड पर लौटें').click();
  await expect(page.locator('button[data-beneficiary-id="P01"]')).toContainText('दर्ज जानकारी सत्यापित');
  await btn(page, 'दावा').click();
  await counts(page, 1, 0, 0, 1);
  const verified = (await snapshot(page)).savedVisits[0];
  expect(verified.id).toBe(saved.id);
  expect(verified.verifiedRevision).toBe(1);
  await page.reload();
  await btn(page, 'दावा').click();
  await counts(page, 1, 0, 0, 1);
});

test('P6 B / E05: two Sunita beneficiaries retain distinct identity, clinical fields and claim counts', async ({ page }) => {
  await boot(page);
  await sampleSave(page);
  await sampleSave(page, 'P05', NORMAL);
  await expect.poll(async () => (await snapshot(page)).remoteVisits.length).toBe(2);
  await anm(page);
  const cards = page.locator('.anm-card');
  await expect(cards).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    await btn(page, 'समीक्षा खोलें').first().click();
    await btn(page, 'सत्यापित करें').click();
    await btn(page, 'ANM सूची पर जाएँ').click();
  }
  const visits = (await snapshot(page)).savedVisits;
  expect(new Set(visits.map((visit: Visit) => visit.id)).size).toBe(2);
  expect(visits.map((visit: Visit) => [visit.beneficiaryId, visit.ancStage, visit.bp.value?.systolic])).toEqual([['P01', 3, 130], ['P05', 2, 120]]);
  await btn(page, 'ASHA मोड पर लौटें').click();
  await btn(page, 'दावा').click();
  await counts(page, 2, 0, 0, 2);
});

test('P6 C/D/E: flagged oldest queue, separate verified history, duplicate timestamp and wrong revision', async ({ page }) => {
  await boot(page, true);
  const ids = await page.evaluate(async ({ high, normal }) => {
    const f = window.phase6Fixture;
    f.repository.updatePreferences({ simulatedOffline: true });
    f.setTime('2026-11-27T04:30:00.000Z'); const normalId = await f.makeVisit('P02', normal);
    f.setTime('2026-11-27T05:30:00.000Z'); const oldFlag = await f.makeVisit('P01', high);
    f.setTime('2026-11-28T04:30:00.000Z'); const newFlag = await f.makeVisit('P05', high);
    f.setTime('2026-11-28T05:30:00.000Z'); const verifiedId = await f.makeVisit('P03', normal);
    await f.sync();
    const verified = f.repository.getSnapshot()!.savedVisits.find(({ id }) => id === verifiedId)!;
    f.repository.verifyVisit(f.request(verified));
    return { normalId, oldFlag, newFlag, verifiedId };
  }, { high: HIGH, normal: NORMAL });
  await anm(page);
  const order = await page.locator('.anm-card .anm-id').allTextContents();
  expect(order).toEqual(['P01', 'P05', 'P02', 'P03']);
  const check = await page.evaluate(({ oldFlag, verifiedId }) => {
    const f = window.phase6Fixture; const before = JSON.stringify(f.repository.getSnapshot());
    const pending = f.repository.getSnapshot()!.savedVisits.find(({ id }) => id === oldFlag)!;
    const wrong = f.repository.verifyVisit({ ...f.request(pending), revision: 2 });
    const unchanged = JSON.stringify(f.repository.getSnapshot()) === before;
    const verified = f.repository.getSnapshot()!.savedVisits.find(({ id }) => id === verifiedId)!;
    const timestamp = verified.verifiedAt;
    const duplicate = f.repository.verifyVisit(f.request(verified));
    return { wrong, unchanged, duplicate, timestamp, saved: f.repository.count(), remote: f.repository.getSnapshot()!.remoteVisits.length };
  }, ids);
  expect(check.wrong.ok).toBe(false);
  expect(check.unchanged).toBe(true);
  expect(check.duplicate).toMatchObject({ ok: true, duplicate: true, visit: { verifiedAt: check.timestamp } });
  expect(check.saved).toBe(4); expect(check.remote).toBe(4);
});

test('P6 F: verification quota failure stays pending in both copies and explicit retry succeeds once', async ({ page }) => {
  await boot(page);
  await sampleSave(page);
  await expect.poll(async () => (await snapshot(page)).remoteVisits.length).toBe(1);
  await anm(page);
  await btn(page, 'समीक्षा खोलें').click();
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && JSON.parse(value).savedVisits.some((visit: Visit) => visit.verificationStatus === 'verified')) throw new DOMException('Injected quota', 'QuotaExceededError');
      write.call(this, name, value);
    };
    window.restoreP6Storage = () => { Storage.prototype.setItem = write; };
  }, KEY);
  await btn(page, 'सत्यापित करें').click();
  await expect(page.locator('.anm-announcement')).toContainText('सत्यापन सेव नहीं हो पाया। फिर कोशिश करें।');
  const failed = await snapshot(page);
  expect(failed.savedVisits[0].verificationStatus).toBe('pending');
  expect(failed.remoteVisits[0].verificationStatus).toBe('pending');
  await page.evaluate(() => window.restoreP6Storage!());
  await btn(page, 'फिर सत्यापित करें').click();
  await expect(page.locator('.anm-announcement')).toContainText('दर्ज जानकारी सत्यापित हो गई।');
  expect((await snapshot(page)).savedVisits).toHaveLength(1);
});

test('P6 G: November and December IST visits stay in their visit month after January verification', async ({ page }) => {
  await boot(page, true);
  await page.evaluate(async ({ high, normal }) => {
    const f = window.phase6Fixture;
    f.repository.updatePreferences({ simulatedOffline: true });
    f.setTime('2026-11-30T18:29:00.000Z'); await f.makeVisit('P01', high);
    f.setTime('2026-11-30T18:31:00.000Z'); await f.makeVisit('P05', normal);
    f.setTime('2027-01-02T00:00:00.000Z'); await f.sync();
    for (const visit of f.repository.getSnapshot()!.savedVisits) f.repository.verifyVisit(f.request(visit));
  }, { high: HIGH, normal: NORMAL });
  await btn(page, 'दावा').click();
  const month = page.getByLabel('महीना चुनें');
  await month.fill('2026-11'); await counts(page, 1, 0, 0, 1);
  await month.fill('2026-12'); await counts(page, 1, 0, 0, 1);
  await month.fill('2027-01'); await counts(page, 0, 0, 0, 0);
});

test('P6 H: reset invalidates opened ANM detail and captured verification context', async ({ page }) => {
  await boot(page, true);
  await sampleSave(page);
  await expect.poll(async () => (await snapshot(page)).remoteVisits.length).toBe(1);
  await anm(page); await btn(page, 'समीक्षा खोलें').click();
  const input = await page.evaluate(() => {
    const f = window.phase6Fixture;
    return f.request(f.repository.getSnapshot()!.remoteVisits[0]!);
  });
  await btn(page, 'डेमो रीसेट करें').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'डेमो रीसेट करें', exact: true }).click();
  const late = await page.evaluate((request) => window.phase6Fixture.repository.verifyVisit(request), input);
  expect(late.ok).toBe(false);
  await expect(page.locator('button[data-beneficiary-id]')).toHaveCount(8);
  expect((await snapshot(page)).savedVisits).toHaveLength(0);
  await btn(page, 'दावा').click(); await counts(page, 0, 0, 0, 0);
});

for (const width of [320, 360, 390, 430]) test(`P6 responsive ${width}px claims and ANM fit and controls meet touch size`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await boot(page);
  await btn(page, 'दावा').click();
  await expect(page.locator('.claims-stage')).toHaveCount(4);
  const monthBox = await page.getByLabel('महीना चुनें').boundingBox();
  expect(monthBox!.height).toBeGreaterThanOrEqual(56);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await anm(page);
  const returnBox = await btn(page, 'ASHA मोड पर लौटें').boundingBox();
  expect(returnBox!.height).toBeGreaterThanOrEqual(56);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
