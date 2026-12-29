import { useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, CheckboxToggle, Combobox, ConfirmModal, InlineAlert, Input, ListHeader, Modal, RadioGroup, SearchInput, Tabs, isEmail } from '../ui';
import { del, download, post, put } from '../lib/api';
import { useGet, useProgram, useTitle, useWork } from '../lib/hooks';
import { changeWords, listFrom, otherSettings, sameEntries, settingText, shownSettings, type ShownSetting } from '../lib/settings';
import { dateTime, plural } from '../lib/show';
import type { PeerGroup, SettingChange, Settings, Setup } from '../lib/types';
import { SAFE_SENTENCE } from '../lib/words';
import { useLeave } from '../parts/leave';
import { KeyField, TiingoLink } from '../parts/setup-fields';
import { Await, Empty } from '../parts/states';
import { Table, type Col } from '../parts/table';

function Key() {
  const { setup, setSetup } = useProgram();
  const [key, setKey] = useState('');
  const [gone, setGone] = useState(false);
  const { busy, run } = useWork();
  const save = (value: string | null): void => { void run('key', async () => { setSetup(await put<Setup>('/api/setup/tiingo', { key: value })); setKey(''); setGone(false); return value ? 'The key is saved. The prices of your funds come with the next daily work: at 7 pm, or when you open the program after that.' : 'The key is deleted.'; }); };
  return (
    <Card title={<span className="es-row">Tiingo key <Badge tone={setup.tiingo === 'set' ? 'success' : 'default'}>{setup.tiingo === 'set' ? 'Saved' : 'Not set'}</Badge></span>}>
      <div className="es-form">
        <p>Tiingo sends fund prices. Your key is on your account page at <TiingoLink />. Without a key, everything from public filings still works.</p>
        {setup.tiingo === 'set' ? <p>Your key ends in <strong>{setup.keyHint}</strong>. It is never shown in full.</p> : null}
        <KeyField value={key} onChange={setKey} hint={setup.tiingo === 'set' ? setup.keyHint : null} />
        <p className="es-weak es-small">The key is kept encrypted on this computer and is sent only to api.tiingo.com.</p>
        <div className="es-row"><Button variant="brand" disabled={!key.trim() || busy !== null} onClick={() => save(key.trim())}>{setup.tiingo === 'set' ? 'Save the new key' : 'Save the key'}</Button>{setup.tiingo === 'set' ? <Button variant="text-destructive" disabled={busy !== null} onClick={() => setGone(true)}>Delete the key</Button> : null}</div>
      </div>
      {gone ? <ConfirmModal title="Delete the Tiingo key?" confirmLabel="Delete" destructive busy={busy !== null} onCancel={() => setGone(false)} onConfirm={() => save(null)}>The program gets no new prices without a key. What is loaded stays.</ConfirmModal> : null}
    </Card>
  );
}
function TiingoPlan() {
  const { setup, setSetup } = useProgram();
  const { busy, run } = useWork();
  return (
    <Card title="Your Tiingo plan">
      <div className="es-form">
        <RadioGroup label="Plan" hideLabel value={setup.tiingoPlan} disabled={busy !== null} onChange={(plan) => void run('plan', async () => { setSetup(await put<Setup>('/api/setup/tiingo-plan', { plan })); return 'Saved.'; })} options={[
          { value: 'free', label: 'Free', description: 'Up to 45 requests an hour, 900 a day and 450 funds a month. Your plan comes first, then your watchlist, the funds you open and your lists.' },
          { value: 'business', label: 'Business', description: 'Up to 9,000 requests an hour and 90,000 a day. The program can get prices for all funds.' },
        ]} />
        <InlineAlert variant="info"><span>Tiingo&apos;s free plan is for personal use only. A company needs its business plan. See the price at <TiingoLink />.</span></InlineAlert>
        <p className="es-weak es-small">At a limit the program stops, and goes on later by itself.</p>
      </div>
    </Card>
  );
}
function Contact() {
  const { setup, setSetup } = useProgram();
  const [name, setName] = useState(setup.contactName);
  const [email, setEmail] = useState(setup.contactEmail);
  const { busy, run } = useWork();
  const same = name.trim() === setup.contactName && email.trim() === setup.contactEmail;
  return (
    <Card title="Your contact for the SEC">
      <div className="es-form">
        <p>The SEC asks automated programs to say who they are. Your name and e-mail go only to the SEC, with each request.</p>
        <div className="es-fields"><Input label="Contact name" required value={name} onChange={setName} error={name.trim() ? null : 'Enter a name.'} /><Input label="Contact e-mail" type="email" required value={email} onChange={setEmail} error={isEmail(email) ? null : 'Enter an e-mail address.'} /></div>
        <div className="es-row"><Button variant="brand" disabled={same || !name.trim() || !isEmail(email) || busy !== null} onClick={() => void run('contact', async () => { setSetup(await put<Setup>('/api/setup/contact', { contactName: name.trim(), contactEmail: email.trim() })); return 'Saved.'; })}>Save</Button></div>
      </div>
    </Card>
  );
}
function Backup() {
  const { busy, run } = useWork();
  const [file, setFile] = useState<File | null>(null);
  const choose = useRef<HTMLInputElement | null>(null);
  const restore = async (): Promise<void> => {
    const f = file!;
    if (await run('restore', async () => { await post('/api/restore', new Blob([await f.arrayBuffer()], { type: 'application/zip' })); return 'The backup is restored.'; })) setTimeout(() => window.location.assign('/'), 1200);
    setFile(null);
  };
  return (
    <Card title="Back up and restore">
      <div className="es-form">
        <p>A backup is one file with your plan, lists, notes, decisions and settings. Keep it in a safe place. The Tiingo key is not in it.</p>
        <div className="es-row"><Button variant="brand" icon="utility:download" disabled={busy !== null} onClick={() => void run('backup', async () => `${await download('/api/backup', 'erisa-suite-backup.zip')} is downloaded.`)}>{busy === 'backup' ? 'Making the backup...' : 'Download a backup'}</Button>
          <Button icon="utility:upload" disabled={busy !== null} onClick={() => choose.current?.click()}>{busy === 'restore' ? 'Restoring...' : 'Restore a backup'}</Button></div>
        <input ref={choose} type="file" accept=".zip,application/zip" hidden aria-label="Backup file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
      </div>
      {file ? <ConfirmModal title="Restore this backup?" confirmLabel="Restore" destructive busy={busy !== null} onCancel={() => setFile(null)} onConfirm={() => void restore()}>{file.name} replaces your plan, lists, notes and settings of today. Download a backup first if you want to keep them.</ConfirmModal> : null}
    </Card>
  );
}

