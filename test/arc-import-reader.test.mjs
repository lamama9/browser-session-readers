import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const arc = require('../src/arc-import-reader.js');

const tab = (id, parentID, url, title, savedTitle) => ({ id, parentID, childrenIds: [], title, data: { tab: { savedURL: url, savedTitle: savedTitle || title } } });
const folder = (id, parentID, title, childrenIds) => ({ id, parentID, title, childrenIds, data: { list: {} } });
const cont = (id, childrenIds) => ({ id, parentID: null, childrenIds, data: { itemContainer: { containerType: { spaceItems: { _0: 's' } } } } });

const spaceObjs = [
  { id: 'sp1', title: 'Work', containerIDs: ['pinned', 'p1', 'unpinned', 'u1'] },
  { id: 'sp2', title: 'Home', containerIDs: ['pinned', 'p2', 'unpinned', 'u2'] }
];
const itemObjs = [
  cont('p1', ['t1', 'f1', 't2']), cont('u1', ['t3']), cont('p2', ['t4']), cont('u2', []),
  tab('t1', 'p1', 'https://a.example/', 'A'),
  folder('f1', 'p1', 'Docs', ['t5', 'f2']),
  tab('t5', 'f1', 'https://docs.example/', null, 'Docs saved title'),
  folder('f2', 'f1', 'Sub', ['t6']),
  tab('t6', 'f2', 'https://sub.example/', 'Sub tab'),
  tab('t2', 'p1', 'javascript:alert(1)', 'Evil'),
  tab('t3', 'u1', 'https://today.example/', 'Today one'),
  tab('t4', 'p2', 'https://home.example/', 'Home one')
];
const flat = arr => arr.flatMap(o => [o.id, o]);
const sidebar = (spaces, items) => ({ sidebar: { containers: [{ global: {} }, { spaces, items }] } });

function check(result) {
  assert.equal(result.recognized, true);
  assert.equal(result.payload.format, 'tabs-control-workspaces-export');
  assert.equal(result.payload.formatVersion, 2);
  assert.deepEqual(result.payload.spaces.map(s => s.name), ['Work', 'Home']);
  const ws = result.payload.workspaces;
  assert.deepEqual(ws.map(e => e.workspace.name), ['Pinned tabs', 'Today tabs', 'Pinned tabs']);
  const pinned = ws[0];
  assert.equal(pinned.workspace.spaceId, result.payload.spaces[0].id);
  assert.deepEqual(pinned.tabs.map(t => t.url), ['https://a.example/', 'https://docs.example/', 'https://sub.example/']);
  assert.equal(pinned.tabs[1].title, 'Docs saved title');
  assert.deepEqual(pinned.groups.map(g => g.title), ['Docs', 'Docs / Sub']);
  assert.equal(pinned.tabs[0].workspaceGroupId, null);
  assert.equal(pinned.tabs[1].workspaceGroupId, pinned.groups[0].id);
  assert.equal(pinned.tabs[2].workspaceGroupId, pinned.groups[1].id);
  assert.equal(result.summary.skipped, 1);
  assert.equal(result.summary.tabs, 5);
  assert.equal(result.smartSummary.format, 'Arc sidebar (StorableSidebar.json)');
  assert.ok(!JSON.stringify(result.payload).includes('javascript:'));
}

test('alternating-array sidebar: 2 spaces, pinned + today, nested folder, javascript: skipped', () => {
  const json = sidebar(flat(spaceObjs), flat(itemObjs));
  assert.equal(arc.isArcSidebar(json), true);
  check(arc.parseSidebar(json));
});

test('objects-only sidebar variant parses the same', () => {
  const json = sidebar(spaceObjs, itemObjs);
  assert.equal(arc.isArcSidebar(json), true);
  check(arc.parseSidebar(json));
});

test('firebase sync-wrapped records are read', () => {
  const wrap = o => ({ id: o.id, lastChangeDate: 1, lastChangedDevice: 'd', value: o });
  const json = { sidebar: { containers: [{ global: {} }, {}] }, firebaseSyncState: { syncData: { spaceModels: spaceObjs.map(wrap), items: itemObjs.map(wrap) } } };
  assert.equal(arc.isArcSidebar(json), true);
  check(arc.parseSidebar(json));
});

test('childrenIds order beats storage order; labels option renames workspaces', () => {
  const items = [cont('p1', ['b', 'a']), tab('a', 'p1', 'https://a.example/', 'A'), tab('b', 'p1', 'https://b.example/', 'B')];
  const r = arc.parseSidebar(sidebar([spaceObjs[0]], items), { labels: { pinned: 'Fijados', today: 'Hoy' } });
  assert.deepEqual(r.payload.workspaces[0].tabs.map(t => t.title), ['B', 'A']);
  assert.equal(r.payload.workspaces[0].workspace.name, 'Fijados');
});

