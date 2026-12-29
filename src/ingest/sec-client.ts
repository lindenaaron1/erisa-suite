// Every request to the SEC: at most eight a second, tried again after a failure, and with the person's name and e-mail
// address in the User-Agent as the SEC asks. The contact goes to sec.gov addresses only, or, in a test, to a stand-in
// on this computer and nowhere else.
import type { Contact } from '../setup/store.js';

export interface SecClientOptions {
  /** null until the setup is saved: then nothing is asked of the SEC */
  contact: Contact | null;
  /** never more than 8 */
  maxRps?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutSignal?: (ms: number) => AbortSignal;
  log?: (line: string) => void;
  /** told when the SEC's block makes the program wait, and until when */
  onWait?: (until: Date) => void;
  /** in a test: an address on this computer that gets every request instead of the SEC */
  testAddress?: string | null;
}

/** Pure: whether an address belongs to the SEC. */
export function isSecAddress(url: string): boolean {
  const u = new URL(url);
  return u.protocol === 'https:' && (u.hostname === 'sec.gov' || u.hostname.endsWith('.sec.gov'));
}

/** Pure: the User-Agent the SEC asks for: a name and an e-mail address, in characters a header can carry. */
export function secUserAgent(c: Contact): string {
  const plain = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
  return `${plain(c.name) || 'Individual'} ${plain(c.email)}`;
}

export const SEC_RANGE_TIMEOUT_MS = 300_000;
export const SEC_REQUEST_TIMEOUT_MS = 300_000;

/** Pure: whether an error is one a fresh try may cure: a dropped connection, or a try's time limit reached. */
export function transientError(e: unknown): boolean {
  if (isTimeout(e)) return true;
  const msg = (e as Error | null)?.message ?? String(e);
  return /terminated|ECONNRESET|socket hang up|fetch failed|ETIMEDOUT|EPIPE|aborted/i.test(msg);
}

/** Pure: whether an error is a try's time limit reached. */
export function isTimeout(e: unknown): boolean {
  return (e as Error | null)?.name === 'TimeoutError';
}

/** An answer that points away from the SEC. Asking again would not change it. */
class OtherAddress extends Error {}

const reasonOf = (e: unknown): string => ((e as Error | null)?.message ?? String(e));

/**
 * Requests leave evenly spaced, one every 1/rps of a second. Nothing is saved up: after a pause, and at the start, the
 * first second holds no more requests than any other.
 */
export class SecRateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private readonly rps: number,
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.tokens = 1;
    this.last = now();
  }
  async take(): Promise<void> {
    for (;;) {
      const t = this.now();
      const elapsed = (t - this.last) / 1000;
      this.last = t;
      this.tokens = Math.min(1, this.tokens + elapsed * this.rps);
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await this.sleep(Math.ceil(((1 - this.tokens) / this.rps) * 1000));
    }
  }
}

/**
 * The SEC's file store answers 403 with the code "AccessDenied" for a file that is not there, such as the index of a
 * holiday. A program it has blocked gets a page in HTML instead.
 */
async function saysNoSuchFile(res: Response): Promise<boolean> {
  return /xml/i.test(res.headers.get('content-type') ?? '') && /<Code>AccessDenied<\/Code>/.test(await res.text().catch(() => ''));
}

export class SecClient {
  private readonly userAgent: string | null;
  private readonly limiter: SecRateLimiter;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private blockedUntil = 0;
  private readonly now: () => number;
  private readonly timeoutSignal: (ms: number) => AbortSignal;
  private readonly log: (line: string) => void;
  private readonly onWait: (until: Date) => void;
  private readonly testAddress: string | null;
  requestCount = 0;

  constructor(opts: SecClientOptions) {
    const rps = Math.max(1, Math.min(8, opts.maxRps ?? 8));
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.limiter = new SecRateLimiter(rps, this.now, this.sleep);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutSignal = opts.timeoutSignal ?? ((ms) => AbortSignal.timeout(ms));
    this.log = opts.log ?? ((l) => console.error(l));
    this.onWait = opts.onWait ?? (() => undefined);
    this.userAgent = opts.contact ? secUserAgent(opts.contact) : null;
    this.testAddress = opts.testAddress ?? null;
  }

  /** One throttled request with retries. Throws after the last retry. */
  async request(url: string, init: RequestInit = {}, retries = 4, timeoutMs = SEC_REQUEST_TIMEOUT_MS): Promise<Response> {
    return this.send(url, init, retries, timeoutMs, true);
  }

  /** Follows a redirect only to another address of the SEC: the person's name and e-mail address go nowhere else. */
  private async follow(target: string, init: RequestInit): Promise<Response> {
    let at = target;
    for (let hop = 0; ; hop++) {
      const res = await this.fetchImpl(at, { ...init, redirect: 'manual' });
      const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get('location') : null;
      if (to === null) return res;
      const next = new URL(to, at).href;
      if (this.testAddress ? !next.startsWith(`${this.testAddress}/`) : !isSecAddress(next)) throw new OtherAddress(`The SEC's server pointed to another address (${new URL(next).host}). It was not asked.`);
      if (hop === 4) throw new OtherAddress('The SEC\'s server pointed on and on to other addresses.');
      await res.body?.cancel();
      at = next;
      (init.headers as Headers).set('Host', new URL(at).host);
      await this.limiter.take();
      this.requestCount += 1;
    }
  }

  private static what(url: string, init: RequestInit): string {
    const range = new Headers(init.headers ?? {}).get('Range');
    return range ? `${url} ${range}` : url;
  }

