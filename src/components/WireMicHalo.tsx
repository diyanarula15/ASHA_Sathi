import { useEffect, useRef } from 'react';
import { useTheme } from '../app/theme';

export type MicHaloState = 'idle' | 'connecting' | 'listening' | 'processing' | 'completed' | 'error';

type Vec3 = [number, number, number];

/** Build an icosahedron (12 vertices, 30 edges) for the signature faceted geometric halo. */
function icosahedron(): { verts: Vec3[]; edges: [number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const verts: Vec3[] = raw.map(([x, y, z]) => {
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  });
  const faces: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const edgeSet = new Set<string>();
  const add = (a: number, b: number) => edgeSet.add(a < b ? `${a}-${b}` : `${b}-${a}`);
  for (const [a, b, c] of faces) { add(a, b); add(b, c); add(c, a); }
  const edges = [...edgeSet].map((k) => k.split('-').map(Number) as [number, number]);
  return { verts, edges };
}

/** Outer lightweight decagonal/octahedral cage for layered geometric depth matching the voice hero mark. */
function outerCage(): { verts: Vec3[]; edges: [number, number][] } {
  const verts: Vec3[] = [];
  const rings = [
    { y: 0.72, r: 0.68, n: 6, phase: 0 },
    { y: 0.0, r: 1.0, n: 6, phase: Math.PI / 6 },
    { y: -0.72, r: 0.68, n: 6, phase: 0 },
  ];
  for (const ring of rings) {
    for (let i = 0; i < ring.n; i += 1) {
      const a = (i / ring.n) * Math.PI * 2 + ring.phase;
      verts.push([Math.cos(a) * ring.r, ring.y, Math.sin(a) * ring.r]);
    }
  }
  const edges: [number, number][] = [];
  // Horizontal ring edges + diagonal triangulation between rings
  for (let i = 0; i < 6; i += 1) {
    const next = (i + 1) % 6;
    edges.push([i, next], [6 + i, 6 + next], [12 + i, 12 + next]);
    edges.push([i, 6 + i], [next, 6 + i]);
    edges.push([12 + i, 6 + i], [12 + next, 6 + i]);
  }
  return { verts, edges };
}

const INNER = icosahedron();
const OUTER = outerCage();
const NODE_INDICES = [0, 3, 5, 9];

/**
 * Signature 6-state 3D rotating wireframe halo behind the ASHA Sathi microphone:
 * - idle: calm continuous slow 3D geometric rotation
 * - connecting: wireframe edges progressively assemble inward
 * - listening: expands and responds organically to live microphone audioLevel / soundDetected
 * - processing: geometry contracts inward and rotates briskly
 * - completed: settles into a crisp blue halo frame
 * - error: motion stops immediately with muted coral wireframe
 */
export function WireMicHalo({
  state,
  audioLevel = 0,
  soundDetected = null,
  size = 236,
}: {
  state: MicHaloState;
  audioLevel?: number;
  soundDetected?: boolean | null;
  size?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  const liveRef = useRef({ state, audioLevel, soundDetected, enteredAt: performance.now() });

  useEffect(() => {
    const prev = liveRef.current;
    const stateChanged = prev.state !== state;
    liveRef.current = {
      state,
      audioLevel,
      soundDetected,
      enteredAt: stateChanged ? performance.now() : prev.enteredAt,
    };
  }, [state, audioLevel, soundDetected]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || /jsdom/i.test(navigator.userAgent)) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let raf = 0;
    let yaw = 0.4;
    let pitch = -0.34;
    let smoothLevel = 0;
    let smoothScale = 1;
    let lastTs = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const { state: curState, audioLevel: rawLevel, soundDetected: sound, enteredAt } = liveRef.current;
      const elapsedInState = Math.max(0, (now - enteredAt) / 1000);

      const css = getComputedStyle(canvas);
      const ink = css.getPropertyValue('--color-ink').trim() || '#1F1D1A';
      const accent = css.getPropertyValue('--color-accent').trim() || '#2F4BE8';
      const coral = css.getPropertyValue('--color-coral').trim() || '#A3301D';

      // Target reactive energy & scale per state
      const measured = rawLevel > 0.01 ? rawLevel : sound ? 0.55 + Math.sin(now * 0.009) * 0.2 : 0.12;
      const targetLevel = curState === 'listening' ? measured : 0;
      smoothLevel += (targetLevel - smoothLevel) * Math.min(1, dt * 10);

      const targetScale = curState === 'processing'
        ? 0.86
        : curState === 'listening'
          ? 1.03 + smoothLevel * 0.12
          : curState === 'completed'
            ? 0.94
            : 1.0;
      smoothScale += (targetScale - smoothScale) * Math.min(1, dt * 7);

      // Angular velocity by state (error halts completely)
      const speed = reducedMotion || curState === 'error'
        ? 0
        : curState === 'processing'
          ? 1.35
          : curState === 'listening'
            ? 0.52 + smoothLevel * 0.75
            : curState === 'connecting'
              ? 0.65
              : curState === 'completed'
                ? 0.14
                : 0.24;
      yaw += dt * speed;
      pitch = -0.34 + (reducedMotion || curState === 'error' ? 0 : Math.sin(yaw * 0.7) * 0.14);

      const c = size / 2;
      const baseR = size * 0.405 * smoothScale;

      const project = ([x, y, z]: Vec3, yRot: number, xRot: number, radius: number): Vec3 => {
        const cy = Math.cos(yRot), sy = Math.sin(yRot);
        const cx = Math.cos(xRot), sx = Math.sin(xRot);
        const x1 = x * cy + z * sy;
        const z1 = -x * sy + z * cy;
        const y2 = y * cx - z1 * sx;
        const z2 = y * sx + z1 * cx;
        const p = 3.6 / (3.6 + z2);
        return [c + x1 * radius * p, c - y2 * radius * p, z2];
      };

      ctx.clearRect(0, 0, size, size);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const primaryStroke = curState === 'error' ? coral : accent;
      // Connecting state progressively assembles edges over ~0.9s
      const assembleProgress = curState === 'connecting' && !reducedMotion
        ? Math.min(1, 0.18 + elapsedInState / 0.85)
        : 1;

      // 1. Subtle curved orbital loops (like the reference sketch's graceful ellipses)
      const orbitCount = 2;
      for (let o = 0; o < orbitCount; o += 1) {
        const tilt = o === 0 ? 0.42 : -0.58;
        const orbitYaw = yaw * (o === 0 ? 0.65 : -0.5) + o * 1.1;
        ctx.strokeStyle = o === 0 ? ink : primaryStroke;
        ctx.lineWidth = o === 0 ? 1 : 1.15;
        ctx.globalAlpha = (o === 0 ? 0.22 : 0.34 + smoothLevel * 0.2) * assembleProgress;
        ctx.beginPath();
        const steps = 64;
        for (let i = 0; i <= steps; i += 1) {
          const k = (i / steps) * Math.PI * 2;
          const pt = project([Math.cos(k) * 1.08, Math.sin(k) * 0.26, Math.sin(k) * 1.08], orbitYaw, tilt, baseR);
          if (i === 0) ctx.moveTo(pt[0], pt[1]);
          else ctx.lineTo(pt[0], pt[1]);
        }
        ctx.stroke();
      }

      // 2. Outer geometric charcoal cage
      const outerPts = OUTER.verts.map((v) => project(v, -yaw * 0.62, pitch * 0.85, baseR * 1.04));
      const outerVisibleCount = Math.ceil(OUTER.edges.length * assembleProgress);
      ctx.strokeStyle = curState === 'error' ? coral : ink;
      for (let idx = 0; idx < outerVisibleCount; idx += 1) {
        const [aIdx, bIdx] = OUTER.edges[idx]!;
        const a = outerPts[aIdx]!;
        const b = outerPts[bIdx]!;
        const front = (1 - (a[2] + b[2]) / 2) / 2;
        ctx.globalAlpha = (curState === 'error' ? 0.18 : 0.14) + front * 0.24;
        ctx.lineWidth = 0.85 + front * 0.45;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }

      // 3. Inner electric-blue faceted icosahedron
      const innerR = baseR * (curState === 'processing' ? 0.88 : 0.92);
      const innerPts = INNER.verts.map((v) => project(v, yaw, pitch, innerR));
      const innerVisibleCount = Math.ceil(INNER.edges.length * assembleProgress);
      ctx.strokeStyle = primaryStroke;
      for (let idx = 0; idx < innerVisibleCount; idx += 1) {
        const [aIdx, bIdx] = INNER.edges[idx]!;
        const a = innerPts[aIdx]!;
        const b = innerPts[bIdx]!;
        const front = (1 - (a[2] + b[2]) / 2) / 2;
        ctx.globalAlpha = 0.22 + front * (0.58 + smoothLevel * 0.18);
        ctx.lineWidth = 1.0 + front * (0.85 + smoothLevel * 0.4);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }

      // 4. Electric-blue glowing vertex nodes at key geodesic intersections
      ctx.fillStyle = primaryStroke;
      for (const nodeIdx of NODE_INDICES) {
        const pt = innerPts[nodeIdx];
        if (!pt) continue;
        const front = (1 - pt[2]) / 2;
        const dotR = (2.6 + front * 1.4 + smoothLevel * 1.4) * assembleProgress;
        ctx.globalAlpha = (0.14 + smoothLevel * 0.18) * front;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], dotR * 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = (0.5 + front * 0.5) * assembleProgress;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      if (!reducedMotion && !document.hidden && curState !== 'error') {
        raf = requestAnimationFrame(draw);
      }
    };

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reducedMotion && liveRef.current.state !== 'error') {
        lastTs = performance.now();
        raf = requestAnimationFrame(draw);
      }
    };

    draw(performance.now());
    if (!reducedMotion) document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [size, theme, state]);

  return (
    <canvas
      ref={canvasRef}
      className={`wire-mic-halo wire-mic-halo--${state}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
