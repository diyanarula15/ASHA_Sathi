import { WireLogo } from './WireLogo';

/** Small liquid-fill or geodesic-wireframe loader matching the sign-in mark. */
export function Loader({ label, variant = 'orb' }: { label: string; variant?: 'orb' | 'wireframe' }) {
  return (
    <span className={`loader${variant === 'wireframe' ? ' loader--wireframe' : ''}`}>
      {variant === 'wireframe'
        ? <span className="loader-wire" aria-hidden="true"><WireLogo size={28} /></span>
        : <span className="loader-orb" aria-hidden="true"><span className="loader-wave" /></span>}
      <span className="loader-label">{label}</span>
    </span>
  );
}
