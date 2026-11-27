import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/app/App';
import { FinalReview } from '../../src/features/visit-review/FinalReview';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { fixedClock } from '../../src/fixtures/clock';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

const synthesis: SpeechSynthesisProvider = { getVoices: () => [], speak: () => Promise.resolve(), cancel: () => undefined };

async function reachOptionalReview(user: ReturnType<typeof userEvent.setup>, controller = createVisitController({ clock: fixedClock })) {
  render(<App clock={fixedClock} controller={controller} synthesis={synthesis} />);
  await user.click(document.querySelector<HTMLButtonElement>('button[data-beneficiary-id="P01"]')!);
  await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
  await user.click(screen.getByRole('button', { name: 'नमूना चलाएँ' }));
  await user.click(await screen.findByRole('button', { name: 'जानकारी की पुष्टि करें' }));
  for (let index = 0; index < 3; index += 1) {
    const yes = await screen.findByRole('button', { name: 'हाँ, सही है' });
    await waitFor(() => expect(yes).toBeEnabled());
    await user.click(yes);
  }
  await screen.findByRole('heading', { level: 1, name: 'लक्षण और दवा की जाँच' });
  return controller;
}

describe('Phase 3 follow-up fixes', () => {
  it('an edited note is committed when the user continues without pressing update', async () => {
    const user = userEvent.setup();
    const controller = await reachOptionalReview(user);
    const notes = screen.getByLabelText(/अतिरिक्त जानकारी/, { selector: 'textarea' });
    await user.clear(notes);
    await user.type(notes, 'नया नोट');
    await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
    expect(controller.getSnapshot().engine!.visit.notes).toBe('नया नोट');
  });

  it('the final button stays disabled while a domain rejection remains, even with every box ticked', async () => {
    const user = userEvent.setup();
    const controller = await reachOptionalReview(user);
    await user.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
    await screen.findByRole('heading', { level: 1, name: 'अंतिम जाँच' });
    const real = controller.getSnapshot();
    const blocked = { ...real, eligibility: { eligible: false, reasons: [{ code: 'REQUIRED_FIELD_UNCONFIRMED' as const, field: 'bp' as const, message: '' }] } };
    document.body.innerHTML = '';
    render(<FinalReview snapshot={blocked} controller={controller} />);
    for (const name of ['पहचान सही है', 'रिकॉर्ड सही है', 'लक्षण/दवा जाँच ली', 'अतिरिक्त जानकारी जाँच ली']) {
      await user.click(screen.getByRole('checkbox', { name }));
    }
    expect(screen.getByRole('button', { name: 'पुष्टि करके तैयार करें' })).toBeDisabled();
    expect(screen.getByText('BP की पुष्टि बाकी है।')).toBeVisible();
  });
});
