/**
 * Coordinates WebKit / iOS audio sessions across Safari (navigator.audioSession, iOS 16.4+)
 * and iOS Chrome / WKWebView (silent HTMLAudio playback kick) so microphone capture does not
 * leave speech playback routed to the quiet earpiece or muted by the hardware Silent switch.
 */
export type BrowserAudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record';

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: { type: BrowserAudioSessionType };
}

// 50ms of 16-bit 8kHz mono all-zero PCM silence (0 dB amplitude, no click/pop).
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSAD' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

let captureTouchedSession = false;
let silentAudio: HTMLAudioElement | null = null;
let silentAudioUnlocked = false;

export function isIOSWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/jsdom/i.test(ua)) return false;
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  // iPadOS Safari/Chrome reports Macintosh with touch points > 1.
  return navigator.platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
}

function getSilentAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio !== 'function') return null;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) return null;
  if (!silentAudio) {
    try {
      const audio = new Audio(SILENT_WAV_DATA_URI);
      audio.preload = 'auto';
      audio.muted = false;
      audio.volume = 1;
      (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      audio.setAttribute('playsinline', '');
      silentAudio = audio;
    } catch {
      return null;
    }
  }
  return silentAudio;
}

function playSilentPlaybackKick(): void {
  const audio = getSilentAudio();
  if (!audio) return;
  try {
    audio.currentTime = 0;
  } catch {
    // currentTime may not be seekable before initial load; safe to ignore.
  }
  try {
    const result = audio.play();
    if (result && typeof result.then === 'function') {
      void result.then(() => { silentAudioUnlocked = true; }, () => undefined);
    } else {
      silentAudioUnlocked = true;
    }
  } catch {
    // Restricted playback environment; speech synthesis still runs independently.
  }
}

export function setBrowserAudioSessionType(type: BrowserAudioSessionType): void {
  if (typeof navigator === 'undefined') return;
  const session = (navigator as NavigatorWithAudioSession).audioSession;
  if (!session) return;
  try {
    if (type === 'play-and-record') {
      captureTouchedSession = true;
      session.type = type;
      return;
    }
    // Always re-assign when transitioning back from mic capture so iOS WebKit
    // reliably restores AVAudioSessionCategoryPlayback on the main loudspeaker.
    if (captureTouchedSession || session.type !== type) {
      session.type = type;
      if (type === 'playback') captureTouchedSession = false;
    }
  } catch {
    // Unsupported session type or restricted browser context — fail open without throwing.
  }
}

/**
 * Call synchronously inside a user tap on iOS (Safari & Chrome) to prime loudspeaker playback
 * and lift iOS AVAudioSession out of Ambient/Silent-switch mode.
 */
export function unlockPlaybackAudioSession(): void {
  setBrowserAudioSessionType('playback');
  if (isIOSWebKit()) {
    playSilentPlaybackKick();
  }
}

/**
 * Call immediately when microphone capture ends so iOS (Safari & Chrome) exits PlayAndRecord
 * earpiece routing well before assistant speech playback starts.
 */
export function restorePlaybackAudioSession(): void {
  setBrowserAudioSessionType('playback');
  if (isIOSWebKit() && silentAudioUnlocked) {
    playSilentPlaybackKick();
  }
}

export function resetAudioSessionStateForTests(): void {
  captureTouchedSession = false;
  silentAudio = null;
  silentAudioUnlocked = false;
}
