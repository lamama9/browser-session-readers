import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const reader = createRequire(import.meta.url)('../src/chrome-session-reader.js');
const dir = new URL('./fixtures/snss/', import.meta.url);
const fixture = prefix => {
  const name = fs.readdirSync(dir).find(n => n.startsWith(prefix));
  return { name, bytes: new Uint8Array(fs.readFileSync(new URL(name, dir))) };
};

// ---- tiny SNSS builder -------------------------------------------------
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pad = b => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const str = s => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([i32(b.length), pad(b)]); };
const str16 = s => { const b = Buffer.from(s, 'utf16le'); return Buffer.concat([i32(s.length), pad(b)]); };
const pickle = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([i32(body.length), body]); };
const rec = (id, payload) => { const h = Buffer.alloc(3); h.writeUInt16LE(payload.length + 1); h[2] = id; return Buffer.concat([h, payload]); };
const snss = (...records) => new Uint8Array(Buffer.concat([Buffer.from('SNSS'), i32(3), ...records]));
const nav = (tab, index, url, title) => rec(6, pickle(i32(tab), i32(index), str(url), str16(title)));

function tinySession() {
  return snss(
    rec(0, Buffer.concat([i32(1), i32(10)])), rec(2, Buffer.concat([i32(10), i32(0)])), nav(10, 0, 'https://a.example/', 'A'),
    rec(0, Buffer.concat([i32(1), i32(11)])), rec(2, Buffer.concat([i32(11), i32(1)])),
    nav(11, 0, 'https://old.example/', 'Old'), nav(11, 1, 'https://b.example/page', 'B page'), rec(7, Buffer.concat([i32(11), i32(1)])),
    rec(12, Buffer.concat([i32(11), i32(1)])),
    rec(0, Buffer.concat([i32(1), i32(12)])), rec(2, Buffer.concat([i32(12), i32(2)])), nav(12, 0, 'chrome://settings/', 'Settings'),
    rec(0, Buffer.concat([i32(1), i32(13)])), rec(2, Buffer.concat([i32(13), i32(3)])), nav(13, 0, 'https://closed.example/', 'Closed'),
    rec(16, Buffer.concat([i32(13), u64(1)])),
    rec(0, Buffer.concat([i32(2), i32(20)])), rec(2, Buffer.concat([i32(20), i32(0)])), nav(20, 0, 'https://w2.example/', 'W2'),
    rec(25, Buffer.concat([i32(10), i32(0), u64(7), u64(9), i32(1), i32(0)])),
    rec(25, Buffer.concat([i32(11), i32(0), u64(7), u64(9), i32(1), i32(0)])),
    rec(27, pickle(u64(7), u64(9), str16('Tiny group'), i32(5), i32(0)))
  );
}

test('real Session_ file: windows, URLs, pinned and tab group', () => {
  const { name, bytes } = fixture('Session_');
  const r = reader.parse(bytes, { fileName: name });
  assert.equal(r.recognized, true);
  assert.equal(r.kind, 'session');
  assert.deepEqual([r.summary.windows, r.summary.tabs, r.summary.groups], [2, 5, 1]);
  const [w1, w2] = r.payload.workspaces;
  assert.match(w1.workspace.name, /^Chrome window 1 · 2026-12-16$/);
  assert.deepEqual(w1.tabs.map(t => t.url), [
    'https://example.com/',
    'https://en.wikipedia.org/wiki/Chromium_(web_browser)',
    'https://en.wikipedia.org/wiki/Session_(computer_science)'
  ]);
  assert.equal(w1.groups.length, 1);
  assert.equal(w1.groups[0].title, 'Research');
  assert.equal(w1.groups[0].color, 'blue');
  assert.deepEqual(w1.tabs.map(t => t.workspaceGroupId), [null, w1.groups[0].id, w1.groups[0].id]);
  assert.equal(w2.tabs[0].url, 'https://www.iana.org/domains/reserved');
  assert.equal(w2.tabs[0].pinned, true);
  assert.equal(w2.tabs[1].pinned, false);
  // the closed tab, about:blank and the extension page are not recovered
  const all = r.payload.workspaces.flatMap(e => e.tabs.map(t => t.url)).join('\n');
  assert.doesNotMatch(all, /closeme|about:|chrome-extension/);
});

