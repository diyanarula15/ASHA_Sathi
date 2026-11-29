import { WireLogo } from './WireLogo';

/** Small liquid-fill or geodesic-wireframe loader matching the sign-in mark. */
export function Loader({ label, variant = 'orb', size = 28 }: { label: string; variant?: 'orb' | 'wireframe'; size?: number }) {
  return (
    <span className={`loader${variant === 'wireframe' ? ' loader--wireframe' : ''}`}>
      {variant === 'wireframe'
        ? <span className="loader-wire" style={{ width: size, height: size }} aria-hidden="true"><WireLogo size={size} /></span>
        : <span className="loader-orb" aria-hidden="true"><span className="loader-wave" /></span>}
      <span className="loader-label">{label}</span>
    </span>
  );
}
