import { RECOGNITION_LIMITS, type LiveRecognizer, type RecognitionErrorCode, type RecordingEndReason, type RecordingSnapshot } from './contracts';
import { restorePlaybackAudioSession, setBrowserAudioSessionType } from './audioSession';
import { recordSpeechDiagnostic as diagnostic } from './diagnostics';
import { checkLocalSpeech } from './localStatus';

type Stream = { getTracks(): Array<{ stop(): void }> };
type Options = Parameters<LiveRecognizer['start']>[0];
type Update = Parameters<LiveRecognizer['start']>[1];
const MAX_BYTES = 8 * 1024 * 1024;
const INFERENCE_MS = 120_000;
const UPLOAD_ERROR_CODES = new Set<RecognitionErrorCode>([
  'service-not-ready', 'audio-too-large', 'invalid-audio', 'service-not-allowed', 'network',
]);

export type LocalRecognizerDependencies = {
  recorder?: (stream: Stream) => MediaRecorder;
  upload?: (audio: Blob, signal: AbortSignal, context?: string) => Promise<string>;
  /** Tests may disable the optional energy indicator; never substitute fake recognized text. */
  monitor?: boolean;
};

async function upload(audio: Blob, signal: AbortSignal, context?: string): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': audio.type || 'audio/webm' };
  if (context) headers['X-Speech-Context'] = context;
  const response = await fetch('/api/speech/transcribe', {
    method: 'POST', headers, body: audio, signal,
  });
  if (!response.ok) {
    if (response.status === 503) void checkLocalSpeech();
    if (response.status === 503 || response.status === 429) throw new Error('service-not-ready');
    if (response.status === 413) throw new Error('audio-too-large');
    if (response.status === 400 || response.status === 415 || response.status === 422) throw new Error('invalid-audio');
    if (response.status === 403) throw new Error('service-not-allowed');
    throw new Error('network');
  }
  const result = await response.json() as { text?: unknown };
  if (typeof result.text !== 'string' || result.text.length > 16000) throw new Error('service-not-ready');
  return result.text.trim();
}

function recorder(stream: Stream): MediaRecorder {
  const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((type) => MediaRecorder.isTypeSupported(type));
  return new MediaRecorder(stream as MediaStream, mimeType ? { mimeType } : undefined);
}

