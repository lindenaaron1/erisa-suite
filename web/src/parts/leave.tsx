import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useBlocker } from 'react-router-dom';
import { ConfirmModal } from '../ui';

const Ask = ({ onStay, onLeave }: { readonly onStay: () => void; readonly onLeave: () => void }) => (
  <ConfirmModal title="Discard what you typed?" confirmLabel="Discard" cancelLabel="Keep typing" destructive startOnCancel onCancel={onStay} onConfirm={onLeave}>It is not saved yet.</ConfirmModal>
);

/** For a window with fields: `leave` closes it, and asks first when something was typed. `question` belongs beside the window. */
export function useLeave(typed: boolean, close: () => void): { readonly leave: () => void; readonly question: ReactNode } {
  const [asking, setAsking] = useState(false);
  return {
    leave: () => { if (typed) setAsking(true); else close(); },
    question: asking ? <Ask onStay={() => setAsking(false)} onLeave={() => { setAsking(false); close(); }} /> : null,
  };
}

/** For a whole page with fields: also asks before another page opens, before going back, and before the window closes. */
export function useLeavePage(typed: boolean): { readonly question: ReactNode; /** Lets the next page open without asking, after saving. */ readonly free: () => void } {
  const freed = useRef(false);
  const blocker = useBlocker(useCallback(() => typed && !freed.current, [typed]));
  useEffect(() => {
    if (!typed) return;
    const stop = (e: BeforeUnloadEvent): void => { if (!freed.current) e.preventDefault(); };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [typed]);
  return { question: blocker.state === 'blocked' ? <Ask onStay={blocker.reset} onLeave={blocker.proceed} /> : null, free: () => { freed.current = true; } };
}
