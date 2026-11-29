export type IconName = 'document' | 'home' | 'calendar' | 'visits' | 'claim' | 'settings' | 'mic' | 'back' | 'check' | 'alert' | 'network' | 'people' | 'volume' | 'stop' | 'search' | 'close' | 'share';

import type { ReactNode } from 'react';

const paths: Record<IconName, ReactNode> = {
  document: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M9 13h6M12 10v6"/></>,
  home: <><path d="m3 10 9-7 9 7M5 9v12h14V9M9 21v-8h6v8"/></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/></>,
  visits: <><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3h6v4H9zM9 12h6M9 16h4"/></>,
  claim: <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></>,
  settings: <><path d="m10 3-.7 2.5-2 .9L5 5.7 3 9l1.8 1.8v2.4L3 15l2 3.3 2.3-.7 2 .9.7 2.5h4l.7-2.5 2-.9 2.3.7 2-3.3-1.8-1.8v-2.4L21 9l-2-3.3-2.3.7-2-.9L14 3z"/><circle cx="12" cy="12" r="3"/></>,
  mic: <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></>,
  back: <path d="m14 6-6 6 6 6"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  alert: <><path d="m12 3 10 18H2zM12 9v5M12 17v.5"/></>,
  network: <><path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0"/><circle cx="12" cy="20" r=".7"/></>,
  people: <><circle cx="9" cy="7" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M21 21v-3a6 6 0 0 0-4-5"/></>,
  volume: <><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2"/>,
  search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></>,
  close: <path d="M18 6 6 18M6 6l12 12"/>,
  share: <><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></>,
};

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
