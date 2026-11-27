import type { SpeechEvent, SpeechProvider } from '../../domain/types'

type SpeechPayload =
  | { type: 'partial' | 'final'; text: string }
  | { type: 'error'; code: string; recoverable: boolean }

export interface FakeSpeechStep {
  afterMs: number
  event: SpeechPayload
}

interface FakeSession {
  sessionId: string
  emit: (event: SpeechEvent) => void
  timers: Set<ReturnType<typeof setTimeout>>
  finishStop?: () => void
  stopPromise?: Promise<void>
}

/** Deterministic test adapter only. It never accesses a browser microphone. */
export class FakeSpeechProvider implements SpeechProvider {
  private session: FakeSession | null = null

  constructor(
    private readonly script: readonly FakeSpeechStep[] = [],
    private readonly stopTimeoutMs = 100,
  ) {
    if (!Number.isFinite(stopTimeoutMs) || stopTimeoutMs < 0) {
      throw new Error('stopTimeoutMs must be a finite non-negative number')
    }
    if (script.some(({ afterMs }) => !Number.isFinite(afterMs) || afterMs < 0)) {
      throw new Error('Script delays must be finite non-negative numbers')
    }
  }

  async start(
    options: { sessionId: string; language: string },
    emit: (event: SpeechEvent) => void,
  ): Promise<void> {
    if (!options.sessionId || !options.language) {
      throw new Error('Speech sessions require a session ID and language')
    }
    this.cancel()
    const session: FakeSession = {
      sessionId: options.sessionId,
      emit,
      timers: new Set(),
    }
    this.session = session
    for (const { afterMs, event } of this.script) {
      const timer = setTimeout(() => {
        session.timers.delete(timer)
        // Object identity also rejects an old run that reused a session ID.
        if (this.session === session) this.deliver({ ...event, sessionId: session.sessionId })
      }, afterMs)
      session.timers.add(timer)
    }
  }

  /** Explicitly deliver an event in tests; mismatched/finished sessions are ignored. */
  deliver(event: SpeechEvent): void {
    const session = this.session
    if (!session || session.sessionId !== event.sessionId) return
    session.emit(event)
    if (event.type === 'error' || (event.type === 'final' && session.stopPromise)) {
      // A consumer may have synchronously started another session in its callback.
      if (this.session === session) this.cancel()
    }
  }

  stop(): Promise<void> {
    const session = this.session
    if (!session) return Promise.resolve()
    if (session.stopPromise) return session.stopPromise
    session.stopPromise = new Promise<void>((resolve) => {
      session.finishStop = resolve
      const timer = setTimeout(() => {
        if (this.session === session) this.cancel()
      }, this.stopTimeoutMs)
      session.timers.add(timer)
    })
    return session.stopPromise
  }

  cancel(): void {
    const session = this.session
    this.session = null
    if (!session) return
    for (const timer of session.timers) clearTimeout(timer)
    session.timers.clear()
    session.finishStop?.()
  }
}