type Names = ReadonlyMap<string, string>;
function Change({ s, names, onClose, onDone }: { readonly s: ShownSetting; readonly names: Names; readonly onClose: () => void; readonly onDone: () => void }) {
  const w = s.words;
  const start = w.kind === 'list' ? (Array.isArray(s.value) ? s.value.join(', ') : '') : s.value;
  const [value, setValue] = useState<unknown>(start);
  const [note, setNote] = useState('');
  const { busy, run } = useWork();
  const same = w.kind === 'groups' ? sameEntries(value, start) : value === start;
  const { leave, question } = useLeave(!same || note.trim() !== '', onClose);
  const sent = w.kind === 'list' ? listFrom(String(value), s.default ?? s.value) : value;
  const url = `/api/settings/${encodeURIComponent(s.path)}`;
  const save = async (work: () => Promise<unknown>, said: string): Promise<void> => { if (await run('save', async () => { await work(); return said; })) { onDone(); onClose(); } };
  return (
    <><Modal title={w.label} size="small" onClose={leave} footerStart={s.overridden ? <Button disabled={busy !== null} onClick={() => void save(() => del(url), 'Back to the standard.')}>Use the standard</Button> : undefined}
      footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={busy !== null || sent === null || same} onClick={() => void save(() => put(url, { value: sent, note: note.trim() || undefined }), 'Saved.')}>Save</Button></>}>
      <div className="es-form">
        {w.help ? <p>{w.help}</p> : null}
        {w.kind === 'yesno' ? <CheckboxToggle label={w.label} checked={value === true} onChange={setValue} onText="Yes" offText="No" />
          : w.kind === 'choice' ? <Combobox label="Value" value={String(value)} options={w.choices ?? []} onChange={setValue} />
          : w.kind === 'groups' ? <Combobox multiple searchable pills label="Peer groups" placeholder="Choose peer groups" value={Array.isArray(value) ? value.map(String) : []} options={[...names].map(([code, name]) => ({ value: code, label: name })).sort((a, b) => a.label.localeCompare(b.label))} onChange={setValue} />
          : w.kind === 'list' ? <Input label="Values" autoFocus value={String(value)} onChange={setValue} hint="Separate them with commas." error={sent === null ? 'Numbers only.' : null} />
          : w.kind === 'text' ? <Input label="Value" autoFocus value={String(value ?? '')} onChange={setValue} />
            : <Input type="number" scale={4} label={w.kind === 'percent' ? 'Value (%)' : 'Value'} autoFocus value={value === null || value === undefined ? null : Number(value)} onChange={setValue} />}
        <p className="es-weak">Standard: {settingText(w, s.default, names)}</p>
        <Input label="Why you change it" value={note} onChange={setNote} hint="Optional. It stands in the list of changes." />
      </div>
    </Modal>{question}</>
  );
}
const changes = (names: Names): ReadonlyArray<Col<SettingChange>> => [
  { id: 'when', label: 'When', render: (h) => dateTime(h.changed_at), width: 180, noMenu: true },
  { id: 'what', label: 'Setting', render: (h) => changeWords(h).label, text: (h) => changeWords(h).label, wrap: true, minWidth: 220, noMenu: true },
  { id: 'old', label: 'Before', render: (h) => (h.old_value === null ? 'Standard' : settingText(changeWords(h), h.old_value, names, 1000)), wrap: true, width: 130, noMenu: true },
  { id: 'new', label: 'After', render: (h) => (h.new_value === null ? 'Standard' : settingText(changeWords(h), h.new_value, names, 1000)), wrap: true, width: 130, noMenu: true },
  { id: 'note', label: 'Why', render: (h) => h.note ?? '', text: (h) => h.note ?? '', wrap: true, minWidth: 180, noMenu: true },
];
/** The settings without words of their own: many and technical, so they stay closed until someone looks for one. */
function Others({ rows, columns }: { readonly rows: readonly ShownSetting[]; readonly columns: ReadonlyArray<Col<ShownSetting>> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const q = text.trim().toLowerCase();
  const found = q ? rows.filter((s) => `${s.words.label} ${s.words.help}`.toLowerCase().includes(q)) : rows;
  const changed = rows.filter((s) => s.overridden).length;
  return (
    <Card title="Other settings" flush actions={<div className="es-actions"><SearchInput label="Find a setting" placeholder="Find a setting" value={text} onChange={setText} /><Button aria-expanded={open || q !== ''} onClick={() => { setOpen(!(open || q !== '')); setText(''); }}>{open || q ? 'Close' : `Show all ${rows.length}`}</Button></div>}>
      <p className="es-pad es-weak">The fine rules for sorting funds into peer groups, for the Fund Score and for loading data. The program works well without a change here. {changed ? `${plural(changed, 'of them is', 'of them are')} changed.` : ''}</p>
      {open || q ? found.length ? <Table label="Other settings" columns={columns} rows={found} rowId={(s) => s.path} /> : <Empty title="No setting fits">Try a shorter word.</Empty> : null}
    </Card>
  );
}
function Rules() {
  const all = useGet<Settings>('/api/settings');
  const { reloadRules } = useProgram();
  const [change, setChange] = useState<ShownSetting | null>(null);
  // some settings are lists of peer groups: these are shown and chosen by name
  const groups = useGet<PeerGroup[]>('/api/peer-groups');
  const names = useMemo<Names>(() => new Map((groups.data ?? []).map((g) => [g.code, g.name])), [groups.data]);
  const columns: ReadonlyArray<Col<ShownSetting>> = [
    { id: 'label', label: 'Setting', render: (s) => s.words.label, text: (s) => s.words.label, wrap: true, minWidth: 220, noMenu: true },
    { id: 'help', label: 'What it means', render: (s) => <span className="es-weak">{s.words.help}</span>, text: (s) => s.words.help, wrap: true, minWidth: 260, noMenu: true },
    { id: 'value', label: 'Value', render: (s) => <span className="es-row"><strong>{settingText(s.words, s.value, names)}</strong>{s.overridden ? <Badge tone="warning">Changed</Badge> : null}</span>, wrap: true, width: 180, noMenu: true },
    { id: 'default', label: 'Standard', render: (s) => settingText(s.words, s.default, names), wrap: true, width: 130, drop: 1, noMenu: true },
    { id: 'go', label: '', render: (s) => <Button variant="base" aria-label={`Change ${s.words.label}`} onClick={() => setChange(s)}>Change</Button>, width: 90, noMenu: true },
  ];
  return (
    <Await of={all} what="the settings">{(d) => (
      <div className="es-stack">
        <InlineAlert variant="info">These are the limits of the screen and the points of the Fund Score. You can leave them as they are. A change counts from the next screen or the next scores.</InlineAlert>
        {shownSettings(d.settings).map((g) => <Card key={g.id} title={g.title} flush><p className="es-pad es-weak">{g.intro}</p><Table label={g.title} columns={columns} rows={g.rows} rowId={(s) => s.path} /></Card>)}
        {otherSettings(d.settings).length ? <Others rows={otherSettings(d.settings)} columns={columns} /> : null}
        <Card title="Changes" flush>{d.history.length ? <Table label="Changes" columns={changes(names)} rows={d.history} rowId={(h) => `${h.key} ${h.changed_at}`} /> : <Empty title="Nothing was changed yet" />}</Card>
        {change ? <Change s={change} names={names} onClose={() => setChange(null)} onDone={() => { all.reload(); reloadRules(); }} /> : null}
      </div>
    )}</Await>
  );
}

function About() {
  const health = useGet<{ version: string }>('/api/health');
  return (
    <Card title="About ERISA Suite">
      <div className="es-form">
        <p><strong>ERISA Suite {health.data?.version ?? ''}</strong>. Screen and monitor your own plan&apos;s funds.</p>
        <p>{SAFE_SENTENCE} The program does not lower that responsibility. Its data can be late or wrong.</p>
        <p>Fund data comes from public filings with the SEC. Prices come from Tiingo, with your own key. Interest rates come from the US Treasury. These three get the requests for the data. The SEC also gets your contact, and Tiingo your key. Nobody else gets anything.</p>
        <p><a href="/assets/licences.txt" target="_blank" rel="noreferrer">Licences of the parts it is made of</a></p>
      </div>
    </Card>
  );
}

export function SettingsPage() {
  useTitle('Settings');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'data';
  return (
    <>
      <ListHeader icon="standard:settings" objectLabel="Program" title="Settings" />
      <Tabs label="Settings" value={tab} onChange={(t) => setParams(t === 'data' ? {} : { tab: t }, { replace: true })} tabs={[
        { id: 'data', label: 'Tiingo and SEC', content: <div className="es-halves"><div className="es-stack"><Key /><Contact /></div><TiingoPlan /></div> },
        { id: 'rules', label: 'Screen and score', content: <Rules /> },
        { id: 'backup', label: 'Back up', content: <Backup /> },
        { id: 'about', label: 'About', content: <About /> },
      ]} />
    </>
  );
}
