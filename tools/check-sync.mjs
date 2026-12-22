// Compare src/ with the copies Browsevo ships. Usage: node tools/check-sync.mjs <extension-repo> <site-repo>
import fs from 'node:fs';
import path from 'node:path';
const [ext, site] = process.argv.slice(2);
if (!ext || !site) { console.error('usage: node tools/check-sync.mjs <extension-repo> <site-repo>'); process.exit(2); }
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
