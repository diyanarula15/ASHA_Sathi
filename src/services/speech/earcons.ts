import { useSyncExternalStore } from 'react';

export type EarconKind = 'start' | 'stop' | 'complete' | 'save' | 'error';

const SOUND_CUES_KEY = 'asha_sathi_sound_cues_v1';
const listeners = new Set<() => void>();

function readInitialEnabled(): boolean {
  try {
    return window.localStorage.getItem(SOUND_CUES_KEY) !== 'off';
  } catch {
    return true;
  }
}

let enabled = readInitialEnabled();
let sharedCtx: AudioContext | null = null;
let idleSuspendTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleSuspendTimer(): void {
  if (idleSuspendTimer !== null) {
    clearTimeout(idleSuspendTimer);
    idleSuspendTimer = null;
  }
}

function scheduleIdleSuspend(delayMs = 450): void {
  clearIdleSuspendTimer();
  idleSuspendTimer = setTimeout(() => {
    idleSuspendTimer = null;
    if (sharedCtx && sharedCtx.state === 'running') {
      void sharedCtx.suspend().catch(() => undefined);
    }
  }, delayMs);
}

/**
 * Suspend the shared earcon AudioContext before speech synthesis speaks so WebAudio
 * does not contend with AVSpeechSynthesizer on iOS Safari.
 */
export function suspendEarconAudio(): void {
  clearIdleSuspendTimer();
  if (sharedCtx && sharedCtx.state === 'running') {
    void sharedCtx.suspend().catch(() => undefined);
  }
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function isSoundCuesEnabled(): boolean {
  return enabled;
}

export function setSoundCuesEnabled(next: boolean): void {
  enabled = next;
  try {
    window.localStorage.setItem(SOUND_CUES_KEY, next ? 'on' : 'off');
  } catch {
    // Storage may be unavailable in private browsing or tests.
  }
  notify();
}

export function subscribeSoundCues(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSoundCues(): boolean {
  return useSyncExternalStore(subscribeSoundCues, isSoundCuesEnabled, () => true);
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  if (/jsdom/i.test(navigator.userAgent)) return null;
  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new Ctor();
  }
  return sharedCtx;
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType = 'sine',
): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  // Soft 6 ms attack + smooth exponential decay to avoid audible clicks.
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.015);
}

/**
 * Play a subtle, zero-asset synthesized acoustic cue (earcon) for voice and save milestones.
 * Safe no-op under jsdom, disabled sound preference, or restricted audio environments.
 */
export function playEarcon(kind: EarconKind): void {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    switch (kind) {
      case 'start':
        // Crisp rising fifth: mic opened and listening.
        scheduleTone(ctx, 587.33, 0, 0.075, 0.065);      // D5
        scheduleTone(ctx, 880.0, 0.055, 0.095, 0.07);    // A5
        break;
      case 'stop':
        // Gentle settling interval: recording ended, transcribing.
        scheduleTone(ctx, 783.99, 0, 0.07, 0.055);       // G5
        scheduleTone(ctx, 587.33, 0.055, 0.09, 0.055);   // D5
        break;
      case 'complete':
        // Clean luminous confirmation bell.
        scheduleTone(ctx, 880.0, 0, 0.13, 0.06);         // A5
        break;
      case 'save':
        // Warm major triad shimmer on durable visit save.
        scheduleTone(ctx, 523.25, 0, 0.14, 0.055);       // C5
        scheduleTone(ctx, 659.25, 0.055, 0.15, 0.06);    // E5
        scheduleTone(ctx, 783.99, 0.11, 0.19, 0.065);    // G5
        break;
      case 'error':
        // Muted low double-tap alert (never harsh).
        scheduleTone(ctx, 311.13, 0, 0.085, 0.055, 'triangle');     // Eb4
        scheduleTone(ctx, 277.18, 0.09, 0.11, 0.05, 'triangle');    // C#4
        break;
    }
    scheduleIdleSuspend();
  } catch {
    // Acoustic feedback is strictly optional; never disrupt recording or clinical flow.
  }
}
