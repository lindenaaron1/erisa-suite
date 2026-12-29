// Talks to the program's own server on this computer.

/** A refusal in the server's own words. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly setup = false) { super(message); }
}

const NO_SERVER = 'The program does not answer. Check that ERISA Suite is still running, then try again.';

async function send(path: string, method: string, body?: unknown): Promise<Response> {
  const raw = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': raw ? 'application/zip' : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch { throw new ApiError(0, NO_SERVER); }
  if (res.ok) return res;
  const said = await res.json().catch(() => null) as { error?: string; message?: string; setup?: boolean } | null;
  const setup = res.status === 409 && said?.setup === true;
  if (setup) window.dispatchEvent(new Event('erisa:setup'));
  throw new ApiError(res.status, said?.error ?? said?.message ?? (res.status >= 500 ? 'Something went wrong in the program. Try again.' : `The program refused this (${res.status}).`), setup);
}

async function json<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await send(path, method, body);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export const get = <T,>(path: string): Promise<T> => json<T>(path, 'GET');
export const post = <T,>(path: string, body?: unknown): Promise<T> => json<T>(path, 'POST', body ?? {});
export const put = <T,>(path: string, body: unknown): Promise<T> => json<T>(path, 'PUT', body);
export const patch = <T,>(path: string, body: unknown): Promise<T> => json<T>(path, 'PATCH', body);
export const del = <T,>(path: string): Promise<T> => json<T>(path, 'DELETE');

/** The file name the server gives, or the fallback. */
export function fileNameOf(header: string | null, fallback: string): string {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '');
  if (m) { try { return decodeURIComponent(m[1]!); } catch { /* not encoded as it says */ } }
  return /filename="?([^";]+)"?/i.exec(header ?? '')?.[1]?.trim() || fallback;
}

/** Fetches a file and hands it to the browser's own download. */
export async function download(path: string, fallback: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<string> {
  const res = await send(path, method, method === 'POST' ? body ?? {} : undefined);
  const name = fileNameOf(res.headers.get('content-disposition'), fallback);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}

interface Queued { readonly task_id?: number | string; readonly status?: string }
interface Task<T> { readonly status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted'; readonly result: T | null; readonly error: string | null }

/** Starts work that may take a while, and waits for its result: either it comes at once, or the server gives a task to ask about. */
export async function runTask<T>(path: string, body?: unknown, every = 2500): Promise<T> {
  const first = await post<T & Queued>(path, body);
  if (first?.status !== 'queued' || first.task_id === undefined) return first;
  for (;;) {
    await new Promise((r) => setTimeout(r, every));
    const t = await get<Task<T>>(`/api/tasks/${first.task_id}`);
    if (t.status === 'done') return t.result as T;
    if (t.status === 'failed') throw new ApiError(500, t.error ?? 'The work did not finish.');
    if (t.status === 'interrupted') throw new ApiError(500, 'The work was stopped before it was done. Start it again.');
  }
}

export const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));
