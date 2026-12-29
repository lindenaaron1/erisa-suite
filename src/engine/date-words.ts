// Dates inside the program's sentences, written the way people write them.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const parts = (iso: string): { year: string; month: string; day: number | null } | null => {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(iso));
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? { year: m[1]!, month, day: m[3] ? Number(m[3]) : null } : null;
};

/** Pure: "2026-12-27", or a stamp that starts so, as "December 27, 2026". Anything else comes back as given. */
export function dayWords(iso: string): string {
  const p = parts(iso);
  return p && p.day ? `${p.month} ${p.day}, ${p.year}` : String(iso);
}

/** Pure: "2026-06" or "2026-06-01" as "June 2026". Anything else comes back as given. */
export function monthWords(iso: string): string {
  const p = parts(iso);
  return p ? `${p.month} ${p.year}` : String(iso);
}
