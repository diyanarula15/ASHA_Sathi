/** Pure, StrictMode-safe capability check for 3D wireframe intro/portal transitions. */
export function canPlayWireSplash(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (/jsdom/i.test(navigator.userAgent)) return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  return true;
}