test('real Tabs_ file: one Recently closed Workspace with group and pinned', () => {
  const { name, bytes } = fixture('Tabs_');
  const r = reader.parse(bytes, { fileName: name });
  assert.equal(r.recognized, true);
  assert.equal(r.kind, 'tabs');
  assert.equal(r.payload.workspaces.length, 1);
  const w = r.payload.workspaces[0];
  assert.match(w.workspace.name, /^Recently closed in Chrome · 2026-12-16$/);
  const urls = w.tabs.map(t => t.url);
  assert.ok(urls.includes('https://example.org/closeme'));
  assert.ok(urls.includes('https://example.com/'));
  assert.equal(w.tabs.find(t => t.url.includes('iana.org')).pinned, true);
  assert.equal(w.groups[0].title, 'Research');
  assert.equal(w.tabs.filter(t => t.workspaceGroupId === w.groups[0].id).length, 2);
  assert.doesNotMatch(urls.join('\n'), /about:|chrome-extension/);
});

test('real files parse the same when the name is unknown (layout fallback)', () => {
  assert.equal(reader.parse(fixture('Session_').bytes, { fileName: 'renamed' }).kind, 'session');
  assert.equal(reader.parse(fixture('Tabs_').bytes, { fileName: 'renamed' }).kind, 'tabs');
});

test('hand-built SNSS: order, selected navigation, pinned, closed tab, filtering, group', () => {
  const r = reader.parse(tinySession(), { fileName: 'Session_13441892335404217', space: { id: 'sp1', name: 'S' } });
  assert.equal(r.recognized, true);
  assert.deepEqual([r.summary.windows, r.summary.tabs, r.summary.groups], [2, 3, 1]);
  const [w1, w2] = r.payload.workspaces;
  assert.deepEqual(w1.tabs.map(t => t.url), ['https://a.example/', 'https://b.example/page']);
  assert.equal(w1.tabs[1].title, 'B page');
  assert.equal(w1.tabs[1].pinned, true);
  assert.equal(w1.groups[0].title, 'Tiny group');
  assert.equal(w1.groups[0].color, 'pink');
  assert.equal(w2.tabs[0].url, 'https://w2.example/');
  assert.equal(r.payload.activeSpaceId, 'sp1');
  assert.ok(r.summary.skipped >= 1);
});

