// Compare src/ with the copies Browsevo ships. Usage: node tools/check-sync.mjs <extension-repo> <site-repo>
import fs from 'node:fs';
import path from 'node:path';
// Defaults = the owner's local checkouts, so `npm publish` (prepublishOnly) needs no arguments.
const [ext = 'D:/Portable progs/Chrome ext/Prax9 - Browsevo', site = 'D:/Projects/browsevo-live'] = process.argv.slice(2);
for (const dir of [ext, site]) if (!fs.existsSync(dir)) { console.error('missing checkout: ' + dir); process.exit(2); }
const pairs = [
  ['src/chrome-session-reader.js', path.join(ext, 'src/js/newtab/chrome-session-reader.js')],
  ['src/arc-import-reader.js', path.join(site, 'assets/arc-import-reader.js')],
];
let bad = 0;
for (const [mine, theirs] of pairs) {
  const same = fs.readFileSync(mine).equals(fs.readFileSync(theirs));
  console.log((same ? 'SAME  ' : 'DIFF  ') + mine + '  vs  ' + theirs);
  if (!same) bad += 1;
}
process.exit(bad ? 1 : 0);
