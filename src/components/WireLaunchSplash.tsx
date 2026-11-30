import { useEffect, useRef, useState } from 'react';
import { hi } from '../i18n';
import { useLang } from '../i18n/locale';
import { canPlayWireSplash } from './wireSplashSupport';

type Vec = [number, number, number];

export type WireSplashMode = 'launch' | 'welcome';

type Props = {
  /** 'launch' plays when Sign-In opens; 'welcome' plays on the Sign-In -> Home transition. */
  mode?: WireSplashMode;
  /** Signed-in ASHA name displayed during the post-login 'welcome' portal transition. */
  personName?: string;
  /** Fired right as the wireframe finishes zooming out so the underlying screen can smoothly fade in. */
  onReveal?: () => void;
  onDone?: () => void;
};

/** Subdivided icosahedron (42 vertices, 120 edges) matching WireLogo's signature geodesic sphere. */
function buildGeodesic(): { verts: Vec[]; edges: [number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts: Vec[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const norm = (v: Vec): Vec => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  for (let i = 0; i < verts.length; i += 1) verts[i] = norm(verts[i]!);
  const faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const mid = new Map<string, number>();
  const midpoint = (a: number, b: number) => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    const cached = mid.get(key);
    if (cached !== undefined) return cached;
    const p = verts[a]!;
    const q = verts[b]!;
    const idx = verts.push(norm([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2])) - 1;
    mid.set(key, idx);
    return idx;
  };
  const edgeSet = new Set<string>();
  const addEdge = (a: number, b: number) => edgeSet.add(a < b ? `${a}-${b}` : `${b}-${a}`);
  for (const [a, b, c] of faces) {
    const ab = midpoint(a, b);
    const bc = midpoint(b, c);
    const ca = midpoint(c, a);
    for (const [x, y, z] of [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]] as [number, number, number][]) {
      addEdge(x, y);
      addEdge(y, z);
      addEdge(z, x);
    }
  }
  return {
    verts,
    edges: [...edgeSet].map((key) => key.split('-').map(Number) as [number, number]),
  };
}

const SPHERE = buildGeodesic();
const W = 0.14;
const L = 0.42;
const CROSS: [number, number][] = [
  [-W, L], [W, L], [W, W], [L, W], [L, -W], [W, -W],
  [W, -L], [-W, -L], [-W, -W], [-L, -W], [-L, W], [-W, W],
];

type Timing = {
  bloomEnd: number;
  holdEnd: number;
  zoomEnd: number;
  revealStart: number;
  total: number;
};

