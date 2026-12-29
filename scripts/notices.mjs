// Writes THIRD_PARTY_NOTICES.md from what the last build put into the program. Run it after a package has changed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const parts = [['The server', 'dist/server/licences.txt'], ['The pages', 'dist/web/assets/licences.txt'], ['The window program of the installed version', 'desktop/licences/Window program packages.txt']];
for (const [, file] of parts) if (!existsSync(path.join(root, file))) throw new Error(`${file} is missing. Run "npm run build" first.`);

const text = `# Third-party notices

ERISA Suite holds the software below. Each part keeps its own licence. The running program shows the texts of its server
and its pages at \`/assets/licences.txt\`. The installed program brings Electron, Node.js and PostgreSQL along: their
licences are in [desktop/licences](desktop/licences) and, for all of them, in the folder \`licences\` of the installed
program. This file is made by \`npm run notices\` after a build.

The program loads public data from the U.S. Securities and Exchange Commission and the U.S. Department of the Treasury,
and, when you enter a key of your own, prices from Tiingo under your agreement with Tiingo. No such data comes with the
program.

${parts.map(([title, file]) => `## ${title}\n\n\`\`\`text\n${read(file).trim()}\n\`\`\``).join('\n\n')}
`;
// The design files of the pages are no packages: their notices stand beside them, and have to be here word for word.
const beside = 'web/src/ui/vendor/licences.txt';
if (!text.includes(read(beside).trim())) throw new Error(`The texts of ${beside} are not in the notices word for word.`);
// The packages inside the pages are found by the build itself (web/build/package-licences.ts).
for (const name of ['react', 'react-dom']) if (!text.includes('\n' + name + ' ')) throw new Error(name + ' is missing in the notices.');
writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), text);
console.log(`THIRD_PARTY_NOTICES.md: ${text.split('\n').length} lines`);
