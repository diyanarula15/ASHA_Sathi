import { describe, expect, it, vi } from 'vitest';
import { createSpeechDiagnostics } from '../../src/services/speech/diagnostics';

describe('speech diagnostics', () => {
  it('records bounded lifecycle metadata with ISO time and elapsed time', () => {
    let clock = 10;
    const write = vi.fn();
    const diagnostics = createSpeechDiagnostics({ enabled: true, now: () => clock, write });

    diagnostics.record('start-called', { run: 1 });
    clock = 123;
    diagnostics.record('onerror', { run: 1, code: 'not-allowed' });

    const entries = diagnostics.getEvents();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ event: 'start-called', run: 1, elapsedMs: 0 });
    expect(entries[0]?.timestamp).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(entries[1]).toMatchObject({ event: 'onerror', run: 1, code: 'not-allowed', elapsedMs: 113 });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('drops transcript-like values, unsupported events, and unapproved metadata', () => {
    const diagnostics = createSpeechDiagnostics({ enabled: true, now: () => 0 });

    diagnostics.record('onresult', {
      run: 2,
      code: 'सात महीने',
      status: 'patient transcript',
      exceptionName: 'SomeTranscript',
    });
    diagnostics.record('recognized words: सात महीने');

    expect(diagnostics.getEvents()).toHaveLength(1);
    expect(diagnostics.getEvents()[0]).toMatchObject({ event: 'onresult', run: 2 });
    expect(diagnostics.getEvents()[0]).not.toHaveProperty('code');
    expect(diagnostics.getEvents()[0]).not.toHaveProperty('status');
    expect(diagnostics.getEvents()[0]).not.toHaveProperty('exceptionName');
  });

  it('keeps only the newest 100 entries and returns detached copies', () => {
    const diagnostics = createSpeechDiagnostics({ enabled: true, now: () => 0 });
    for (let run = 0; run < 105; run += 1) diagnostics.record('start-called', { run });

    const entries = diagnostics.getEvents();
    expect(entries).toHaveLength(100);
    expect(entries[0]?.run).toBe(5);
    entries[0]!.event = 'mutated';
    expect(diagnostics.getEvents()[0]?.event).toBe('start-called');
    diagnostics.clear();
    expect(diagnostics.getEvents()).toEqual([]);
  });

  it('does not record when disabled', () => {
    const diagnostics = createSpeechDiagnostics({ enabled: false, now: () => 0 });
    diagnostics.record('start-called');
    expect(diagnostics.getEvents()).toEqual([]);
  });
});