/** One authorized stream, RAM-only audio, one final transcript through the existing controller. */
export function createLocalRecognizer(deps: LocalRecognizerDependencies = {}): LiveRecognizer {
  type Session = {
    options: Options; update: Update; snapshot: RecordingSnapshot; stream: Stream;
    recorder: MediaRecorder | null; chunks: Blob[]; bytes: number; started: number;
    abort: AbortController; timers: Array<ReturnType<typeof setTimeout>>;
    tick?: ReturnType<typeof setInterval>; meter?: ReturnType<typeof setInterval>;
    audioContext?: AudioContext; source?: MediaStreamAudioSourceNode;
    stoppedTracks: boolean; sent: boolean; lastSound: number | null;
  };
  let active: Session | null = null;

  function emit(s: Session, patch: Partial<RecordingSnapshot> = {}) {
    if (active !== s) return;
    s.snapshot = { ...s.snapshot, elapsedMs: Date.now() - s.started, ...patch };
    s.update(s.snapshot);
  }
  function stopTracks(s: Session) {
    if (s.stoppedTracks) return;
    s.stoppedTracks = true;
    s.stream.getTracks().forEach((track) => track.stop());
  }
  function closeAudioMonitor(s: Session) {
    clearInterval(s.meter);
    s.meter = undefined;
    s.source?.disconnect();
    s.source = undefined;
    if (s.audioContext) {
      const ctx = s.audioContext;
      s.audioContext = undefined;
      void ctx.close().catch(() => undefined);
    }
  }
  function stopAudioCapture(s: Session) {
    closeAudioMonitor(s);
    const hadOpenTracks = !s.stoppedTracks;
    stopTracks(s);
    if (hadOpenTracks) restorePlaybackAudioSession();
  }
  function release(s: Session) {
    s.timers.forEach(clearTimeout);
    clearInterval(s.tick);
    stopAudioCapture(s);
    if (s.recorder) {
      s.recorder.ondataavailable = null; s.recorder.onstart = null;
      s.recorder.onstop = null; s.recorder.onerror = null;
      if (s.recorder.state !== 'inactive') { try { s.recorder.stop(); } catch { /* Already stopping. */ } }
    }
    s.abort.abort();
    s.chunks.length = 0;
  }
  function finish(s: Session, patch: Partial<RecordingSnapshot>) {
    if (active !== s) return;
    active = null;
    release(s);
    s.snapshot = { ...s.snapshot, elapsedMs: Date.now() - s.started, soundDetected: null, audioLevel: 0, ...patch };
    s.update(s.snapshot);
  }
  function fail(s: Session, code: RecognitionErrorCode) {
    diagnostic('onerror', { code });
    finish(s, { status: 'error', endReason: 'error', error: { code, recoverable: true } });
  }
  async function transcribe(s: Session) {
    if (active !== s || s.sent) return;
    if (!s.options.isOnline()) { fail(s, 'offline'); return; }
    s.sent = true;
    s.timers.forEach(clearTimeout); s.timers.length = 0;
    // Release mic tracks + monitor AudioContext immediately before network transcription
    // so iOS Safari/Chrome exits PlayAndRecord earpiece routing before TTS plays back.
    stopAudioCapture(s);
    emit(s, { status: 'stopping', soundDetected: null, audioLevel: 0 });
    if (active !== s) return;
    if (!s.bytes) { fail(s, 'no-speech'); return; }
    const audio = new Blob(s.chunks, { type: s.recorder?.mimeType || s.chunks[0]?.type || 'audio/webm' });
    s.chunks.length = 0;
    s.timers.push(setTimeout(() => fail(s, 'network'), INFERENCE_MS));
    try {
      const text = await (deps.upload ?? upload)(audio, s.abort.signal, s.options.context);
      if (active !== s) return;
      if (!s.options.isOnline()) { fail(s, 'offline'); return; }
      if (!text) { fail(s, 'no-speech'); return; }
      finish(s, { status: 'completed', finalText: text, error: null });
    } catch (error) {
      if (active === s) {
        const message = error instanceof Error ? error.message : '';
        const code: RecognitionErrorCode = UPLOAD_ERROR_CODES.has(message as RecognitionErrorCode)
          ? message as RecognitionErrorCode : 'network';
        fail(s, code);
      }
    }
  }
  function stop(s: Session, reason: RecordingEndReason = 'stopped') {
    if (active !== s || s.snapshot.status === 'stopping') return;
    if (!s.recorder || s.snapshot.status === 'connecting' || s.recorder.state === 'inactive') {
      finish(s, { status: 'cancelled', endReason: 'cancelled', finalText: '', error: null });
      return;
    }
    s.timers.forEach(clearTimeout); s.timers.length = 0;
    clearInterval(s.meter);
    emit(s, { status: 'stopping', endReason: reason });
    if (active !== s) return;
    try { s.recorder.stop(); } catch { fail(s, 'audio-capture'); return; }
    s.timers.push(setTimeout(() => { if (!s.sent) fail(s, 'audio-capture'); }, 2000));
  }
  function monitor(s: Session) {
    if (deps.monitor === false || typeof AudioContext !== 'function') return;
    try {
      const context = new AudioContext();
      s.audioContext = context;
      s.source = context.createMediaStreamSource(s.stream as MediaStream);
      const analyser = context.createAnalyser(); analyser.fftSize = 512;
      s.source.connect(analyser);
      void context.resume().catch(() => undefined);
      const samples = new Float32Array(analyser.fftSize);
      const silenceMs = s.options.context === 'visit_summary'
        ? 5_000
        : s.options.context === 'confirmation'
          ? 1_600
          : s.options.context === 'assistant'
            ? 1_800
            : RECOGNITION_LIMITS.silenceMs;
      let noiseFloor: number | null = null;
      s.meter = setInterval(() => {
        if (active !== s || s.snapshot.status !== 'listening') return;
        if (!s.options.isOnline()) { fail(s, 'offline'); return; }
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i += 1) sumSq += samples[i]! * samples[i]!;
        const rms = Math.sqrt(sumSq / samples.length);
        if (noiseFloor === null) {
          noiseFloor = Math.min(rms, 0.005);
        } else {
          const currentThreshold = Math.min(0.03, Math.max(0.006, noiseFloor * 2.5));
          if (rms < noiseFloor) noiseFloor = noiseFloor * 0.8 + rms * 0.2;
          else if (rms <= currentThreshold) noiseFloor = noiseFloor * 0.95 + rms * 0.05;
        }
        const threshold = Math.min(0.03, Math.max(0.006, noiseFloor * 2.5));
        const sound = rms > threshold;
        const level = Math.min(1, Math.max(0, (rms - noiseFloor * 0.8) / 0.08));
        if (sound) s.lastSound = Date.now();
        const prevLevel = s.snapshot.audioLevel ?? 0;
        if (s.snapshot.soundDetected !== sound || Math.abs(level - prevLevel) > 0.06) {
          emit(s, { soundDetected: sound, audioLevel: Number(level.toFixed(2)) });
        }
        if (s.lastSound === null && Date.now() - s.started >= RECOGNITION_LIMITS.noSpeechMs) {
          diagnostic('no-speech-timeout');
          finish(s, { status: 'error', endReason: 'no-speech', error: { code: 'no-speech', recoverable: true } });
        } else if (s.lastSound !== null && Date.now() - s.lastSound >= silenceMs) {
          stop(s, 'silence');
        }
      }, 100);
    } catch { /* No audio-level estimate: retain explicit stop and the 60-second cap. */ }
  }
  function startWithStream(options: Options, update: Update, stream: Stream): boolean {
    if (active) { stream.getTracks().forEach((track) => track.stop()); return false; }
    const s: Session = {
      options, update, stream, recorder: null, chunks: [], bytes: 0, started: Date.now(),
      abort: new AbortController(), timers: [], stoppedTracks: false, sent: false, lastSound: null,
      snapshot: { recordingId: options.recordingId, status: 'connecting', finalText: '', interimText: '',
        soundDetected: null, elapsedMs: 0, runCount: 1, endReason: null, error: null, provider: 'local' },
    };
    active = s;
    setBrowserAudioSessionType('play-and-record');
    emit(s);
    if (active !== s || s.snapshot.status !== 'connecting') return false;
    try {
      const recording = (deps.recorder ?? recorder)(stream);
      s.recorder = recording;
      const deadline = setTimeout(() => fail(s, 'connection-timeout'), RECOGNITION_LIMITS.connectionMs);
      s.timers.push(deadline);
      recording.onstart = () => {
        if (active !== s || s.snapshot.status === 'stopping') return;
        clearTimeout(deadline);
        s.started = Date.now();
        diagnostic('onaudiostart');
        emit(s, { status: 'listening' });
        if (active !== s || s.snapshot.status !== 'listening') return;
        monitor(s);
        s.timers.push(setTimeout(() => stop(s, 'max-duration'), RECOGNITION_LIMITS.maxSessionMs));
      };
      recording.ondataavailable = (event) => {
        if (active !== s || !event.data.size) return;
        if (!s.options.isOnline()) { fail(s, 'offline'); return; }
        s.bytes += event.data.size;
        if (s.bytes > MAX_BYTES) { fail(s, 'audio-too-large'); return; }
        s.chunks.push(event.data);
      };
      recording.onerror = () => fail(s, 'audio-capture');
      recording.onstop = () => { if (active === s) void transcribe(s); };
      recording.start(1000);
      if (active !== s) return false;
      s.tick = setInterval(() => {
        if (active !== s) return;
        if (!s.options.isOnline()) { fail(s, 'offline'); return; }
        emit(s);
      }, 1000);
      return active === s;
    } catch { fail(s, 'audio-capture'); return false; }
  }
  return {
    start(options, update) {
      update({ recordingId: options.recordingId, status: 'error', finalText: '', interimText: '', soundDetected: null,
        elapsedMs: 0, runCount: 0, endReason: 'error', error: { code: 'audio-capture', recoverable: true }, provider: 'local' });
      return false;
    },
    startWithStream,
    stop: () => { if (active) stop(active); },
    cancel: () => { if (active) finish(active, { status: 'cancelled', endReason: 'cancelled', finalText: '', error: null }); },
    isActive: () => active !== null,
  };
}