test('payload has the shape the safe import preview expects', () => {
  const r = reader.parse(tinySession(), { fileName: 'Session_13441892335404217' });
  const p = r.payload;
  assert.equal(p.format, 'tabs-control-workspaces-export');
  assert.equal(p.formatVersion, 2);
  assert.equal(p.spaces.length, 1);
  assert.equal(p.workspaces.length, p.summary.workspaceCount);
  for (const e of p.workspaces) {
    assert.equal(e.resumeSession, null);
    assert.equal(e.workspace.spaceId, p.spaces[0].id);
    for (const t of e.tabs) {
      assert.match(t.url, /^https?:\/\//);
      assert.equal(t.workspaceId, e.workspace.id);
      assert.equal(typeof t.manualOrder, 'number');
    }
  }
  const again = reader.parse(tinySession(), { fileName: 'Session_13441892335404217' });
  assert.equal(again.payload.workspaces[0].workspace.id, p.workspaces[0].workspace.id);
});

test('garbage, truncated and non-SNSS input never throws', () => {
  const good = fixture('Session_').bytes;
  const cases = [
    new Uint8Array(0), new Uint8Array([1, 2, 3]), new Uint8Array(Buffer.from('not a session file at all')),
    good.slice(0, 5), good.slice(0, 40), good.slice(0, good.length >> 1),
    snss(Buffer.from([0xff, 0xff, 6, 1, 2])), snss(rec(6, Buffer.from([1, 2, 3]))),
    snss(rec(6, pickle(i32(1), i32(0), i32(99999999)))), null, 'text'
  ];
  for (const c of cases) {
    let r;
    assert.doesNotThrow(() => { r = reader.parse(c, { fileName: 'Session_1' }); });
    if (!(c instanceof Uint8Array) || !reader.isSnss(c) || c.length < 100) assert.equal(r.recognized, false);
  }
  // a pseudo-random body after a valid header
  const noise = new Uint8Array(4000); let x = 12345;
  for (let i = 8; i < noise.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; noise[i] = x >> 16; }
  noise.set([0x53, 0x4e, 0x53, 0x53, 3, 0, 0, 0]);
  assert.doesNotThrow(() => reader.parse(noise, { fileName: 'Tabs_1' }));
  assert.doesNotThrow(() => reader.parse(noise, { fileName: 'x' }));
});

test('only http, https, file and ftp addresses are kept', () => {
  const r = reader.parse(snss(
    rec(0, Buffer.concat([i32(1), i32(1)])), rec(2, Buffer.concat([i32(1), i32(0)])), nav(1, 0, 'chrome://history/', 'h'),
    rec(0, Buffer.concat([i32(1), i32(2)])), rec(2, Buffer.concat([i32(2), i32(1)])), nav(2, 0, 'chrome-extension://abc/p.html', 'e'),
    rec(0, Buffer.concat([i32(1), i32(3)])), rec(2, Buffer.concat([i32(3), i32(2)])), nav(3, 0, 'devtools://devtools/x', 'd'),
    rec(0, Buffer.concat([i32(1), i32(4)])), rec(2, Buffer.concat([i32(4), i32(3)])), nav(4, 0, 'about:blank', 'b'),
    rec(0, Buffer.concat([i32(1), i32(5)])), rec(2, Buffer.concat([i32(5), i32(4)])), nav(5, 0, 'file:///C:/docs/a.pdf', 'f'),
    rec(0, Buffer.concat([i32(1), i32(6)])), rec(2, Buffer.concat([i32(6), i32(5)])), nav(6, 0, 'ftp://files.example/x', 'g'),
    rec(0, Buffer.concat([i32(1), i32(7)])), rec(2, Buffer.concat([i32(7), i32(6)])), nav(7, 0, 'javascript:alert(1)', 'j')
  ), { fileName: 'Session_1' });
  assert.equal(r.recognized, true);
  assert.deepEqual(r.payload.workspaces[0].tabs.map(t => t.url), ['file:///C:/docs/a.pdf', 'ftp://files.example/x']);
  const onlyChrome = reader.parse(snss(rec(0, Buffer.concat([i32(1), i32(1)])), nav(1, 0, 'chrome://settings/', 's')), { fileName: 'Session_1' });
  assert.equal(onlyChrome.recognized, false);
});

test('isSnss checks the 4-byte magic', () => {
  assert.equal(reader.isSnss(new Uint8Array(Buffer.from('SNSS'))), true);
  assert.equal(reader.isSnss(new Uint8Array(Buffer.from('SNS'))), false);
  assert.equal(reader.isSnss(new Uint8Array(Buffer.from('{"fo'))), false);
});

test('describe() summarises a session file for the list', () => {
  const f = fixture('Session_');
  const d = reader.describe(f.bytes, { fileName: f.name, lastModified: 0, profile: 'Profile 1' });
  assert.ok(d);
  assert.equal(d.kind, 'session');
  assert.equal(d.profile, 'Profile 1');
  assert.equal(d.fileName, f.name);
  assert.ok(d.windows >= 1 && d.tabs >= 1);
  assert.ok(d.titles.length >= 1 && d.titles.length <= 3);
  assert.match(d.dateLabel, /^\d{4}-\d\d-\d\d$/);
  assert.ok(Number.isFinite(d.dateMs));
  assert.equal(d.result.recognized, true);
});

test('describe() reads a Tabs_ file as kind tabs and rejects junk', () => {
  const f = fixture('Tabs_');
  const d = reader.describe(f.bytes, { fileName: f.name });
  assert.ok(d);
  assert.equal(d.kind, 'tabs');
  assert.equal(d.profile, '');
  assert.equal(reader.describe(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), { fileName: 'Session_1' }), null);
  assert.equal(reader.describe('nope', {}), null);
});

