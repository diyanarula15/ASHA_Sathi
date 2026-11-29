import { en, hi } from '../i18n';
import { Icon, type IconName } from './Icon';

export type Tab = 'today' | 'visits' | 'claim';
const tabs: { id: Tab; icon: IconName }[] = [
  { id: 'today', icon: 'calendar' },
  { id: 'visits', icon: 'visits' },
  { id: 'claim', icon: 'claim' },
];

export function BottomNav({ current, onNavigate }: { current: Tab | 'settings'; onNavigate: (tab: Tab) => void }) {
  const activeIndex = tabs.findIndex((t) => t.id === current);
  return (
    <nav className="bottom-nav" aria-label={hi.mainNavigation}>
      {tabs.map(({ id, icon }) => (
        <button
          type="button"
          key={id}
          aria-current={current === id ? 'page' : undefined}
          className={current === id ? 'nav-item is-active' : 'nav-item'}
          onClick={() => onNavigate(id)}
        >
          <Icon name={icon} size={22} />
          <span>{hi[id]}</span>
          <span className="nav-english" lang="en">{en[id]}</span>
        </button>
      ))}
      {activeIndex >= 0 && (
        <span
          className="nav-slider"
          aria-hidden="true"
          style={{ transform: `translateX(${activeIndex * 100}%)` }}
        />
      )}
    </nav>
  );
}
