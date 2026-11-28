// @vitest-environment jsdom
import spikeScript from '../../public/speech-spike.js?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function buildPage() {
  document.body.innerHTML = `
    <input id="consent" type="checkbox" />
    <button id="mic-check"></button><button id="start"></button><button id="stop"></button>
    <button id="cancel"></button><button id="speak"></button>
    <p id="status"></p><p id="mic-status"></p><pre id="capabilities"></pre><pre id="events"></pre>
  `;
  class Recognition {
    onstart = null;
    onaudiostart = null;
    onaudioend = null;
    onsoundstart = null;
    onsoundend = null;
    onspeechstart = null;
    onspeechend = null;
    onresult = null;
    onerror = null;
    onend = null;
    start() {}
    stop() {}
    abort() {}
  }
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: Recognition });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: vi.fn().mockResolvedValue({ state: 'prompt' }) },
  });
  new Function('window', 'document', 'navigator', 'performance', spikeScript)(window, document, navigator, window.performance);
}

describe('speech spike microphone check timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    buildPage();
  });

  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it('times out a pending permission request and stops a stream that resolves later', async () => {
    let resolveRequest!: (stream: MediaStream) => void;
    const request = new Promise<MediaStream>((resolve) => { resolveRequest = resolve; });
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(request);

    const consent = document.querySelector<HTMLInputElement>('#consent')!;
    expect(consent.checked).toBe(false);
    expect(navigator.mediaDevices?.getUserMedia).toBeTypeOf('function');
    consent.checked = true;
    consent.dispatchEvent(new Event('change'));
    await Promise.resolve();
    await Promise.resolve();
    const checkButton = document.querySelector<HTMLButtonElement>('#mic-check')!;
    checkButton.disabled = false;
    checkButton.dispatchEvent(new Event('click'));
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
    expect(document.querySelector<HTMLButtonElement>('#start')!.disabled).toBe(true);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(document.querySelector('#mic-status')?.textContent).toContain('permission request timed out');
    expect(document.querySelector<HTMLButtonElement>('#start')!.disabled).toBe(false);
    expect(document.querySelector('#events')?.textContent).toContain('permission-request-timeout');

    const stop = vi.fn();
    const track = { stop, label: 'Test microphone' } as unknown as MediaStreamTrack;
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream;
    resolveRequest(stream);
    await Promise.resolve();
    await Promise.resolve();

    expect(stop).toHaveBeenCalledOnce();
    expect(document.querySelector('#mic-status')?.textContent).toContain('permission request timed out');
    expect(document.querySelector('#events')?.textContent).not.toContain('Test microphone');
  });
});
