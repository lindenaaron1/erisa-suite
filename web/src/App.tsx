import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppRail, Button, GlobalHeader, GlobalSearch, Spinner, type IconName } from './ui';
import { get } from './lib/api';
import { ProgramContext, useGet, useLoadState, type Program } from './lib/hooks';
import type { AlertRow, Settings, Setup } from './lib/types';
import { PageGuard } from './parts/broken';
import { useFundSearch } from './parts/fund';
import { Fault, LoadNotice } from './parts/states';
import { Alerts } from './pages/Alerts';
import { Compare } from './pages/Compare';
import { Fund } from './pages/Fund';
import { Funds } from './pages/Funds';
import { Home } from './pages/Home';
import { Jobs } from './pages/Jobs';
import { ListPage } from './pages/ListPage';
import { Lists } from './pages/Lists';
import { ManualFundPage } from './pages/ManualFundPage';
import { ManualFunds } from './pages/ManualFunds';
import { MyPlan } from './pages/MyPlan';
import { NotFound } from './pages/NotFound';
import { PeerGroups } from './pages/PeerGroups';
import { Reports } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { SetupPage } from './pages/Setup';
import { Watchlist } from './pages/Watchlist';

const NAV: ReadonlyArray<{ readonly id: string; readonly label: string; readonly icon: IconName; readonly href: string }> = [
  { id: 'home', label: 'Home', icon: 'utility:home', href: '/' },
  { id: 'plan', label: 'My Plan', icon: 'utility:moneybag', href: '/plan' },
  { id: 'funds', label: 'Funds', icon: 'utility:chart', href: '/funds' },
  { id: 'compare', label: 'Compare', icon: 'utility:side_list', href: '/compare' },
  { id: 'lists', label: 'Lists', icon: 'utility:list', href: '/lists' },
  { id: 'peer-groups', label: 'Peer groups', icon: 'utility:groups', href: '/peer-groups' },
  { id: 'manual-funds', label: 'Manual funds', icon: 'utility:edit_form', href: '/manual-funds' },
  { id: 'watchlist', label: 'Watchlist', icon: 'utility:preview', href: '/watchlist' },
  { id: 'alerts', label: 'Alerts', icon: 'utility:notification', href: '/alerts' },
  { id: 'reports', label: 'Reports', icon: 'utility:file', href: '/reports' },
  { id: 'jobs', label: 'Jobs', icon: 'utility:refresh', href: '/jobs' },
  { id: 'settings', label: 'Settings', icon: 'utility:settings', href: '/settings' },
];

export const Logo = () => <Link to="/" className="es-logo"><img src="/logo.svg" alt="" />ERISA Suite</Link>;

function HeaderSearch() {
  const go = useNavigate();
  const [text, setText] = useState('');
  const { items, loading } = useFundSearch(text, 250);
  return (
    <GlobalSearch placeholder="Search funds by name or ticker" value={text} onChange={setText} groups={text.trim() ? [{ label: 'Funds', items }] : []} loading={loading}
      onPick={(i) => { setText(''); void go(`/funds/${encodeURIComponent(i.id)}`); }} onSubmit={(t) => { setText(''); void go(`/funds?text=${encodeURIComponent(t)}`); }} />
  );
}

function Frame({ openAlerts, children }: { readonly openAlerts: number; readonly children: ReactNode }) {
  const go = useNavigate();
  const { pathname } = useLocation();
  const part = pathname.split('/')[1] || 'home';
  // A new page starts at its top.
  useEffect(() => { document.getElementById('sf-main')?.scrollTo(0, 0); }, [pathname]);
  // In a narrow window the strip scrolls sideways, and the open part must be in sight.
  useEffect(() => { document.querySelector('#sf-navigation .sf-rail-item_on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, [part]);
  return (
    <div className="sf-frame es-frame">
      <div id="sf-navigation" className="es-rail" tabIndex={-1}><AppRail current={part} items={NAV.map((n) => ({ ...n, onSelect: () => void go(n.href) }))} /></div>
      <GlobalHeader logo={<Logo />} search={<HeaderSearch />} actions={[
        { id: 'alerts', label: 'Alerts', icon: 'utility:notification', count: openAlerts || undefined, onPress: () => void go('/alerts') },
        { id: 'settings', label: 'Settings', icon: 'utility:settings', onPress: () => void go('/settings') },
      ]} />
      <main className="sf-frame-main" id="sf-main" tabIndex={-1}>{children}</main>
    </div>
  );
}

export function App() {
  const { data: setup, error, reload, set } = useGet<Setup>('/api/setup');
  const done = setup?.done === true;
  const load = useLoadState(done);
  const [openAlerts, setOpenAlerts] = useState(0);
  const [minMonths, setMinMonths] = useState(36);
  const { pathname, key } = useLocation();
  const reloadAlerts = useCallback(() => { get<AlertRow[]>('/api/alerts?status=open&limit=300').then((a) => setOpenAlerts(a.length), () => undefined); }, []);
  const reloadRules = useCallback(() => { get<Settings>('/api/settings').then((s) => { const n = Number(s.settings.find((x) => x.path === 'scoring.minHistoryMonths')?.value); if (n > 0) setMinMonths(n); }, () => undefined); }, []);
  useEffect(() => { if (done) reloadRules(); }, [done, reloadRules]);
  useEffect(() => { if (done) reloadAlerts(); }, [done, reloadAlerts, load.data?.usable]);
  useEffect(() => { window.addEventListener('erisa:setup', reload); return () => window.removeEventListener('erisa:setup', reload); }, [reload]);
  const program = useMemo<Program | null>(() => (setup ? { setup, setSetup: set, load: load.data, reloadLoad: load.reload, minMonths, reloadRules, openAlerts, reloadAlerts } : null), [setup, set, load.data, load.reload, minMonths, reloadRules, openAlerts, reloadAlerts]);

  if (!program) {
    return (
      <div className="es-setup"><header className="es-setup-head"><Logo /></header><main>
        {error ? <><Fault text={error} /><div><Button variant="brand" onClick={reload}>Try again</Button></div></> : <div className="es-wait"><Spinner label="Starting" /></div>}
      </main></div>
    );
  }
  if (!done) return <ProgramContext value={program}><SetupPage /></ProgramContext>;
  return (
    <ProgramContext value={program}>
      <Frame openAlerts={openAlerts}>
        <div className="es-page">
          {pathname === '/' || pathname === '/jobs' ? null : <LoadNotice />}
          <PageGuard at={key}><Routes>
            <Route path="/" element={<Home />} />
            <Route path="/setup" element={<Navigate to="/" replace />} />
            <Route path="/plan" element={<MyPlan />} />
            <Route path="/funds" element={<Funds />} />
            <Route path="/universe" element={<Navigate to="/funds" replace />} />
            <Route path="/funds/:classId" element={<Fund />} />
            <Route path="/compare" element={<Compare />} />
            <Route path="/lists" element={<Lists />} />
            <Route path="/lists/:id" element={<ListPage />} />
            <Route path="/peer-groups" element={<PeerGroups />} />
            <Route path="/manual-funds" element={<ManualFunds />} />
            <Route path="/manual-funds/:id" element={<ManualFundPage />} />
            <Route path="/watchlist" element={<Watchlist />} />
            <Route path="/alerts" element={<Alerts />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/jobs" element={<Jobs />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes></PageGuard>
        </div>
      </Frame>
    </ProgramContext>
  );
}
