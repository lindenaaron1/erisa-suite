import { describe, expect, it } from 'vitest';
import { DISK_FULL, NO_CONNECTION, NO_FILE_LIST, passesByItself, plainReason } from '../src/jobs/plain-reason.js';

describe('why a job stopped, in plain words', () => {
  it('names a missing connection, a full disk and a website\'s answer', () => {
    for (const m of ['fetch failed', 'terminated', 'read ECONNRESET', 'getaddrinfo ENOTFOUND www.sec.gov', 'The operation was aborted due to timeout']) expect(plainReason(m)).toBe(NO_CONNECTION);
    for (const m of ['could not extend file "base/16384/2613": No space left on device', 'ENOSPC: no space left on device, write']) expect(plainReason(m)).toBe(DISK_FULL);
    expect(plainReason('GET https://www.sec.gov/files/a.zip -> 403 Forbidden')).toBe('The SEC does not take requests from this computer at the moment (answer 403).');
    expect(plainReason('GET https://data.sec.gov/submissions/CIK1.json -> 503')).toBe('The SEC had a fault (answer 503).');
    expect(plainReason('GET https://home.example.com/x -> 404')).toBe('home.example.com did not give a file that is needed (answer 404).');
    expect(plainReason('Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON')).toBe('The answer was an error page instead of data.');
  });
  it('leaves every other message as it is', () => {
    for (const m of ['The SEC did not answer.', 'One file was damaged.', '']) expect(plainReason(m)).toBe(m);
  });
  it('knows what passes without a person, from the first message and from its plain words', () => {
    for (const m of ['fetch failed', 'GET https://www.sec.gov/a -> 429', 'GET https://www.sec.gov/a -> 503', NO_FILE_LIST]) {
      expect(passesByItself(m)).toBe(true);
      expect(passesByItself(`"Holdings" did not finish: ${plainReason(m)}`)).toBe(true);
    }
    for (const m of ['No space left on device', 'GET https://www.sec.gov/a -> 404', 'One file was damaged.', null]) expect(passesByItself(m)).toBe(false);
  });
});
