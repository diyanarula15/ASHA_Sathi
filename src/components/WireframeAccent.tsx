type WireframeVariant = 'geodesic-corner' | 'orbital-rings' | 'care-medallion' | 'header-grid';

/**
 * Pure-SVG decorative geodesic wireframe accents echoing the Sign-In 3D care sphere.
 * Colours inherit from `currentColor` and `--color-accent`, adapting automatically to
 * buttercream light mode, soft-black hero surfaces, and charcoal dark mode.
 */
export function WireframeAccent({
  variant,
  className = '',
  active = false,
}: {
  variant: WireframeVariant;
  className?: string;
  active?: boolean;
}) {
  if (variant === 'geodesic-corner') {
    return (
      <svg
        className={`wire-accent wire-accent--corner${className ? ` ${className}` : ''}`}
        viewBox="0 0 180 140"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        {/* Outer geodesic hemisphere wireframe */}
        <g stroke="currentColor" strokeWidth="1" opacity="0.22">
          <circle cx="132" cy="48" r="64" />
          <ellipse cx="132" cy="48" rx="64" ry="26" transform="rotate(-18 132 48)" />
          <ellipse cx="132" cy="48" rx="34" ry="64" transform="rotate(-18 132 48)" />
          <path d="M74 26 L132 10 L176 48 L152 104 L92 94 Z" />
          <path d="M98 18 L132 48 L174 30 M86 78 L132 48 L142 110 M74 26 L132 48" />
        </g>
        {/* Cobalt orbital arc & satellite node matching WireLogo */}
        <g stroke="var(--color-accent)" strokeWidth="1.25" opacity="0.62">
          <ellipse cx="132" cy="48" rx="78" ry="22" transform="rotate(-24 132 48)" strokeDasharray="3 4" />
        </g>
        <g fill="currentColor" opacity="0.45">
          <circle cx="132" cy="10" r="2" />
          <circle cx="74" cy="26" r="2" />
          <circle cx="92" cy="94" r="2" />
          <circle cx="132" cy="48" r="2.2" />
        </g>
        <circle cx="62" cy="79" r="3.5" fill="var(--color-accent)" opacity="0.85" />
        <circle cx="62" cy="79" r="7.5" fill="var(--color-accent)" opacity="0.2" />
      </svg>
    );
  }

  if (variant === 'orbital-rings') {
    return (
      <svg
        className={`wire-accent wire-accent--orbit${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
        viewBox="0 0 180 180"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <g stroke="currentColor" strokeWidth="0.9" opacity="0.22">
          <circle cx="90" cy="90" r="82" strokeDasharray="2 5" />
          <polygon points="90,10 159,50 159,130 90,170 21,130 21,50" />
        </g>
        <g className="wire-accent-spin" stroke="var(--color-accent)" strokeWidth="1.2" opacity="0.48">
          <ellipse cx="90" cy="90" rx="84" ry="34" transform="rotate(-26 90 90)" />
          <ellipse cx="90" cy="90" rx="84" ry="34" transform="rotate(34 90 90)" opacity="0.55" />
          <circle cx="165" cy="54" r="3" fill="var(--color-accent)" />
          <circle cx="15" cy="126" r="2.5" fill="var(--color-accent)" opacity="0.7" />
        </g>
        <g fill="currentColor" opacity="0.35">
          <circle cx="90" cy="10" r="2" />
          <circle cx="159" cy="50" r="2" />
          <circle cx="159" cy="130" r="2" />
          <circle cx="90" cy="170" r="2" />
          <circle cx="21" cy="130" r="2" />
          <circle cx="21" cy="50" r="2" />
        </g>
      </svg>
    );
  }

  if (variant === 'care-medallion') {
    return (
      <svg
        className={`wire-accent wire-accent--medallion${className ? ` ${className}` : ''}`}
        viewBox="0 0 96 96"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <g stroke="currentColor" strokeWidth="1" opacity="0.22">
          <circle cx="48" cy="48" r="42" />
          <polygon points="48,8 82,28 82,68 48,88 14,68 14,28" />
          <ellipse cx="48" cy="48" rx="42" ry="18" transform="rotate(-22 48 48)" />
        </g>
        <ellipse
          cx="48"
          cy="48"
          rx="44"
          ry="14"
          transform="rotate(24 48 48)"
          stroke="var(--color-accent)"
          strokeWidth="1.2"
          opacity="0.5"
        />
        <circle cx="87" cy="65" r="2.8" fill="var(--color-accent)" opacity="0.85" />
      </svg>
    );
  }

  return (
    <svg
      className={`wire-accent wire-accent--grid${className ? ` ${className}` : ''}`}
      viewBox="0 0 220 96"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g stroke="currentColor" strokeWidth="0.9" opacity="0.16">
        <path d="M120 12 L176 28 L212 10 M138 66 L176 28 L206 72 M100 44 L176 28 M138 66 L206 72" />
        <circle cx="176" cy="28" r="46" strokeDasharray="3 4" />
      </g>
      <g fill="var(--color-accent)" opacity="0.65">
        <circle cx="176" cy="28" r="2.8" />
        <circle cx="138" cy="66" r="2" />
        <circle cx="206" cy="72" r="2" />
      </g>
    </svg>
  );
}
