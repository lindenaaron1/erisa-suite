import { useState, type FormEvent } from 'react';
import { Button, Card, Checkbox, InlineAlert, Input, isEmail } from '../ui';
import { post, words } from '../lib/api';
import { useProgram, useTitle } from '../lib/hooks';
import type { Setup } from '../lib/types';
import { SAFE_SENTENCE } from '../lib/words';
import { Logo } from '../App';
import { KeyField, TiingoLink } from '../parts/setup-fields';

const Step = ({ n, children }: { readonly n: number; readonly children: string }) => <><span className="es-step-no" aria-hidden="true">{n}</span>{children}</>;

/** The only page until the program knows what it needs. */
export function SetupPage() {
  useTitle('First start');
  const { setup, setSetup } = useProgram();
  const [key, setKey] = useState('');
  const [skip, setSkip] = useState(false);
  const [name, setName] = useState(setup.contactName);
  const [email, setEmail] = useState(setup.contactEmail);
  const [agreed, setAgreed] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState<string | null>(null);

  const noKey = !skip && !key.trim() && setup.tiingo === 'none';
  const wrong = {
    key: noKey ? 'Paste your key, or choose Skip for now.' : null,
    name: name.trim() ? null : 'Enter a name.',
    email: isEmail(email) ? null : 'Enter an e-mail address, like name@example.com.',
    agreed: agreed ? null : 'Tick the box to go on.',
  };
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setTried(true);
    if (Object.values(wrong).some(Boolean)) {
      setFault('Something is missing. Look at the points marked in red.');
      return;
    }
    setBusy(true);
    setFault(null);
    try { setSetup(await post<Setup>('/api/setup', { tiingoKey: skip ? null : key.trim() || null, contactName: name.trim(), contactEmail: email.trim(), agreed: true })); }
    catch (x) { setFault(words(x)); setBusy(false); }
  };

  return (
    <div className="es-setup">
      <header className="es-setup-head"><Logo /></header>
      <main id="sf-main" tabIndex={-1}>
        <div>
          <h1>Welcome to ERISA Suite</h1>
          <p className="es-lead es-gap-top">Screen and monitor your own plan&apos;s funds. Three short points, then the program loads its fund data from public filings.</p>
        </div>
        <form className="es-stack" onSubmit={(e) => void save(e)} noValidate>
          <Card title={<Step n={1}>Your Tiingo key</Step>}>
            <div className="es-form">
              <p>Tiingo sends fund prices. Make an account at <TiingoLink />, then copy the API token from your account page. The free plan is for personal use only; a company needs the business plan.</p>
              {skip ? (
                <InlineAlert variant="info"><span><strong>Skipped for now.</strong> Everything from public filings still works. You can add a key later in Settings. <Button variant="base" onClick={() => setSkip(false)}>Add a key now</Button></span></InlineAlert>
              ) : (
                <>
                  <KeyField value={key} onChange={setKey} hint={setup.keyHint} />
                  {tried && wrong.key ? <p className="slds-form-element__help" role="alert">{wrong.key}</p> : null}
                  <div className="es-row"><Button variant="base" onClick={() => { setSkip(true); setKey(''); }}>Skip for now</Button><span className="es-weak">Everything from public filings still works without a key.</span></div>
                </>
              )}
              <p className="es-weak es-small">The key is kept encrypted on this computer and is sent only to api.tiingo.com.</p>
            </div>
          </Card>
          <Card title={<Step n={2}>Your contact for the SEC</Step>}>
            <div className="es-form">
              <p>The SEC asks automated programs to say who they are. Your name and e-mail go only to the SEC, with each request.</p>
              <div className="es-fields">
                <Input label="Contact name" required value={name} onChange={setName} error={tried ? wrong.name : null} />
                <Input label="Contact e-mail" type="email" required value={email} onChange={setEmail} error={tried ? wrong.email : null} />
              </div>
            </div>
          </Card>
          <Card title={<Step n={3}>Please confirm</Step>}>
            <Checkbox label={SAFE_SENTENCE} required checked={agreed} onChange={setAgreed} error={tried ? wrong.agreed : null} />
            <p className="es-weak es-gap-top">The program does not lower that responsibility. Its data can be late or wrong, so check important figures at the source.</p>
          </Card>
          {fault ? <InlineAlert variant="error">{fault}</InlineAlert> : null}
          <div className="es-row es-row_end"><Button type="submit" variant="brand" size="large" disabled={busy}>{busy ? 'Saving...' : 'Save and start'}</Button></div>
        </form>
      </main>
    </div>
  );
}
