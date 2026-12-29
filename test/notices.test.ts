import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// One package of the server carries other packages inside its own files. No folder of theirs exists, so they are easily forgotten.
it('the notices name the packages that come along as copies inside another one', () => {
  const notices = readFileSync(path.resolve(import.meta.dirname, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8');
  for (const line of ['Copyright (c) 2020 Lea Verou', 'Copyright 2020 Intel Corporation', 'Copyright (c) 2021 Jason Miller', 'rxjs (a copy inside puppeteer-core)'])
    expect(notices.includes(line), `${line}: run "npm run build" and "npm run notices".`).toBe(true);
});
