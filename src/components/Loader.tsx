/** Small liquid-fill loader. The visible label carries the meaning; the graphic is decorative. */
export function Loader({ label }: { label: string }) {
  return (
    <span className="loader">
      <span className="loader-orb" aria-hidden="true"><span className="loader-wave" /></span>
      <span className="loader-label">{label}</span>
    </span>
  );
}