const TIMINGS: Record<WireSplashMode, Timing> = {
  // Bloom -> calm rotate -> zoom out cleanly on opaque canvas -> cross-dissolve veil as Login fades in
  launch: { bloomEnd: 480, holdEnd: 940, zoomEnd: 1380, revealStart: 1260, total: 1680 },
  // Faster, kinetic portal zoom into Home -> cross-dissolve veil as Today fades in
  welcome: { bloomEnd: 340, holdEnd: 740, zoomEnd: 1140, revealStart: 1030, total: 1420 },
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeOutQuart = (x: number) => 1 - Math.pow(1 - clamp01(x), 4);
const easeInCubic = (x: number) => {
  const c = clamp01(x);
  return c * c * c;
};
const easeInOutCubic = (x: number) => {
  const c = clamp01(x);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};

/**
 * Choreographed 60fps 3D geodesic wireframe transition with zero double-wireframe overlap:
 *   1. Bloom & rotate on an opaque buttercream veil
 *   2. Cross & title dissolve first while the wireframe zooms smoothly outward to 0 alpha
 *   3. Once the wireframe has cleared, the veil cross-dissolves as the page underneath fades & lifts into view
 */
export function WireLaunchSplash({ mode = 'launch', personName, onReveal, onDone }: Props) {
  useLang();
  const [visible, setVisible] = useState<boolean>(() => canPlayWireSplash());
  const overlayRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callbacksRef = useRef({ onReveal, onDone });
  useEffect(() => {
    callbacksRef.current = { onReveal, onDone };
  }, [onReveal, onDone]);

  useEffect(() => {
    if (!visible) {
      callbacksRef.current.onReveal?.();
      callbacksRef.current.onDone?.();
      return;
    }
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    const brand = brandRef.current;
    if (!canvas || !overlay) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      callbacksRef.current.onReveal?.();
      callbacksRef.current.onDone?.();
      return;
    }

    const timing = TIMINGS[mode];
    const isWelcome = mode === 'welcome';
    let rafId = 0;
    let startedAt: number | null = null;
    let revealed = false;
    let finished = false;
    let viewW = 1;
    let viewH = 1;
    let lastDpr = 0;
    let ink = '#1F1D1A';
    let accent = '#2F4BE8';

    const syncMetrics = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const nextW = rect.width > 1 ? rect.width : Math.max(1, window.innerWidth);
      const nextH = rect.height > 1 ? rect.height : Math.max(1, window.innerHeight);
      const targetPixelW = Math.max(1, Math.round(nextW * dpr));
      const targetPixelH = Math.max(1, Math.round(nextH * dpr));
      if (canvas.width !== targetPixelW || canvas.height !== targetPixelH || dpr !== lastDpr) {
        viewW = nextW;
        viewH = nextH;
        lastDpr = dpr;
        canvas.width = targetPixelW;
        canvas.height = targetPixelH;
        // Exact per-axis scale guarantees 1:1 square pixels even during iOS keyboard / Safari bar shifts.
        ctx.setTransform(targetPixelW / viewW, 0, 0, targetPixelH / viewH, 0, 0);
      }
      const css = getComputedStyle(canvas);
      ink = css.getPropertyValue('--color-ink').trim() || '#1F1D1A';
      accent = css.getPropertyValue('--color-accent').trim() || '#2F4BE8';
    };
    syncMetrics();
    window.addEventListener('resize', syncMetrics);
    window.visualViewport?.addEventListener('resize', syncMetrics);
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncMetrics) : null;
    resizeObserver?.observe(canvas);

    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(rafId);
      if (!revealed) {
        revealed = true;
        callbacksRef.current.onReveal?.();
      }
      setVisible(false);
      callbacksRef.current.onDone?.();
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') finish();
    };
    window.addEventListener('keydown', onKey);

    const draw = (now: number) => {
      if (startedAt === null) startedAt = now;
      const elapsed = now - startedAt;

      if (elapsed >= timing.total) {
        finish();
        return;
      }

      if (!revealed && elapsed >= timing.revealStart) {
        revealed = true;
        overlay.style.pointerEvents = 'none';
        callbacksRef.current.onReveal?.();
      }

      // Smooth GPU-only opacity & transform curves (zero mid-flight React re-renders)
      const bloomT = clamp01(elapsed / timing.bloomEnd);
      const zoomT = elapsed <= timing.holdEnd
        ? 0
        : clamp01((elapsed - timing.holdEnd) / (timing.zoomEnd - timing.holdEnd));
      const veilT = elapsed <= timing.revealStart
        ? 0
        : clamp01((elapsed - timing.revealStart) / (timing.total - timing.revealStart));

      // Keep veil completely opaque while wireframe zooms out; smoothly dissolve once wireframe has cleared
      overlay.style.opacity = String(1 - easeInOutCubic(veilT));

      // Brand enters softly during bloom and dissolves EARLY at the start of zoom-out
      if (brand) {
        const brandIn = easeOutQuart((elapsed - (isWelcome ? 60 : 120)) / 360);
        const brandOut = zoomT > 0 ? 1 - easeOutQuart(zoomT / 0.42) : 1;
        const brandAlpha = brandIn * brandOut;
        const yOffset = (1 - brandIn) * 10 - (1 - brandOut) * 10;
        brand.style.opacity = String(brandAlpha);
        brand.style.transform = `translate3d(0, ${yOffset.toFixed(2)}px, 0)`;
      }

      // Wireframe fades out completely BEFORE veil reveals the underlying screen -> zero overlap!
      const wireFadeOut = zoomT > 0 ? Math.max(0, 1 - easeInOutCubic(clamp01((zoomT - 0.12) / 0.82))) : 1;
      const masterAlpha = easeOutQuart(bloomT) * wireFadeOut;

      // Re-sync backing buffer if iOS Safari address bar or soft keyboard resized the fixed layer mid-flight.
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1 && (Math.abs(rect.width - viewW) >= 0.5 || Math.abs(rect.height - viewH) >= 0.5)) {
        syncMetrics();
      }

      ctx.clearRect(0, 0, viewW, viewH);
      if (masterAlpha > 0.005) {
        const cx = viewW / 2;
        const cy = viewH * 0.43;
        // Clamp base radius so desktop viewports look just as balanced as phones.
        const baseR = Math.min(Math.min(viewW, viewH) * 0.175, 118);
        const sphereScale = (isWelcome ? 0.34 : 0.2)
          + easeOutQuart(bloomT) * (isWelcome ? 0.66 : 0.8)
          + easeInCubic(zoomT) * (isWelcome ? 2.6 : 2.4);
        const radius = baseR * sphereScale;
        const yaw = elapsed * (isWelcome ? 0.0011 : 0.00075) + easeInCubic(zoomT) * 0.85;
        const pitch = -0.36 + Math.sin(elapsed * 0.0015) * 0.08;
        const sway = Math.sin(elapsed * 0.0018) * 0.3;

        const project = ([x, y, z]: Vec, rotY: number, rotX = pitch): [number, number, number] => {
          const cyr = Math.cos(rotY);
          const syr = Math.sin(rotY);
          const cxr = Math.cos(rotX);
          const sxr = Math.sin(rotX);
          const x1 = x * cyr + z * syr;
          const z1 = -x * syr + z * cyr;
          const y2 = y * cxr - z1 * sxr;
          const z2 = y * sxr + z1 * cxr;
          const persp = 3.2 / (3.2 + z2);
          return [cx + x1 * radius * persp, cy - y2 * radius * persp, z2];
        };

        ctx.lineCap = 'round';

        // Welcome mode adds an expanding electric-blue radial ripple
        if (isWelcome) {
          const waveR = baseR * (0.72 + easeOutQuart(bloomT) * 0.78 + easeInCubic(zoomT) * 3.1);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.3;
          ctx.globalAlpha = masterAlpha * 0.28;
          ctx.beginPath();
          ctx.arc(cx, cy, waveR, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Geodesic wireframe edges sorted back-to-front
        const pts = SPHERE.verts.map((v) => project(v, yaw));
        const edges = SPHERE.edges
          .map(([a, b]) => ({ a: pts[a]!, b: pts[b]!, z: (pts[a]![2] + pts[b]![2]) / 2 }))
          .sort((m, n) => n.z - m.z);

        for (let idx = 0; idx < edges.length; idx += 1) {
          const { a, b, z } = edges[idx]!;
          const front = (1 - z) / 2;
          const isAccentEdge = isWelcome ? idx % 4 === 0 : idx % 6 === 0;
          ctx.strokeStyle = isAccentEdge ? accent : ink;
          ctx.globalAlpha = masterAlpha * (isAccentEdge ? 0.24 + front * 0.54 : 0.08 + front * 0.38);
          ctx.lineWidth = (isAccentEdge ? 0.9 : 0.55) + front * 0.75;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
        }

        // Luminous front vertices
        for (let i = 0; i < pts.length; i += 1) {
          const [x, y, z] = pts[i]!;
          if (z > 0.15) continue;
          const isNodeAccent = isWelcome ? i % 3 === 0 : i % 5 === 0;
          ctx.fillStyle = isNodeAccent ? accent : ink;
          ctx.globalAlpha = masterAlpha * (0.28 + (-z) * 0.55);
          ctx.beginPath();
          ctx.arc(x, y, isNodeAccent ? 2.2 : 1.3, 0, Math.PI * 2);
          ctx.fill();
        }

        // Orbital ring(s) + travelling satellite beacon(s)
        const orbitConfigs = isWelcome
          ? [
              { r: 1.24, tiltY: 0.55, tiltX: -0.32, speed: 0.0028 },
              { r: 1.42, tiltY: -0.75, tiltX: 0.46, speed: -0.0022 },
            ]
          : [{ r: 1.24, tiltY: 0.55, tiltX: -0.32, speed: 0.0022 }];

        for (const cfg of orbitConfigs) {
          const orbit = (k: number): Vec => [Math.cos(k) * cfg.r, Math.sin(k) * 0.22, Math.sin(k) * cfg.r];
          const orbitSteps = Math.max(2, Math.round(96 * easeOutQuart(bloomT)));
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.2;
          ctx.globalAlpha = masterAlpha * 0.5;
          ctx.beginPath();
          for (let i = 0; i <= orbitSteps; i += 1) {
            const [x, y] = project(orbit((i / 96) * Math.PI * 2), cfg.tiltY, cfg.tiltX);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();

          const sat = project(orbit(elapsed * cfg.speed), cfg.tiltY, cfg.tiltX);
          if (sat[2] < 0.35) {
            ctx.fillStyle = accent;
            ctx.globalAlpha = masterAlpha * 0.22;
            ctx.beginPath();
            ctx.arc(sat[0], sat[1], 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = masterAlpha;
            ctx.beginPath();
            ctx.arc(sat[0], sat[1], 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Central medical cross fades out EARLY (before zoom gets large) so it never stretches across text
        const crossFade = zoomT > 0 ? Math.max(0, 1 - easeOutQuart(zoomT / 0.32)) : 1;
        const crossAlpha = easeOutQuart(bloomT) * crossFade;
        if (crossAlpha > 0.02) {
          const crossScale = 0.55 + easeOutQuart(bloomT) * 0.45;
          const face = (depth: number) => CROSS.map(([x, y]) => project([x * crossScale, y * crossScale, depth], sway, -0.12));
          const frontFace = face(-0.07);
          const backFace = face(0.07);
          ctx.strokeStyle = accent;
          ctx.globalAlpha = crossAlpha * 0.32;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          backFace.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
          ctx.stroke();

          ctx.beginPath();
          frontFace.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
          ctx.fillStyle = accent;
          ctx.globalAlpha = crossAlpha * 0.14;
          ctx.fill();
          ctx.globalAlpha = crossAlpha;
          ctx.lineWidth = 1.85;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncMetrics);
      window.visualViewport?.removeEventListener('resize', syncMetrics);
      window.removeEventListener('keydown', onKey);
    };
  }, [mode, visible]);

  if (!visible) return null;

  const firstName = personName?.trim().split(/\s+/)[0] || '';
  const heading = mode === 'welcome' && firstName ? `${hi.hello}, ${firstName}` : hi.brandHindi;
  const subtitle = mode === 'welcome' ? hi.openingTodayVisits : hi.tagline;

  return (
    <div
      ref={overlayRef}
      className={`wire-splash wire-splash--${mode}`}
      data-testid="wire-launch-splash"
      data-splash-mode={mode}
      role="presentation"
      onClick={() => {
        callbacksRef.current.onReveal?.();
        setVisible(false);
        callbacksRef.current.onDone?.();
      }}
    >
      <canvas ref={canvasRef} className="wire-splash-canvas" aria-hidden="true" />
      <div ref={brandRef} className="wire-splash-brand" aria-hidden="true">
        <p className="wire-splash-title notranslate" translate="no">{heading}</p>
        <p className="wire-splash-tagline">{subtitle}</p>
        <span className="wire-splash-bar"><span /></span>
      </div>
    </div>
  );
}
