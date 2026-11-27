import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectSpeechCapabilities, subscribeSpeechCapabilities } from '../../src/services/speech/capabilities'
import { FakeSpeechProvider } from '../../src/services/speech/fake'
import type { SpeechEvent } from '../../src/domain/types'

describe('speech capability detection', () => {
  it('handles unsupported browsers without constructing a recognizer', () => {
    expect(detectSpeechCapabilities({})).toEqual({
      recognition: 'unsupported', recognitionSupported: false,
      synthesisSupported: false, hindiVoiceAvailable: false,
    })
    const Recognition = vi.fn()
    expect(detectSpeechCapabilities({ SpeechRecognition: Recognition }).recognition).toBe('standard')
    expect(Recognition).not.toHaveBeenCalled()
  })

  it('detects the prefixed API, preferring the standard API when both exist', () => {
    const Recognition = vi.fn()
    expect(detectSpeechCapabilities({ webkitSpeechRecognition: Recognition }).recognition).toBe('webkit')
    expect(detectSpeechCapabilities({
      SpeechRecognition: Recognition, webkitSpeechRecognition: Recognition,
    }).recognition).toBe('standard')
    expect(detectSpeechCapabilities({ SpeechRecognition: {} }).recognitionSupported).toBe(false)
    expect(Recognition).not.toHaveBeenCalled()
  })

  it('detects Hindi voices without treating unrelated language codes as Hindi', () => {
    for (const lang of ['hi', 'hi-IN', 'HI_in']) {
      expect(detectSpeechCapabilities({
        speechSynthesis: { getVoices: () => [{ lang }] },
      }).hindiVoiceAvailable).toBe(true)
    }
    expect(detectSpeechCapabilities({
      speechSynthesis: { getVoices: () => [{ lang: 'hil' }, { lang: 'en-IN' }] },
    }).hindiVoiceAvailable).toBe(false)
  })

  it('updates asynchronously loaded voices and removes its listener', () => {
    let voices: { lang: string }[] = []
    let change: (() => void) | undefined
    const remove = vi.fn()
    const listener = vi.fn()
    const unsubscribe = subscribeSpeechCapabilities(listener, {
      speechSynthesis: {
        getVoices: () => voices,
        addEventListener: (_type, callback) => { change = callback },
        removeEventListener: remove,
      },
    })
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ hindiVoiceAvailable: false }))
    voices = [{ lang: 'hi-IN' }]
    change?.()
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ hindiVoiceAvailable: true }))
    unsubscribe()
    expect(remove).toHaveBeenCalledWith('voiceschanged', change)
  })

  it('survives browser failure while loading voices', () => {
    expect(detectSpeechCapabilities({
      speechSynthesis: { getVoices: () => { throw new Error('unavailable') } },
    })).toMatchObject({ synthesisSupported: true, hindiVoiceAvailable: false })
  })
})

describe('deterministic fake speech adapter', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('emits the scheduled partial/final sequence with the active session ID', async () => {
    const fake = new FakeSpeechProvider([
      { afterMs: 10, event: { type: 'partial', text: 'BP 130' } },
      { afterMs: 20, event: { type: 'final', text: 'BP 130 by 90' } },
    ])
    const events: SpeechEvent[] = []
    await fake.start({ sessionId: 'S1', language: 'hi-IN' }, (event) => events.push(event))
    await vi.advanceTimersByTimeAsync(9)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(11)
    expect(events).toEqual([
      { sessionId: 'S1', type: 'partial', text: 'BP 130' },
      { sessionId: 'S1', type: 'final', text: 'BP 130 by 90' },
    ])
    fake.cancel()
  })

  it('cancels timers and rejects stale events after starting a different session', async () => {
    const fake = new FakeSpeechProvider([{ afterMs: 20, event: { type: 'final', text: 'old result' } }])
    const old = vi.fn()
    const current = vi.fn()
    await fake.start({ sessionId: 'P01-session', language: 'hi-IN' }, old)
    fake.cancel()
    await fake.start({ sessionId: 'P05-session', language: 'hi-IN' }, current)
    fake.deliver({ sessionId: 'P01-session', type: 'final', text: 'stale Sunita content' })
    await vi.advanceTimersByTimeAsync(20)
    expect(old).not.toHaveBeenCalled()
    expect(current).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'P05-session', type: 'final', text: 'old result',
    })
    fake.cancel()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancellation prevents all later mutation and settles any pending stop', async () => {
    const fake = new FakeSpeechProvider([{ afterMs: 20, event: { type: 'final', text: 'late' } }])
    const emit = vi.fn()
    await fake.start({ sessionId: 'S1', language: 'hi-IN' }, emit)
    const stopping = fake.stop()
    fake.cancel()
    await stopping
    fake.deliver({ sessionId: 'S1', type: 'partial', text: 'stale' })
    await vi.runAllTimersAsync()
    expect(emit).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop awaits a final result then detaches callbacks', async () => {
    const fake = new FakeSpeechProvider([{ afterMs: 20, event: { type: 'final', text: 'final' } }])
    const emit = vi.fn()
    await fake.start({ sessionId: 'S1', language: 'hi-IN' }, emit)
    const stopping = fake.stop()
    expect(fake.stop()).toBe(stopping)
    await vi.advanceTimersByTimeAsync(20)
    await stopping
    fake.deliver({ sessionId: 'S1', type: 'final', text: 'too late' })
    expect(emit).toHaveBeenCalledExactlyOnceWith({ sessionId: 'S1', type: 'final', text: 'final' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop has a bounded timeout when no final result arrives', async () => {
    const fake = new FakeSpeechProvider([], 50)
    const emit = vi.fn()
    await fake.start({ sessionId: 'S1', language: 'hi-IN' }, emit)
    const done = vi.fn()
    const stopping = fake.stop().then(done)
    await vi.advanceTimersByTimeAsync(49)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await stopping
    expect(done).toHaveBeenCalledOnce()
    fake.deliver({ sessionId: 'S1', type: 'final', text: 'after timeout' })
    expect(emit).not.toHaveBeenCalled()
  })

  it('error events retain their exact code and do not restart', async () => {
    const fake = new FakeSpeechProvider([
      { afterMs: 5, event: { type: 'error', code: 'not-allowed', recoverable: false } },
      { afterMs: 10, event: { type: 'final', text: 'must not arrive' } },
    ])
    const emit = vi.fn()
    await fake.start({ sessionId: 'S1', language: 'hi-IN' }, emit)
    await vi.runAllTimersAsync()
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'S1', type: 'error', code: 'not-allowed', recoverable: false,
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('new start cancels the previous run even when the session ID was reused', async () => {
    const fake = new FakeSpeechProvider([{ afterMs: 20, event: { type: 'final', text: 'result' } }])
    const old = vi.fn()
    const current = vi.fn()
    await fake.start({ sessionId: 'same-id', language: 'hi-IN' }, old)
    await vi.advanceTimersByTimeAsync(10)
    await fake.start({ sessionId: 'same-id', language: 'hi-IN' }, current)
    await vi.advanceTimersByTimeAsync(10)
    expect(old).not.toHaveBeenCalled()
    expect(current).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10)
    expect(current).toHaveBeenCalledOnce()
    fake.cancel()
  })
})
