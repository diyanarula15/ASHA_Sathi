import { useEffect, useRef } from 'react';
import { useTheme } from '../app/theme';

type Vec = [number, number, number];

/** Geodesic sphere: an icosahedron subdivided once (42 vertices, 120 edges). */
function geodesic(): { verts: Vec[]; edges: [number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts: Vec[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  const norm = (v: Vec): Vec => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
  verts.forEach((v, i) => { verts[i] = norm(v); });
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const mid = new Map<string, number>();
  const midpoint = (a: number, b: number) => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    let i = mid.get(key);
    if (i === undefined) {
      const p = verts[a]!, q = verts[b]!;
      i = verts.push(norm([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2])) - 1;
      mid.set(key, i);
    }
    return i;
  };
  const edges = new Set<string>();
  const edge = (a: number, b: number) => edges.add(a < b ? `${a}-${b}` : `${b}-${a}`);
  for (const [a, b, c] of faces as [number, number, number][]) {
    const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
    for (const [x, y, z] of [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]] as [number, number, number][]) { edge(x, y); edge(y, z); edge(z, x); }
  }
  return { verts, edges: [...edges].map((key) => key.split('-').map(Number) as [number, number]) };
}

const SPHERE = geodesic();
const W = 0.15, L = 0.44, D = 0.08;
const CROSS: [number, number][] = [[-W, L], [W, L], [W, W], [L, W], [L, -W], [W, -W], [W, -L], [-W, -L], [-W, -W], [-L, -W], [-L, W], [-W, W]];

/**
 * The ASHA Sathi mark: a rotating geodesic "care sphere" with a medical cross at its heart and an orbiting
 * satellite. Colours come from CSS tokens each frame, so it follows theme changes. Static under reduced motion.
 */
export function WireLogo({ size = 200, animate = true }: { size?: number; animate?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useTheme(); // a still mark redraws in the new colours
  useEffect(() => {
    const canvas = ref.current;
    // jsdom has no 2D canvas (it logs on getContext); the mark is decorative, so skip it there.
    if (!canvas || /jsdom/i.test(navigator.userAgent)) return;
    const ctx = canvas.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const still = !animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fine = size >= 80; // small marks drop the faint back edges and nodes so they stay crisp
    let frame = 0;

    const draw = (time: number) => {
      const css = getComputedStyle(canvas);
      const ink = css.getPropertyValue('--color-ink').trim() || '#1F1D1A';
      const accent = css.getPropertyValue('--color-accent').trim() || '#2F4BE8';
      const c = size / 2, R = size * 0.36;
      const ay = time * 0.00035, tilt = -0.42, sway = Math.sin(time * 0.0009) * 0.45;
      const project = ([x, y, z]: Vec, yaw: number, pitch = tilt): [number, number, number] => {
        const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
        const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
        const y2 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
        const p = 3.4 / (3.4 + z2);
        return [c + x1 * R * p, c - y2 * R * p, z2];
      };
      ctx.clearRect(0, 0, size, size);
      ctx.lineCap = 'round';

      // Sphere edges, back to front, with depth-graded weight and opacity.
      const pts = SPHERE.verts.map((v) => project(v, ay));
      const edges = SPHERE.edges.map(([a, b]) => ({ a: pts[a]!, b: pts[b]!, z: (pts[a]![2] + pts[b]![2]) / 2 })).sort((m, n) => n.z - m.z);
      ctx.strokeStyle = ink;
      for (const { a, b, z } of edges) {
        const front = (1 - z) / 2; // 0 back … 1 front
        if (!fine && front < 0.45) continue;
        ctx.globalAlpha = 0.08 + front * 0.5;
        ctx.lineWidth = (fine ? 0.5 : 0.8) + front * (fine ? 0.9 : 0.6);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
      if (fine) {
        ctx.fillStyle = ink;
        for (const [x, y, z] of pts) {
          if (z > 0.1) continue;
          ctx.globalAlpha = 0.35 + (-z) * 0.5;
          ctx.beginPath(); ctx.arc(x, y, 1.3, 0, Math.PI * 2); ctx.fill();
        }
      }

      // Orbit ring with a travelling satellite.
      const orbit = (k: number): Vec => [Math.cos(k) * 1.22, Math.sin(k) * 0.18, Math.sin(k) * 1.22];
      ctx.strokeStyle = accent; ctx.lineWidth = fine ? 1 : 1.2;
      ctx.globalAlpha = 0.45; ctx.beginPath();
      for (let i = 0; i <= 96; i++) { const [x, y] = project(orbit((i / 96) * Math.PI * 2), 0.5, -0.32); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
      ctx.stroke();

      // Medical cross: sways so it always reads as a cross; front face tinted.
      const face = (z: number) => CROSS.map(([x, y]) => project([x, y, z], sway, -0.12));
      const front = face(-D), back = face(D);
      ctx.globalAlpha = 0.35; ctx.lineWidth = fine ? 1.1 : 1.2;
      ctx.beginPath(); back.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
      ctx.globalAlpha = 0.7;
      front.forEach(([x, y], i) => { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(back[i]![0], back[i]![1]); ctx.stroke(); });
      ctx.beginPath(); front.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.fillStyle = accent; ctx.globalAlpha = 0.14; ctx.fill();
      ctx.globalAlpha = 1; ctx.lineWidth = fine ? 1.8 : 1.6; ctx.stroke();

      const sat = project(orbit(time * 0.0012), 0.5, -0.32);
      if (sat[2] < 0.2 || !fine) {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.18; ctx.beginPath(); ctx.arc(sat[0], sat[1], fine ? 7 : 4, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(sat[0], sat[1], fine ? 3 : 2, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (!still && !document.hidden) frame = requestAnimationFrame(draw);
    };

    const resume = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    draw(2200);
    if (!still) document.addEventListener('visibilitychange', resume);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', resume); };
  }, [size, animate, theme]);
  return <canvas ref={ref} className="wire-logo" style={{ width: size, height: size }} aria-hidden="true" />;
}
