// Why a job stopped, in words a person can use, and whether it passes by itself.

export const DISK_FULL = 'The disk is full. Make room on it, then try again.';
export const NO_CONNECTION = 'There was no connection to the internet, or it broke off.';
const ERROR_PAGE = 'The answer was an error page instead of data.';

const siteOf = (host: string): string => (/(^|\.)sec\.gov$/i.test(host) ? 'The SEC' : host);

/** Pure: an error of the network, the disk or a website as a sentence; every other message stays as it is. */
export function plainReason(message: string): string {
  if (/no space left on device|ENOSPC|disk full|could not extend file/i.test(message)) return DISK_FULL;
  const answer = /(?:GET|HEAD|Range request to) https?:\/\/([^/\s]+)\S*(?: ->| answered) (\d{3})\b/.exec(message);
  if (answer) {
    const site = siteOf(answer[1]!); const status = Number(answer[2]);
    if (status === 403 || status === 429) return `${site} does not take requests from this computer at the moment (answer ${status}).`;
    if (status >= 500) return `${site} had a fault (answer ${status}).`;
    return `${site} did not give a file that is needed (answer ${status}).`;
  }
  if (/is not valid JSON|Unexpected token .* in JSON/i.test(message)) return ERROR_PAGE;
  if (/^(fetch failed|terminated|socket hang up)\b|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|aborted due to timeout/i.test(message)) return NO_CONNECTION;
  return message;
}

/** Pure: whether trying again later can help without a person: no connection, or a website that is closed or busy. */
export function passesByItself(message: string | null): boolean {
  const m = plainReason(message ?? '');
  return m.includes(NO_CONNECTION) || m.includes(ERROR_PAGE) || m.includes(NO_FILE_LIST) || /\((?:answer|HTTP) (?:403|429|5\d\d)\)/.test(m);
}

/** A page of the SEC that opens, but without the files it lists on other days. */
export const NO_FILE_LIST = 'The SEC\'s page lists no files at the moment.';
