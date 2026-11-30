import { Component, type ReactNode } from 'react';
import { hi } from '../i18n';
import { WireLogo } from './WireLogo';

type Props = { children: ReactNode };
type State = { hasError: boolean };

/** Top-level recovery screen so an unexpected runtime error never leaves a blank screen. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(): void {
    // Kept intentionally silent in production; saved localStorage data remains untouched.
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="signin error-boundary" role="alert">
        <div className="signin-hero">
          <WireLogo size={140} animate={false} />
          <h1>{hi.errorBoundaryTitle}</h1>
          <p className="muted error-boundary-body">{hi.errorBoundaryBody}</p>
        </div>
        <div className="button-stack">
          <button
            type="button"
            className="button button--primary"
            onClick={() => window.location.reload()}
          >
            {hi.errorBoundaryReload}
          </button>
        </div>
      </main>
    );
  }
}