test('garbage JSON is not an Arc sidebar', () => {
  for (const v of [null, 5, 'x', [], {}, { sidebar: {} }, { sidebar: { containers: [] } }, { sidebar: { containers: [{ spaces: [], items: [] }] } }, { tabs: [{ url: 'https://x.com' }] }]) {
    assert.equal(arc.isArcSidebar(v), false);
  }
  assert.equal(arc.parseSidebar({ nope: 1 }).recognized, false);
});

test('markdown export: headings become spaces, folders, tabs', () => {
  const md = [
    '# Work', '', '- [Alpha](https://alpha.example/)', '## Docs', '- [Beta](https://beta.example/)', '### Deep',
    '- [Gamma](https://gamma.example/x?a=1)', '- [Bad](javascript:alert(1))', '',
    '# Home', '- [Delta](https://delta.example/)', 'https://plain.example/'
  ].join('\n');
  assert.equal(arc.isArcMarkdown(md), true);
  const r = arc.parseMarkdown(md);
  assert.equal(r.recognized, true);
  assert.deepEqual(r.payload.spaces.map(s => s.name), ['Work', 'Home']);
  const work = r.payload.workspaces[0];
  assert.equal(work.workspace.name, 'Pinned tabs');
  assert.deepEqual(work.tabs.map(t => t.title), ['Alpha', 'Beta', 'Gamma']);
  assert.deepEqual(work.groups.map(g => g.title), ['Docs', 'Docs / Deep']);
  assert.equal(work.tabs[0].workspaceGroupId, null);
  assert.equal(work.tabs[1].workspaceGroupId, work.groups[0].id);
  assert.equal(work.tabs[2].workspaceGroupId, work.groups[1].id);
  assert.deepEqual(r.payload.workspaces[1].tabs.map(t => t.url), ['https://delta.example/', 'https://plain.example/']);
  assert.equal(r.summary.skipped, 1);
  assert.equal(r.smartSummary.format, 'Arc export (Markdown)');
});

test('markdown: sole title heading is ignored, Today heading maps to the Today workspace', () => {
  const md = ['# Arc Data Export', '## Space One', '### Pinned', '- [P](https://p.example/)', '### Today', '- [T](https://t.example/)'].join('\n');
  const r = arc.parseMarkdown(md);
  assert.deepEqual(r.payload.spaces.map(s => s.name), ['Space One']);
  assert.deepEqual(r.payload.workspaces.map(e => e.workspace.name), ['Pinned tabs', 'Today tabs']);
});

test('prose and JSON are not Arc markdown', () => {
  assert.equal(arc.isArcMarkdown('hello world\nthis is prose\nmore prose\nand more'), false);
  assert.equal(arc.isArcMarkdown('{"a":1}'), false);
  assert.equal(arc.isArcMarkdown(''), false);
  assert.equal(arc.parseMarkdown('no headings [x](https://x.com)').recognized, false);
});

// ---------- Favorites and other sidebar layouts ----------
const topAppsCont = (id, childrenIds, variant) => ({ id, parentID: null, childrenIds, data: { itemContainer: { containerType: { topApps: variant } } } });

test('Favorites (topApps containers) import into one last Space, deduped by URL, folders become groups', () => {
  const items = [
    cont('p1', ['t1']), cont('u1', []), tab('t1', 'p1', 'https://a.example/', 'A'),
    topAppsCont('fav1', ['f1', 'ffolder'], { _0: { default: true } }),
    topAppsCont('fav2', ['f3'], { _0: { custom: { _0: { machineID: 'm', directoryBasename: 'Profile 1' } } } }),
    topAppsCont('fav3', ['f4'], { _0: { default: {} } }),
    tab('f1', 'fav1', 'https://mail.example/', 'Mail'),
    folder('ffolder', 'fav1', 'Tools', ['f2']),
    tab('f2', 'ffolder', 'https://tool.example/', 'Tool'),
    tab('f3', 'fav2', 'https://mail.example/', 'Mail again'),
    tab('f4', 'fav3', 'https://news.example/', 'News')
  ];
  const r = arc.parseSidebar(sidebar([spaceObjs[0]], items), { labels: { favorites: 'Mis favoritos' } });
  assert.equal(r.recognized, true);
  assert.deepEqual(r.payload.spaces.map(s => s.name), ['Work', 'Mis favoritos']);
  const fav = r.payload.workspaces[r.payload.workspaces.length - 1];
  assert.equal(fav.workspace.spaceId, r.payload.spaces[1].id);
  assert.deepEqual(fav.tabs.map(t => t.url).sort(), ['https://mail.example/', 'https://news.example/', 'https://tool.example/']);
  assert.equal(fav.groups.length, 1);
  assert.equal(fav.groups[0].title, 'Tools');
  assert.equal(arc.parseSidebar(sidebar([spaceObjs[0]], items)).payload.spaces[1].name, 'Arc Favorites');
});

