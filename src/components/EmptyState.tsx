import { Icon, type IconName } from './Icon';

export function EmptyState({ title, description, icon = 'document' }: { title: string; description: string; icon?: IconName }) {
  return <section className="empty-state"><div className="feature-icon"><Icon name={icon} size={32}/></div><h2>{title}</h2><p className="muted">{description}</p></section>;
}
