import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/app/App';
import { fixedClock } from '../../src/fixtures/clock';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

const fakeSynthesis: SpeechSynthesisProvider = {
  getVoices: () => [],
  speak: () => Promise.resolve(),
  cancel: () => undefined,
};

function firstSunita(): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>('button[data-beneficiary-id="P01"]');
  if (!element) throw new Error('Missing P01');
  return element;
}

/** Walks the synthetic sample through extraction, three confirmations and optional review into final review. */
async function reachFinalReview(user: ReturnType<typeof userEvent.setup>) {
  render(<App clock={fixedClock} synthesis={fakeSynthesis} />);
  await user.click(firstSunita());
  await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
  await user.click(screen.getByRole('button', { name: 'नमूना चलाएँ' }));
  await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
  for (let index = 0; index < 3; index += 1) {
    const yes = await screen.findByRole('button', { name: 'हाँ, सही है' });
    await waitFor(() => expect(yes).toBeEnabled());
    await user.click(yes);
  }
  expect(await screen.findByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'अंतिम जाँच' })).toBeVisible();
}

describe('visit review screens', () => {
  it('finalizes after explicit acknowledgements and shows a durable saved receipt', async () => {
    const user = userEvent.setup();
    await reachFinalReview(user);

    expect(screen.getByText('BP सीमा तक पहुँचा')).toBeVisible();
    expect(screen.getByText('ANM की समीक्षा के लिए चिह्नित')).toBeVisible();
    expect(screen.getByText('यह डेमो समीक्षा संकेत है; मौजूदा रेफ़रल प्रक्रिया की जगह नहीं लेता।')).toBeVisible();

    await user.click(screen.getByRole('checkbox', { name: 'पहचान सही है' }));
    await user.click(screen.getByRole('checkbox', { name: 'रिकॉर्ड सही है' }));
    await user.click(screen.getByRole('checkbox', { name: 'लक्षण/दवा जाँच ली' }));
    await user.click(screen.getByRole('checkbox', { name: 'अतिरिक्त जानकारी जाँच ली' }));
    await user.click(screen.getByRole('button', { name: 'पुष्टि करके सेव करें' }));

    // Phase 5: the production App saves durably, so the receipt reports a local save and a pending demo sync.
    expect(await screen.findByRole('heading', { level: 1, name: 'मुलाक़ात सेव हो गई।' })).toBeVisible();
    expect(screen.getByText('फ़ोन में सेव')).toBeVisible();
    expect(screen.getByText('BP सीमा तक पहुँचा')).toBeVisible();
    expect(screen.getByText(/मुलाक़ात ID/)).toBeVisible();
    // Online here, so the demo sync may already have run; ANM review is never claimed.
    expect(screen.queryByText(/ANM ने समीक्षा की/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' })).toBeEnabled();
  });

  it('keeps the final CTA disabled with a linked Hindi reason while a final checkbox is unticked', async () => {
    const user = userEvent.setup();
    await reachFinalReview(user);

    await user.click(screen.getByRole('checkbox', { name: 'पहचान सही है' }));
    await user.click(screen.getByRole('checkbox', { name: 'रिकॉर्ड सही है' }));
    await user.click(screen.getByRole('checkbox', { name: 'लक्षण/दवा जाँच ली' }));
    const finalize = screen.getByRole('button', { name: 'पुष्टि करके सेव करें' });
    expect(finalize).toBeDisabled();
    const describedBy = finalize.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent('अतिरिक्त जानकारी जाँच लेने की पुष्टि बाकी है।');
    expect(screen.queryByRole('heading', { level: 1, name: 'मुलाक़ात सेव हो गई।' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'अंतिम जाँच' })).toBeVisible();
  });
});
