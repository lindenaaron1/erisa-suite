import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useToast } from '../ui';
import { ApiError, get, words } from './api';
import type { LoadState, Setup } from './types';

export interface Program {
  readonly setup: Setup;
  readonly setSetup: (s: Setup) => void;
  readonly load: LoadState | null;
  readonly reloadLoad: () => void;
  /** How many months of returns a Fund Score needs. */
  readonly minMonths: number;
  readonly reloadRules: () => void;
  readonly openAlerts: number;
  readonly reloadAlerts: () => void;
}
export const ProgramContext = createContext<Program | null>(null);

export interface Loaded<T> {
  readonly data: T | null; readonly error: string | null; readonly status: number | null; readonly loading: boolean; readonly reload: () => void; readonly set: (data: T) => void;
  /** Asks again and is done when the new answer is on the page. Work that says "done" waits for it, so that nobody acts on the old rows. */
  readonly fresh: () => Promise<void>;
}

/** Asks for an address and keeps the last answer on the page while asking again. A null address asks for nothing. */
export function useGet<T>(path: string | null): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null; status: number | null; loading: boolean }>({ path, data: null, error: null, status: null, loading: path !== null });
  const [turn, setTurn] = useState(0);
  // More data is there after each part of the first load, so the page asks again.
  const load = useContext(ProgramContext)?.load;
  const part = load ? `${load.usable} ${load.state === 'done'}` : null;
  const seen = useRef(part);
  useEffect(() => {
    if (part === null || part === seen.current) return;
    if (seen.current !== null) setTurn((t) => t + 1);
    seen.current = part;
  }, [part]);
  useEffect(() => {
    if (path === null) { setState({ path, data: null, error: null, status: null, loading: false }); return; }
    let on = true;
    setState((s) => (s.path === path ? { ...s, loading: true } : { path, data: null, error: null, status: null, loading: true }));
    get<T>(path).then(
      (data) => { if (on) setState({ path, data, error: null, status: 200, loading: false }); },
      (e: unknown) => { if (on) setState((s) => ({ ...s, error: words(e), status: e instanceof ApiError ? e.status : 0, loading: false })); },
    );
    return () => { on = false; };
  }, [path, turn]);
  const reload = useCallback(() => setTurn((t) => t + 1), []);
  const set = useCallback((data: T) => setState((s) => ({ ...s, data, error: null, loading: false })), []);
  const fresh = useCallback(async (): Promise<void> => {
    if (path === null) return;
    // a fault shows in the page's own place, as after any other question
    try { const data = await get<T>(path); setState((s) => (s.path === path ? { path, data, error: null, status: 200, loading: false } : s)); } catch { setTurn((t) => t + 1); }
  }, [path]);
  const now = state.path === path ? state : { data: null, error: null, status: null, loading: path !== null };
  return { data: now.data, error: now.error, status: now.status, loading: now.loading, reload, set, fresh };
}

export function useLater<T>(value: T, ms = 250): T {
  const [late, setLate] = useState(value);
  useEffect(() => { const t = setTimeout(() => setLate(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return late;
}

/** What to say after work: a sentence, or one that the person should not miss. */
export type Said = void | string | { readonly warning: string };
/** Runs one piece of work at a time, shows how it went as a message at the top, and says what is busy. */
export function useWork(): { readonly busy: string | null; readonly run: (id: string, work: () => Promise<Said>) => Promise<boolean> } {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const now = useRef(false);
  const run = useCallback(async (id: string, work: () => Promise<Said>) => {
    if (now.current) return false;
    now.current = true;
    setBusy(id);
    try {
      const said = await work();
      if (typeof said === 'string') toast({ title: said, variant: 'success' });
      else if (said) toast({ title: said.warning, variant: 'warning' });
      return true;
    } catch (e) {
      toast({ title: 'That did not work.', message: words(e), variant: 'error' });
      return false;
    } finally { now.current = false; setBusy(null); }
  }, [toast]);
  return { busy, run };
}

export function useTitle(title: string): void {
  useEffect(() => { document.title = title === 'Home' ? 'ERISA Suite' : `${title} | ERISA Suite`; }, [title]);
}

export function useProgram(): Program {
  const p = useContext(ProgramContext);
  if (!p) throw new Error('No program around this page');
  return p;
}

/** The state of the first load: asked every 2 seconds while it runs, every 10 while it stands still, and no more once it is done. */
export function useLoadState(on: boolean): Loaded<LoadState> {
  const load = useGet<LoadState>(on ? '/api/load' : null);
  const { data, error, reload } = load;
  const state = data?.state;
  useEffect(() => {
    if (!on || (state === 'done' && !error)) return;
    const t = setInterval(reload, error || state === 'paused' || state === 'failed' ? 10_000 : 2_000);
    return () => clearInterval(t);
  }, [on, state, error, reload]);
  return load;
}
