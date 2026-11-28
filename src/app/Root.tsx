import App from './App';
import { SignIn } from './SignIn';
import { useProfile } from './profile';

/** The sign-in gate lives outside App, so App and its tests keep working without a profile. */
export function Root() {
  return useProfile() ? <App /> : <SignIn />;
}
