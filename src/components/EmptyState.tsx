import { type IconName } from './Icon';
import { WireLogo } from './WireLogo';

export function EmptyState({ title, description }: { title: string; description: string; icon?: IconName }) {
  return (
    <section className="empty-state">
      <div className="empty-state-wire" aria-hidden="true">
        <WireLogo size={64} />
      </div>
      <h2>{title}</h2>
      <p className="muted">{description}</p>
    </section>
  );
}
