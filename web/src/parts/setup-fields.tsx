import { useState } from 'react';
import { Button, InlineAlert, Input } from '../ui';
import { post, words } from '../lib/api';
import type { TiingoTest } from '../lib/types';

export const TIINGO = 'https://www.tiingo.com';
export const TiingoLink = ({ children = 'www.tiingo.com' }: { readonly children?: string }) => <a href={TIINGO} target="_blank" rel="noreferrer">{children}</a>;

const SAID: Record<TiingoTest['result'], { readonly variant: 'success' | 'error' | 'warning'; readonly title: string; readonly text: string }> = {
  works: { variant: 'success', title: 'The key works.', text: 'Tiingo answered.' },
  'bad-key': { variant: 'error', title: 'Tiingo does not accept this key.', text: 'Copy it again from your Tiingo account page. Look for missing letters or spaces.' },
  limit: { variant: 'warning', title: 'The key is right, but its limit is used up for now.', text: 'You can go on. The program waits and tries again by itself.' },
  'no-connection': { variant: 'warning', title: 'Tiingo could not be reached.', text: 'Check your internet connection, then test again.' },
};

/** The box for the key with its Test button. Testing sends one small request to Tiingo. */
export function KeyField({ value, onChange, hint, autoFocus }: { readonly value: string; readonly onChange: (v: string) => void; readonly hint?: string | null; readonly autoFocus?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ readonly variant: 'success' | 'error' | 'warning'; readonly title: string; readonly text: string } | null>(null);
  const key = value.trim();
  const test = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try { setSaid(SAID[(await post<TiingoTest>('/api/setup/test-tiingo', key ? { key } : {})).result]); }
    catch (e) { setSaid({ variant: 'error', title: 'The test did not run.', text: words(e) }); }
    finally { setBusy(false); }
  };
  return (
    <div className="es-stack">
      <div className="es-key">
        <Input type="password" label="Tiingo API key" value={value} autoFocus={autoFocus} onChange={(v) => { onChange(v); setSaid(null); }} placeholder={hint ? `Saved key ends in ${hint}` : 'Paste your key here'} />
        <Button onClick={() => void test()} disabled={busy || (!key && !hint)}>{busy ? 'Testing...' : 'Test'}</Button>
      </div>
      <div aria-live="polite">{said ? <InlineAlert variant={said.variant}><span><strong>{said.title}</strong> {said.text}</span></InlineAlert> : null}</div>
    </div>
  );
}
