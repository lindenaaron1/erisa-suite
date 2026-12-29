// What the first page asks for: who the program is for the SEC, the Tiingo plan and the tick box. One row.
import { one, query, type Queryable } from '../db/pool.js';
import { keyHint, readTiingoKey } from './secrets.js';
import type { TiingoPlan } from '../vendors/budget.js';

export interface SetupView {
  done: boolean;
  tiingo: 'set' | 'none';
  keyHint: string | null;
  tiingoPlan: TiingoPlan;
  contactName: string;
  contactEmail: string;
  agreed: boolean;
}
export interface Contact { name: string; email: string }

interface Row { contact_name: string; contact_email: string; tiingo_plan: TiingoPlan; agreed_at: string | null }

const EMPTY: Row = { contact_name: '', contact_email: '', tiingo_plan: 'free', agreed_at: null };

const read = async (db: Queryable): Promise<Row> => (await one<Row>('SELECT contact_name, contact_email, tiingo_plan, agreed_at::text FROM setup', [], db)) ?? EMPTY;

export async function setupView(db: Queryable, dataFolder: string): Promise<SetupView> {
  const r = await read(db);
  const key = readTiingoKey(dataFolder);
  return { done: r.agreed_at !== null && r.contact_name !== '' && r.contact_email !== '', tiingo: key ? 'set' : 'none', keyHint: keyHint(key), tiingoPlan: r.tiingo_plan, contactName: r.contact_name, contactEmail: r.contact_email, agreed: r.agreed_at !== null };
}

export async function setupDone(db: Queryable): Promise<boolean> {
  const r = await read(db);
  return r.agreed_at !== null && r.contact_name !== '' && r.contact_email !== '';
}

export async function contactOf(db: Queryable): Promise<Contact | null> {
  const r = await read(db);
  return r.contact_name && r.contact_email ? { name: r.contact_name, email: r.contact_email } : null;
}

export async function tiingoPlanOf(db: Queryable): Promise<TiingoPlan> {
  return (await read(db)).tiingo_plan;
}

export async function saveContact(db: Queryable, c: Contact, agreed = false): Promise<void> {
  await query(
    `INSERT INTO setup (id, contact_name, contact_email, agreed_at) VALUES (true, $1, $2, CASE WHEN $3 THEN now() END)
     ON CONFLICT (id) DO UPDATE SET contact_name = EXCLUDED.contact_name, contact_email = EXCLUDED.contact_email, agreed_at = COALESCE(setup.agreed_at, EXCLUDED.agreed_at), updated_at = now()`,
    [c.name, c.email, agreed], db);
}

export async function saveTiingoPlan(db: Queryable, plan: TiingoPlan): Promise<void> {
  await query('INSERT INTO setup (id, tiingo_plan) VALUES (true, $1) ON CONFLICT (id) DO UPDATE SET tiingo_plan = EXCLUDED.tiingo_plan, updated_at = now()', [plan], db);
}

/** Pure: what is wrong with a contact, in plain words; null when it is fine. */
export function contactProblem(name: unknown, email: unknown): string | null {
  if (typeof name !== 'string' || name.trim().length < 2) return 'Enter your name or your company\'s name.';
  if (name.length > 100) return 'The name is too long (100 characters at most).';
  if (typeof email !== 'string' || !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/.test(email.trim())) return 'Enter a full e-mail address, such as name@example.com.';
  if (email.length > 200) return 'The e-mail address is too long.';
  // it goes into a request header, which carries plain characters only
  if (!/^[\x20-\x7e]+$/.test(email.trim())) return 'The e-mail address has a character that cannot be sent.';
  return null;
}
