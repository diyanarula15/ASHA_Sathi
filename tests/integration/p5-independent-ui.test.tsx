import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { fixedClock } from '../../src/fixtures/clock';
import { persistenceCopy as copy } from '../../src/i18n/persistence';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { STORAGE_KEY } from '../../src/services/persistence/localRepository';

const unrelatedKey = 'independent-qa:unrelated';
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!) as PersistedSnapshot;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(unrelatedKey);
});

function choosePatient(id = 'P01') {
  const patient = document.querySelector<HTMLButtonElement>(`button[data-beneficiary-id="${id}"]`);
  if (!patient) throw new Error(`Expected patient ${id}`);
  return patient;
}

async function prepareSample(user: ReturnType<typeof userEvent.setup>) {
  await user.click(choosePatient());
  const decline = screen.queryByRole('button', { name: 'लिखकर भरें' });
  if (decline) await user.click(decline);
  await user.click(button('नमूना चलाएँ'));
  await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
  for (let confirmed = 0; confirmed < 3; confirmed += 1) {
    await waitFor(() => expect(button('हाँ, सही है')).toBeEnabled());
    await user.click(button('हाँ, सही है'));
  }
  await user.click(button('आगे बढ़ें — अंतिम जाँच'));
  for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
    await user.click(screen.getByRole('checkbox', { name }));
  }
}

describe('Phase 5 independent production UI checks', () => {
  it('announces success exactly once after the durable commit and opens persisted read-only visit details', async () => {
    const user = userEvent.setup();
    const speak = vi.fn<SpeechSynthesisProvider['speak']>(async ({ text }) => {
      if (text === copy.saved) {
        expect(saved().savedVisits).toHaveLength(1);
        expect(saved().workingDraft).toBeNull();
      }
    });
    const synthesis: SpeechSynthesisProvider = { speak, getVoices: () => [], cancel: vi.fn() };
    render(<StrictMode><App clock={fixedClock} synthesis={synthesis} /></StrictMode>);
    await user.click(button('सेटिंग्स'));
    await user.click(screen.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }));
    await user.click(button('वापस'));
    await prepareSample(user);

    const write = Storage.prototype.setItem;
    let denyFinalWrite = true;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (denyFinalWrite && key === STORAGE_KEY && (JSON.parse(value) as PersistedSnapshot).savedVisits.length) {
        throw new DOMException('Injected quota failure', 'QuotaExceededError');
      }
      write.call(this, key, value);
    });
    await user.click(button(copy.save));
    expect(await screen.findByText(copy.saveFailed)).toBeVisible();
    expect(saved()).toMatchObject({ savedVisits: [], outbox: [], remoteVisits: [] });
    expect(saved().workingDraft).not.toBeNull();
    expect(speak.mock.calls.some(([request]) => request.text === copy.saved)).toBe(false);
    expect(screen.queryByRole('heading', { name: copy.saved })).toBeNull();

    denyFinalWrite = false;
    await user.click(button(copy.save));
    expect(await screen.findByRole('heading', { name: copy.saved })).toBeVisible();
    await waitFor(() => expect(speak.mock.calls.filter(([request]) => request.text === copy.saved)).toHaveLength(1));
    const original = saved().savedVisits[0]!;
    expect(original).toMatchObject({ beneficiaryId: 'P01', bp: { value: { systolic: 130, diastolic: 90 } },
      monthsPregnant: { value: 7 }, syncStatus: 'queued', verificationStatus: 'not_submitted' });

    await user.click(button('आज की सूची पर जाएँ'));
    expect(choosePatient()).toHaveTextContent(copy.dueComplete);
    expect(document.querySelectorAll('button[data-beneficiary-id]')).toHaveLength(8);
    await user.click(button(/मुलाक़ातें/));
    expect(screen.getByText(copy.queued)).toBeVisible();
    expect(within(document.querySelector('.visit-statuses')!).queryByText(copy.reviewPending)).toBeNull();
    await user.click(button(copy.openDetails));
    expect(screen.getByText(original.id)).toBeVisible();
    expect(screen.getByText(/130\s*\/\s*90/)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /बदलें|संपादित/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /सत्यापित/ })).toBeNull();
    expect(saved().savedVisits).toEqual([original]);
  });

  it.each(['{ malformed', '{"schemaVersion":43}'])('retains an unreadable snapshot until a confirmed reset succeeds (%s)', async (raw) => {
    localStorage.setItem(STORAGE_KEY, raw);
    localStorage.setItem(unrelatedKey, 'retain');
    const user = userEvent.setup();
    render(<App clock={fixedClock} />);
    expect(await screen.findByRole('heading', { name: copy.recoveryHeading })).toBeVisible();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(raw);
    await user.click(button('डेमो रीसेट करें'));
    const reset = () => within(screen.getByRole('alertdialog')).getByRole('button', { name: 'डेमो रीसेट करें' });

    const write = Storage.prototype.setItem;
    const fail = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === STORAGE_KEY) throw new DOMException('Injected reset quota failure', 'QuotaExceededError');
      write.call(this, key, value);
    });
    await user.click(reset());
    expect(await screen.findByText(copy.resetFailed)).toBeVisible();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(raw);
    expect(localStorage.getItem(unrelatedKey)).toBe('retain');

    fail.mockRestore();
    if (!screen.queryByRole('alertdialog')) await user.click(button('डेमो रीसेट करें'));
    await user.click(reset());
    await waitFor(() => expect(document.querySelectorAll('button[data-beneficiary-id]')).toHaveLength(8));
    expect(saved()).toMatchObject({
      workingDraft: null, savedVisits: [], outbox: [], remoteVisits: [], consent: 'unknown', settings: { simulatedOffline: false },
    });
    expect(localStorage.getItem(unrelatedKey)).toBe('retain');
  });

  it('uses the actual network independently of a persisted offline simulation and never starts restored capture', async () => {
    const user = userEvent.setup();
    const ctor = vi.fn();
    vi.stubGlobal('SpeechRecognition', ctor);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    try {
      const first = render(<App clock={fixedClock} />);
      await user.click(button('सेटिंग्स'));
      await user.click(screen.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }));
      await user.click(button('वापस'));
      await user.click(choosePatient());
      await user.click(button('अनुमति दें'));
      await user.type(screen.getByRole('textbox'), 'Unsubmitted draft text');
      const id = saved().workingDraft!.visit.id;
      first.unmount();

      online.mockReturnValue(false);
      render(<App clock={fixedClock} />);
      await user.click(button(/अधूरी मुलाक़ात जारी रखें/));
      expect(screen.getByTestId('working-draft')).toHaveAttribute('data-visit-id', id);
      expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'consent_required');
      await user.click(button('अनुमति दें'));
      expect(screen.getByRole('textbox')).toHaveValue('Unsubmitted draft text');
      expect(button(/बोलना शुरू करें/)).toBeDisabled();
      expect(ctor).not.toHaveBeenCalled();
      expect(saved().savedVisits).toHaveLength(0);

      await user.click(button('वापस'));
      await user.click(button('सेटिंग्स'));
      await user.click(screen.getByRole('switch', { name: 'ऑफ़लाइन डेमो' }));
      expect(screen.getByTestId('actual-network')).toHaveTextContent('ऑफ़लाइन');
      await user.click(button('वापस'));
      await user.click(button(/अधूरी मुलाक़ात जारी रखें/));
      expect(button(/बोलना शुरू करें/)).toBeDisabled();
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      await waitFor(() => expect(button(/बोलना शुरू करें/)).toBeEnabled());
      expect(ctor).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