test('profileName goes into workspace names, before the date, and not when absent', () => {
  const { name, bytes } = fixture('Session_');
  const withName = reader.parse(bytes, { fileName: name, profileName: 'Work' });
  assert.match(withName.payload.workspaces[0].workspace.name, /^Chrome window 1 · Work · 2026-12-16$/);
  const without = reader.parse(bytes, { fileName: name });
  assert.match(without.payload.workspaces[0].workspace.name, /^Chrome window 1 · 2026-12-16$/);
  const d = reader.describe(bytes, { fileName: name, profile: 'Work · a@b.c', profileName: 'Work' });
  assert.match(d.result.payload.workspaces[0].workspace.name, / · Work · /);
  const t = fixture('Tabs_');
  assert.match(reader.parse(t.bytes, { fileName: t.name, profileName: 'Work' }).payload.workspaces[0].workspace.name, /^Recently closed in Chrome · Work · 2026-12-16$/);
});

// ---- other Chromium browsers (real files) ----
const urlsOf = r => r.payload.workspaces.flatMap(w => w.tabs.map(t => t.url)).sort();
const THREE = ['https://example.com/', 'https://en.wikipedia.org/wiki/Web_browser', 'https://www.iana.org/domains/reserved'].sort();
for (const [label, prefix, want] of [
  ['Brave', 'brave-Session_', THREE],
  ['Vivaldi', 'vivaldi-Session_', THREE],
  ['Opera', 'opera-Session_', THREE],
  ['Edge', 'edge-Session_', ['https://example.com/', 'https://en.wikipedia.org/wiki/Web_browser'].sort()]
]) {
  test(`real ${label} Session_ file parses to its tab URLs`, () => {
    const { name, bytes } = fixture(prefix);
    const r = reader.parse(bytes, { fileName: name });
    assert.equal(r.recognized, true);
    assert.deepEqual(urlsOf(r), want);
  });
}

test('encrypted Chrome session copy is not recognized and does not throw', () => {
  const { name, bytes } = fixture('encrypted-chrome-Session_');
  const r = reader.parse(bytes, { fileName: name });
  assert.equal(r.recognized, false);
});

const EXPECTED_TAB_COUNTS = {
  'Session_13441892335404217': { full: 5, 75: 6, 50: 4 },
  'Tabs_13441892592848568': { full: 6, 75: 4, 50: 4 },
  'brave-Session_13442019263837523': { full: 3, 75: 3, 50: 2 },
  'edge-Session_13442019400772977': { full: 2, 75: 2, 50: 2 },
  'opera-Session_13442019321813211': { full: 3, 75: 3, 50: 3 },
  'vivaldi-Session_13442019293265928': { full: 3, 75: 3, 50: 2 }
};
test('truncated session files are flagged damaged and still recover tabs', () => {
  // known full-file tab counts for every readable fixture
  const known = { 'Session_': null, 'Tabs_': null, 'brave-Session_': null, 'edge-Session_': null, 'opera-Session_': null, 'vivaldi-Session_': null };
  const measured = {};
  let anyRecovered = false;
  for (const prefix of Object.keys(known)) {
    const { name, bytes } = fixture(prefix);
    const opts = { fileName: name };
    const full = reader.parse(bytes, opts);
    assert.equal(full.recognized, true, name);
    assert.equal(full.summary.damaged, false, `${name} full`);
    assert.equal(full.smartSummary.damaged, false, `${name} full smart`);
    measured[name] = { full: full.summary.tabs };
    for (const pct of [75, 50]) {
      const cut = reader.parse(bytes.slice(0, Math.floor(bytes.length * pct / 100)), opts);
      if (!cut.recognized) { measured[name][pct] = 0; continue; }
      assert.equal(cut.summary.damaged, true, `${name} ${pct}% summary`);
      assert.equal(cut.smartSummary.damaged, true, `${name} ${pct}% smartSummary`);
      // a cut can legitimately show MORE tabs than the full file (a later close record is lost), so counts are pinned exactly below
      measured[name][pct] = cut.summary.tabs;
      if (pct === 50 && cut.summary.tabs >= 1) anyRecovered = true;
    }
  }
  assert.ok(anyRecovered, 'at least one fixture cut at 50% still yields a tab');
  // exact counts, measured on the committed fixtures
  assert.deepEqual(measured, EXPECTED_TAB_COUNTS);
  // a synthetic file cut mid-record is damaged; an intact one is not
  const intact = tinySession();
  assert.equal(reader.parse(intact, { fileName: 'Session_1' }).summary.damaged, false);
  assert.equal(reader.parse(intact.slice(0, intact.length - 3), { fileName: 'Session_1' }).summary.damaged, true);
});
