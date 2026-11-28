import { flushSync } from 'react-dom';

const POINTS = 72;
const FRAMES = 24;
const DURATION = 1500; // slow enough to read as liquid spreading, not a flash

/** A circle whose edge ripples like spreading water: radius r, wobble amplitude a, phase p. */
function liquidPolygon(cx: number, cy: number, r: number, a: number, p: number): string {
  const pts: string[] = [];
  for (let i = 0; i < POINTS; i++) {
    const t = (i / POINTS) * Math.PI * 2;
    const wobble = Math.sin(t * 5 + p) * 0.6 + Math.sin(t * 9 - p * 1.7) * 0.4;
    const rr = Math.max(0, r + a * wobble);
    pts.push(`${(cx + Math.cos(t) * rr).toFixed(1)}px ${(cy + Math.sin(t) * rr).toFixed(1)}px`);
  }
  return `polygon(${pts.join(',')})`;
}

/**
 * Applies a UI change (theme or language) and reveals the new interface as liquid spilling out of `origin`.
 * Falls back to an instant change without View Transitions or with reduced motion.
 */
export function spillFrom(origin: HTMLElement | null, change: () => void): void {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
  if (!doc.startViewTransition || !origin || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    flushSync(change);
    return;
  }
  const box = origin.getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const end = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy)) * 1.15;
  const transition = doc.startViewTransition(() => flushSync(change));
  transition.ready.then(() => {
    const frames = Array.from({ length: FRAMES + 1 }, (_, i) => {
      const k = i / FRAMES;
      // Ease in-out: the spill gathers, flows across the screen, then settles.
      const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      // The edge wobbles most mid-spill and settles flat as the liquid fills the screen.
      const amp = Math.sin(Math.PI * k) * Math.min(42, end * 0.06) + (k < 1 ? 4 : 0);
      return { clipPath: liquidPolygon(cx, cy, eased * end, amp, k * Math.PI * 3) };
    });
    document.documentElement.animate(frames, { duration: DURATION, easing: 'linear', pseudoElement: '::view-transition-new(root)' });
  }).catch(() => { /* transition skipped; the change is already applied */ });
}
