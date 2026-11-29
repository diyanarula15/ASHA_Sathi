import { useState } from 'react';
import App from './App';
import { SignIn } from './SignIn';
import { useProfile } from './profile';
import { WireLaunchSplash } from '../components/WireLaunchSplash';
import { canPlayWireSplash } from '../components/wireSplashSupport';

/**
 * The sign-in gate lives outside App, so App and its tests keep working without a profile.
 * Wireframe transitions play specifically at the two natural boundaries:
 *   1. When the Login page opens (rendered inside SignIn, mode="launch")
 *   2. When the ASHA signs in and enters the Home page (mode="welcome")
 */
export function Root() {
  const profile = useProfile();
  const [welcome, setWelcome] = useState<{ name: string; id: number; revealed: boolean } | null>(null);

  if (!profile) {
    return (
      <SignIn
        onSignedIn={(signedIn) => {
          if (canPlayWireSplash()) {
            setWelcome({ name: signedIn.name, id: Date.now(), revealed: false });
          }
        }}
      />
    );
  }

  return (
    <>
      {welcome && (
        <WireLaunchSplash
          key={welcome.id}
          mode="welcome"
          personName={welcome.name}
          onReveal={() => setWelcome((cur) => (cur ? { ...cur, revealed: true } : null))}
          onDone={() => setWelcome(null)}
        />
      )}
      <div className={welcome ? `wire-reveal-target${welcome.revealed ? ' is-revealed' : ''}` : undefined}>
        <App />
      </div>
    </>
  );
}