  /**
   * The tries of one request. `retryTimeouts` false (inside withBodyRetry, which then tries the whole read again): a
   * try's time limit reached is thrown at once, so a read that never answers is tried 5 times in all, not 5 times 5.
   */
  private async send(url: string, init: RequestInit, retries: number, timeoutMs: number, retryTimeouts: boolean): Promise<Response> {
    if (!isSecAddress(url)) throw new Error(`Not an address of the SEC: ${new URL(url).host}`);
    if (!this.userAgent) throw new Error('Enter your name and e-mail address first: the SEC asks every program to say who it is.');
    // In a test nothing goes to the SEC: the stand-in on this computer gets the request, with the SEC's host as the first part of the path.
    const asked = new URL(url);
    const target = this.testAddress ? `${this.testAddress}/${asked.host}${asked.pathname}${asked.search}` : url;
    let attempt = 0;
    const tries = retries + 1;
    for (;;) {
      const wait = this.blockedUntil - this.now();
      if (wait > 0) { this.onWait(new Date(this.blockedUntil)); await this.sleep(wait); }
      await this.limiter.take();
      this.requestCount += 1;
      const headers = new Headers(init.headers ?? {});
      headers.set('User-Agent', this.userAgent);
      if (!headers.has('Accept-Encoding')) headers.set('Accept-Encoding', 'gzip, deflate');
      headers.set('Host', new URL(target).host);
      let res: Response | null = null;
      let err: unknown = null;
      try {
        const limit = this.timeoutSignal(timeoutMs);
        res = await this.follow(target, { ...init, headers, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit });
      } catch (e) {
        err = e;
      }
      if (err instanceof OtherAddress) throw err;
      if (res && res.status < 400) return res;
      if (res && res.status === 403 && (await saysNoSuchFile(res.clone()))) return new Response(null, { status: 404 });
      if (res && (res.status === 403 || res.status === 429)) {
        this.blockedUntil = this.now() + 10 * 60 * 1000;
      }
      if (res && res.status === 404) return res; // caller decides; nothing to retry
      if (err && isTimeout(err) && !retryTimeouts) throw err;
      attempt += 1;
      const backoff = Math.min(60_000, 1000 * 2 ** attempt);
      const next = attempt > retries ? 'giving up' : `trying again in ${backoff / 1000} s`;
      if (err && isTimeout(err)) this.log(`SEC request timed out after ${timeoutMs / 1000} s (try ${attempt} of ${tries}): ${SecClient.what(url, init)}; ${next}`);
      else this.log(`SEC request retry (try ${attempt} of ${tries}${res ? ` answered ${res.status}` : `: ${reasonOf(err)}`}): ${SecClient.what(url, init)}; ${next}`);
      if (attempt > retries) {
        if (res) return res;
        throw err instanceof Error ? err : new Error(String(err));
      }
      await this.sleep(backoff);
    }
  }

  async getText(url: string): Promise<string> {
    return this.withBodyRetry(url, {}, SEC_REQUEST_TIMEOUT_MS, async (res) => {
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return res.text();
    });
  }

  async getJson<T = unknown>(url: string): Promise<T> {
    return this.withBodyRetry(url, { headers: { Accept: 'application/json' } }, SEC_REQUEST_TIMEOUT_MS, async (res) => {
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return (await res.json()) as T;
    });
  }

  async getBuffer(url: string): Promise<Buffer> {
    return this.withBodyRetry(url, {}, SEC_REQUEST_TIMEOUT_MS, async (res) => {
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    });
  }

  async fetchBody(url: string, init: RequestInit = {}): Promise<{ status: number; ok: boolean; body: Buffer }> {
    return this.withBodyRetry(url, init, SEC_REQUEST_TIMEOUT_MS, async (res) => ({ status: res.status, ok: res.ok, body: Buffer.from(await res.arrayBuffer()) }));
  }

  /**
   * A connection can drop while the body is being read ("terminated"), or a try reach its time limit; the whole read is
   * tried again, at most `retries` times, each time limit and retry logged.
   */
  private async withBodyRetry<T>(url: string, init: RequestInit, timeoutMs: number, read: (res: Response) => Promise<T>, retries = 4): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await read(await this.send(url, init, 4, timeoutMs, false));
      } catch (e) {
        const transient = transientError(e);
        attempt += 1;
        if (!transient) throw e;
        const backoff = Math.min(60_000, 2000 * 2 ** attempt);
        const next = attempt > retries ? 'giving up' : `trying again in ${backoff / 1000} s`;
        if (isTimeout(e)) this.log(`SEC request timed out after ${timeoutMs / 1000} s (try ${attempt} of ${retries + 1}): ${SecClient.what(url, init)}; ${next}`);
        else this.log(`SEC request retry (try ${attempt} of ${retries + 1}: ${reasonOf(e)}): ${SecClient.what(url, init)}; ${next}`);
        if (attempt > retries) throw e;
        await this.sleep(backoff);
      }
    }
  }

  async head(url: string): Promise<{ status: number; length: number | null; etag: string | null; lastModified: string | null; acceptRanges: boolean }> {
    const res = await this.request(url, { method: 'HEAD' });
    const len = res.headers.get('content-length');
    return {
      status: res.status,
      length: len ? Number(len) : null,
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
      acceptRanges: (res.headers.get('accept-ranges') ?? '').includes('bytes'),
    };
  }

  /** Byte range [start, end] inclusive. Throws unless the server answers 206. */
  async getRange(url: string, start: number, end: number): Promise<Buffer> {
    return this.withBodyRetry(url, { headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' } }, SEC_RANGE_TIMEOUT_MS, async (res) => {
      if (res.status !== 206) throw new Error(`Range request to ${url} answered ${res.status}, not 206`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== end - start + 1) throw new Error(`terminated: short range body (${buf.length} of ${end - start + 1} bytes)`);
      return buf;
    });
  }
}
