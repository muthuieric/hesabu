import { Component, ReactNode, useEffect, useState } from 'react';
import { t as say } from '../lib/i18n';
import { queryClient, tell } from '../lib/api';

/** After an update, an open tab may ask for a file that is no longer there. Opening the page again brings the new version. */
const gone = (e: Error) => /dynamically imported module|module script failed|preload CSS/i.test(e.message);
const once = () => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('reloaded')) < 60_000) return false;
    sessionStorage.setItem('reloaded', String(Date.now()));
    return true;
  } catch {
    return false; // without a memory it could go round for ever
  }
};
/** Keeps a fault in one screen from leaving the whole window blank. The menu stays, and moving to another page starts afresh. */
export class Crash extends Component<{ at: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    if (gone(error) && once()) window.location.reload();
  }
  componentDidUpdate(before: { at: string }) {
    if (before.at !== this.props.at && this.state.error) this.setState({ error: null });
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="empty failed" role="alert">
        <h1>{say(gone(error) ? 'Hesabu was updated' : 'This page stopped working')}</h1>
        <p>
          {say(
            gone(error)
              ? 'Open the page again to get the new version.'
              : 'What you saved before is safe. Try again, and if it keeps happening, tell support what you were doing.',
          )}
        </p>
        <p className="calls">
          <button className="primary" onClick={() => (gone(error) ? window.location.reload() : this.setState({ error: null }))}>
            {say('Try again')}
          </button>
          <button onClick={() => window.location.assign('/')}>{say('Go to Home')}</button>
        </p>
      </div>
    );
  }
}

/** Says so while there is no internet, and brings everything up to date when it is back. */
export function Offline() {
  const [off, setOff] = useState(!navigator.onLine);
  useEffect(() => {
    const lost = () => setOff(true),
      back = () => {
        setOff(false);
        tell('Back online');
        void queryClient.invalidateQueries();
      };
    window.addEventListener('offline', lost);
    window.addEventListener('online', back);
    return () => {
      window.removeEventListener('offline', lost);
      window.removeEventListener('online', back);
    };
  }, []);
  return off ? (
    <p className="notice warn offline" role="status">
      You are offline. What you see may be out of date, and nothing can be saved until the connection is back.
    </p>
  ) : null;
}