test('items with only childrenIds (no parentID) are recognized and counted', () => {
  const noParent = o => { const c = { ...o }; delete c.parentID; return c; };
  const items = [cont('p1', ['t1', 'f1']), cont('u1', ['t3']), tab('t1', 'p1', 'https://a.example/', 'A'),
    folder('f1', 'p1', 'Docs', ['t5']), tab('t5', 'f1', 'https://docs.example/', 'D'), tab('t3', 'u1', 'https://today.example/', 'T')].map(noParent);
  const json = sidebar([spaceObjs[0]], items);
  assert.equal(arc.isArcSidebar(json), true);
  const r = arc.parseSidebar(json);
  assert.equal(r.recognized, true);
  assert.equal(r.summary.tabs, 3);
  assert.equal(r.payload.workspaces[0].groups[0].title, 'Docs');
});

test('a space with containers in both containerIDs and newContainerIDs merges all of them', () => {
  const sp = { id: 'sp1', title: 'Work', containerIDs: ['pinned', 'p1', 'unpinned', 'u1'],
    newContainerIDs: [{ pinned: {} }, 'p2', { unpinned: { _0: { shared: {} } } }, 'u2'] };
  const items = [cont('p1', ['a']), cont('p2', ['b']), cont('u1', ['c']), cont('u2', ['d']),
    tab('a', 'p1', 'https://a.example/', 'A'), tab('b', 'p2', 'https://b.example/', 'B'),
    tab('c', 'u1', 'https://c.example/', 'C'), tab('d', 'u2', 'https://d.example/', 'D')];
  const r = arc.parseSidebar(sidebar([sp], items));
  assert.deepEqual(r.payload.workspaces.map(e => e.tabs.map(t => t.title).sort().join(',')), ['A,B', 'C,D']);
});

test('items that exist only in sidebarSyncState.items are imported', () => {
  const wrap = o => ({ id: o.id, value: o });
  const json = { sidebar: { containers: [{ global: {} }, { spaces: [spaceObjs[0]], items: [cont('p1', ['t1', 't9']), tab('t1', 'p1', 'https://a.example/', 'A')] }] },
    sidebarSyncState: { items: [wrap(tab('t9', 'p1', 'https://synced.example/', 'Synced'))] } };
  const r = arc.parseSidebar(json);
  assert.equal(r.summary.tabs, 2);
  assert.ok(r.payload.workspaces[0].tabs.some(t => t.url === 'https://synced.example/'));
});

test('sidebar: nested folders keep their full path (Design > Icons > tab)', () => {
  const items = [
    cont('p1', ['fd']),
    folder('fd', 'p1', 'Design', ['t1', 'fi']),
    tab('t1', 'fd', 'https://design.example/', 'D'),
    folder('fi', 'fd', 'Icons', ['t2', 'fx']),
    tab('t2', 'fi', 'https://icons.example/', 'I'),
    folder('fx', 'fi', 'Deep', ['t3']),
    tab('t3', 'fx', 'https://deep.example/', 'X')
  ];
  const r = arc.parseSidebar(sidebar([{ id: 'sp1', title: 'W', containerIDs: ['pinned', 'p1'] }], items));
  const ws = r.payload.workspaces[0];
  assert.deepEqual(ws.groups.map(g => g.title), ['Design', 'Design / Icons', 'Design / Icons / Deep']);
  const gid = u => ws.tabs.find(t => t.url === u).workspaceGroupId;
  assert.equal(gid('https://design.example/'), ws.groups[0].id);
  assert.equal(gid('https://icons.example/'), ws.groups[1].id);
  assert.equal(gid('https://deep.example/'), ws.groups[2].id);
  assert.equal(r.summary.tabs, 3);
});

test('markdown: nested headings and bullet folders keep their full path', () => {
  const md = ['# Work', '## Design', '- [A](https://a.example/)', '### Icons', '- [B](https://b.example/)', '#### Glyphs', '- [C](https://c.example/)', '# Other', '- [Z](https://z.example/)'].join('\n');
  const r = arc.parseMarkdown(md);
  const ws = r.payload.workspaces[0];
  assert.deepEqual(ws.groups.map(g => g.title), ['Design', 'Design / Icons', 'Design / Icons / Glyphs']);
  const gid = u => ws.tabs.find(t => t.url === u).workspaceGroupId;
  assert.equal(gid('https://b.example/'), ws.groups[1].id);
  assert.equal(gid('https://c.example/'), ws.groups[2].id);
});
