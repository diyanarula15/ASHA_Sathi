import { en, hi } from '../i18n';
import { Icon, type IconName } from './Icon';

export type Tab = 'today' | 'visits' | 'claim';
const tabs: { id: Tab; icon: IconName }[] = [{ id: 'today', icon: 'calendar' }, { id: 'visits', icon: 'visits' }, { id: 'claim', icon: 'claim' }];

export function BottomNav({ current, onNavigate }: { current: Tab | 'settings'; onNavigate: (tab: Tab) => void }) {
  return <nav className="bottom-nav" aria-label={hi.mainNavigation}>{tabs.map(({ id, icon }) => <button type="button" key={id} aria-current={current === id ? 'page' : undefined} className={current === id ? 'nav-item is-active' : 'nav-item'} onClick={() => onNavigate(id)}><Icon name={icon}/><span>{hi[id]}</span><span className="nav-english" lang="en">{en[id]}</span></button>)}</nav>;
}
