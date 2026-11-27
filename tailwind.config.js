/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--color-canvas)',
        surface: 'var(--color-surface)',
        primary: 'var(--color-primary)',
        'primary-pressed': 'var(--color-primary-pressed)',
        'primary-soft': 'var(--color-primary-soft)',
        ink: 'var(--color-ink)',
        muted: 'var(--color-muted)',
        border: 'var(--color-border)',
        'control-border': 'var(--color-control-border)',
        coral: 'var(--color-coral)',
        'coral-soft': 'var(--color-coral-soft)',
        amber: 'var(--color-amber)',
        'amber-soft': 'var(--color-amber-soft)',
        focus: 'var(--color-focus)',
      },
      maxWidth: { app: '480px' },
      minHeight: { touch: '56px' },
      fontFamily: { sans: ['Noto Sans Devanagari', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
};
