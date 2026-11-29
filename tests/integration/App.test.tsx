import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/app/App';
import { fixedClock } from '../../src/fixtures/clock';

function patient(id: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`button[data-beneficiary-id="${id}"]`);
  if (!element) throw new Error(`Missing selectable patient ${id}`);
  return element;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Phase 1 shell and patient context', () => {
  it('selects the second Sunita by ID and never starts recognition on selection or consent', async () => {
    const user = userEvent.setup();
    const constructor = vi.fn();
    vi.stubGlobal('SpeechRecognition', constructor);
    render(<App clock={fixedClock} />);
    expect(document.querySelectorAll('button[data-beneficiary-id]')).toHaveLength(8);
    expect(within(patient('P01')).getByText(/रमेश/)).toBeInTheDocument();
    expect(within(patient('P05')).getByText(/महेश/)).toBeInTheDocument();
    await user.click(patient('P05'));
    expect(screen.getByText('रिकॉर्डिंग आपकी अनुमति से होगी।')).toBeVisible();
    expect(screen.getByText('स्थानीय पहचान में आवाज़ इस ऐप के सर्वर को भेजी जाती है; ब्राउज़र फ़ॉलबैक में उसकी आवाज़ सेवा को भेजी जा सकती है।')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P05');
    expect(screen.getByTestId('working-draft')).toHaveTextContent('महेश');
    // Phase 4: with a recognition API present the mic is offered, but nothing records until it is tapped.
    expect(screen.getByRole('button', { name: /बोलना शुरू करें/ })).toBeEnabled();
    expect(constructor).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('resumes a draft without creating an ID; switching creates an empty draft without clinical content', async () => {
    const user = userEvent.setup();
    render(<App clock={fixedClock} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    const firstId = screen.getByTestId('working-draft').getAttribute('data-visit-id');
    await user.type(screen.getByRole('textbox'), 'P01 only: BP 130 by 90');
    await user.click(screen.getByRole('button', { name: /वापस/ }));
    await user.click(patient('P05'));
    expect(screen.getByRole('dialog')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'पुराना ड्राफ्ट जारी रखें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-visit-id', firstId);
    expect(screen.getByRole('textbox')).toHaveValue('P01 only: BP 130 by 90');
    await user.click(screen.getByRole('button', { name: /वापस/ }));
    await user.click(patient('P05'));
    await user.click(screen.getByRole('button', { name: 'ड्राफ्ट हटाकर बदलें' }));
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P05');
    expect(screen.getByTestId('working-draft').getAttribute('data-visit-id')).not.toBe(firstId);
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('keeps a declined consent decision separate from browser permission and asks again after revocation', async () => {
    const user = userEvent.setup();
    render(<App clock={fixedClock} />);
    await user.click(patient('P01'));
    await user.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    await user.click(screen.getByRole('button', { name: /वापस/ }));
    await user.click(screen.getByRole('button', { name: /सेटिंग्स/ }));
    await user.click(screen.getByRole('button', { name: /सहमति वापस लें/ }));
    await user.click(screen.getByRole('button', { name: /^आज/ }));
    await user.click(patient('P01'));
    expect(screen.getByText('रिकॉर्डिंग आपकी अनुमति से होगी।')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(screen.getByRole('button', { name: /बोलना शुरू करें/ })).toBeDisabled();
  });

  it('changes demo connectivity without rewriting the actual browser network state', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    render(<App clock={fixedClock} />);
    await user.click(screen.getByRole('button', { name: /सेटिंग्स/ }));
    const offline = screen.getByRole('switch', { name: /ऑफ़लाइन डेमो/ });
    expect(offline).toHaveAttribute('aria-checked', 'false');
    await user.click(offline);
    expect(offline).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('actual-network')).toHaveTextContent('ऑनलाइन');
  });

  it('exposes the three navigation destinations and an explicit reversible ANM demo role', async () => {
    const user = userEvent.setup();
    render(<App clock={fixedClock} />);
    await user.click(screen.getByRole('button', { name: /मुलाक़ातें/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('मुलाक़ातें');
    expect(screen.queryByText(/मुलाक़ात सेव हो गई/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /दावा/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('दावा');
    await user.click(screen.getByRole('button', { name: /सेटिंग्स/ }));
    await user.click(screen.getByRole('button', { name: /ANM डेमो/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ANM');
    await user.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));
    expect(document.querySelectorAll('button[data-beneficiary-id]')).toHaveLength(8);
  });
});
