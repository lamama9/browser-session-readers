/* Browsevo Arc import reader — local-only parser for Arc's sidebar file and Arc's Markdown "Export Data" file.
 * The user picks the file; it is parsed in memory, never uploaded, and nothing is written here:
 * the UI passes the generated payload to the existing selectable import review.
 *
 * Format notes (researched 2026-12; Arc has no official schema, so this is reverse-engineered and read defensively):
 *  - StorableSidebar.json. Mac: ~/Library/Application Support/Arc/StorableSidebar.json; Windows:
 *    %LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_*\LocalCache\Local\Arc\StorableSidebar.json
 *    (https://github.com/ivnvxd/arc-export main.py read_json). sidebar.containers[] holds one container (the one after
 *    {"global":..}, usually index 1) with `spaces` and `items`: flat alternating arrays [id, object, id, object, ...]
 *    where the objects may also appear alone (https://github.com/happylinks/arc-mcp src/arc.ts SidebarData:
 *    `Array<string | SpaceObject>`). A space = {id, title, containerIDs:["pinned",<id>,"unpinned",<id>],
 *    newContainerIDs:[{pinned:{}},<id>,{unpinned:{...}},<id>]}. An item = {id, title|null, parentID, childrenIds[],
 *    data:{tab:{savedURL,savedTitle}} | data:{list:{}} | data:{itemContainer:{...}}}; tabs/folders of a space point
 *    parentID at the space's pinned or unpinned container id (arc-export convert_to_bookmarks). Storage order is not
 *    display order: the parent's childrenIds is. Sync variants: firebaseSyncState.syncData.{spaceModels,items,
 *    orderedSpaceIDs} wrap each record as {id,lastChangeDate,lastChangedDevice,value}; sidebarSyncState.spaceModels and
 *    sidebarSyncState.container.value.orderedSpaceIDs also exist (arc-mcp). All of these are handled.
 *  - Markdown export: Arc's help article only says the file "Arc Data Export.md" has a section per Space listing
 *    Favorites, pinned tabs, folders and other sidebar tabs as links
 *    (https://resources.arc.net/hc/en-us/articles/25583851606039). The exact heading levels could NOT be confirmed
 *    (the help page was not fetchable, no sample file found), so headings are read generically: the shallowest level
 *    = Space, deeper levels = folders, "[title](url)" lines (optionally bulleted/indented) = tabs, a lone top-level
 *    title heading above deeper headings is ignored, headings named Today/Unpinned/Pinned/Favorites map to the sections.
 */
(function(root, factory) {
  const api = factory();
  root.BrowsevoArcReader = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const MAX_TABS = 15000;
  const MAX_URL = 8192;
  const MAX_DEPTH = 24;
  const hash = input => {
    let a=2166136261,b=2246822519;
    for(let i=0;i<input.length;i++){
      const c=input.charCodeAt(i);a=Math.imul(a^c,16777619);
      b=Math.imul(b^(c+(i&255)),3266489917);
    }
    return (a>>>0).toString(36).padStart(7,'0')+(b>>>0).toString(36).padStart(7,'0');
  };
  const id = (kind, value) => `arc_${kind}_${hash(String(value))}`;
  const text = (s, length=300) => typeof s === 'string' ? s.trim().slice(0,length) : '';
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

  function safeUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_URL) return '';
    try {
      const u = new URL(raw.trim());
      if (!['http:','https:'].includes(u.protocol)) return '';
      if (!u.hostname || u.username || u.password) return '';
      return u.href;
    } catch (_) { return ''; }
  }

  // ---------- sidebar JSON ----------
  // Records are either bare objects or [id, object, id, object, ...]; sync records wrap the object in `value`.
  function records(arr) {
    const out = [];
    if (!Array.isArray(arr)) return out;
    for (const e of arr) {
      if (!isObj(e)) continue;
      const vid = isObj(e.value) ? (typeof e.value.id === 'string' ? e.value.id : (typeof e.id === 'string' ? e.id : '')) : '';
      if (vid && !('data' in e) && !('containerIDs' in e)) out.push({...e.value, id: vid});
      else out.push(e);
    }
    return out;
  }
  function sidebarContainers(json) {
    const cs = json && json.sidebar && json.sidebar.containers;
    return Array.isArray(cs) ? cs.filter(isObj) : [];
  }
  function looksLikeSpace(o) { return isObj(o) && typeof o.id === 'string' && (Array.isArray(o.containerIDs) || Array.isArray(o.newContainerIDs)); }
  function looksLikeItem(o) { return isObj(o) && typeof o.id === 'string' && ('parentID' in o || 'childrenIds' in o || isObj(o.data)); }

  function collect(json) {
    const spaces = new Map(), items = new Map();
    const addSpaces = list => { for (const s of records(list)) if (looksLikeSpace(s) && !spaces.has(s.id)) spaces.set(s.id, s); };
    const addItems = list => { for (const it of records(list)) if (looksLikeItem(it) && !items.has(it.id)) items.set(it.id, it); };
    for (const c of sidebarContainers(json)) { addSpaces(c.spaces); addItems(c.items); }
    const fb = json && json.firebaseSyncState && json.firebaseSyncState.syncData;
    if (isObj(fb)) { addSpaces(fb.spaceModels); addItems(fb.items); }
    const ss = json && json.sidebarSyncState;
    if (isObj(ss)) { addSpaces(ss.spaceModels); addItems(ss.items); }
    let order = null;
    const o1 = ss && ss.container && ss.container.value && ss.container.value.orderedSpaceIDs;
    const o2 = fb && fb.orderedSpaceIDs && fb.orderedSpaceIDs.value;
    for (const o of [o1, o2]) if (Array.isArray(o) && o.length) { order = o.filter(x => typeof x === 'string'); break; }
    // Favorites root containers are also listed by id in topAppsContainerIDs (mixed with {default:..}/{custom:..} objects).
    const topIds = new Set();
    for (const c of sidebarContainers(json)) if (Array.isArray(c.topAppsContainerIDs)) for (const t of c.topAppsContainerIDs) if (typeof t === 'string') topIds.add(t);
    return {spaces, items, order, topIds};
  }

  function isArcSidebar(json) {
    try {
      if (!isObj(json) || !isObj(json.sidebar) || !Array.isArray(json.sidebar.containers)) return false;
      const {spaces, items} = collect(json);
      return spaces.size > 0 && items.size > 0;
    } catch (_) { return false; }
  }

  // A space may list several pinned/unpinned containers (containerIDs and newContainerIDs differ); keep all of them.
  function spaceContainers(space) {
    const out = {pinned: [], unpinned: []};
    const add = (k, v) => { if (typeof v === 'string' && v && !out[k].includes(v)) out[k].push(v); };
    const ids = Array.isArray(space.containerIDs) ? space.containerIDs : [];
    for (let i = 0; i < ids.length - 1; i++) {
      if (ids[i] === 'pinned' || ids[i] === 'unpinned') add(ids[i], ids[i+1]);
    }
    const nids = Array.isArray(space.newContainerIDs) ? space.newContainerIDs : [];
    for (let i = 0; i < nids.length - 1; i++) {
      const k = isObj(nids[i]) ? (('pinned' in nids[i]) ? 'pinned' : ('unpinned' in nids[i]) ? 'unpinned' : '') : '';
      if (k) add(k, nids[i+1]);
    }
    return out;
  }

  // Arc's global Favorites live under item containers whose containerType is topApps.
  function isTopAppsContainer(it) {
    const ct = isObj(it.data) && isObj(it.data.itemContainer) ? it.data.itemContainer.containerType : null;
    return isObj(ct) && 'topApps' in ct;
  }

  function parseSidebar(json, options = {}) {
    const none = (skipped = 0) => ({recognized:false, kind:'sidebar', summary:{spaces:0,windows:0,tabs:0,groups:0,skipped}, payload:null});
    try {
      if (!isArcSidebar(json)) return none();
      const {spaces, items, order, topIds} = collect(json);
      const kids = new Map();
      for (const it of items.values()) {
        const p = typeof it.parentID === 'string' ? it.parentID : '';
        if (!p) continue;
        if (!kids.has(p)) kids.set(p, []);
        kids.get(p).push(it);
      }
      // Some files carry only childrenIds (no parentID): link those too, without duplicates.
      for (const it of items.values()) {
        if (!Array.isArray(it.childrenIds)) continue;
        for (const cid of it.childrenIds) {
          const child = typeof cid === 'string' ? items.get(cid) : null;
          if (!child || child === it) continue;
          if (!kids.has(it.id)) kids.set(it.id, []);
          const arr = kids.get(it.id);
          if (!arr.includes(child)) arr.push(child);
        }
      }
      const childrenOf = parentId => {
        const list = kids.get(parentId) || [];
        const parent = items.get(parentId);
        const ord = parent && Array.isArray(parent.childrenIds) ? parent.childrenIds : null;
        if (!ord) return list;
        const rank = new Map(ord.map((v, i) => [v, i]));
        return list.map((it, i) => [it, i]).sort((a, b) => (rank.has(a[0].id) ? rank.get(a[0].id) : 1e9 + a[1]) - (rank.has(b[0].id) ? rank.get(b[0].id) : 1e9 + b[1])).map(x => x[0]);
      };
      let skipped = 0, count = 0;
      const flatten = (containerIds, seenUrls = null) => {
        // Nested folders keep their full path as the title ("Design", "Design / Icons"): one Browsevo group per folder path.
        const sec = {rootTabs: [], folders: new Map()};
        const seen = new Set();
        const walk = (parentId, topKey, path, depth) => {
          if (depth > MAX_DEPTH) return;
          for (const it of childrenOf(parentId)) {
            if (seen.has(it.id)) continue;
            seen.add(it.id);
            const data = isObj(it.data) ? it.data : {};
            if (isObj(data.tab)) {
              const url = safeUrl(data.tab.savedURL);
              if (!url || count >= MAX_TABS) { skipped++; continue; }
              if (seenUrls) { if (seenUrls.has(url)) continue; seenUrls.add(url); }
              count++;
              const row = {url, title: text(it.title, 400) || text(data.tab.savedTitle, 400) || url};
              if (topKey == null) sec.rootTabs.push(row);
              else sec.folders.get(topKey).tabs.push(row);
            } else if (isObj(data.itemContainer)) {
              continue;
            } else if (isObj(data.list) || kids.has(it.id)) {
              const t = text(it.title, 120) || 'Folder';
              const full = topKey == null ? t : `${path} / ${t}`;
              sec.folders.set(it.id, {title: full, tabs: []});
              walk(it.id, it.id, full, depth + 1);
            }
          }
        };
        for (const cid of Array.isArray(containerIds) ? containerIds : [containerIds]) if (cid) walk(cid, null, '', 0);
        return sec;
      };
      let list = [...spaces.values()];
      if (order) {
        const rank = new Map(order.map((v, i) => [v, i]));
        list = list.map((s, i) => [s, i]).sort((a, b) => (rank.has(a[0].id) ? rank.get(a[0].id) : 1e9 + a[1]) - (rank.has(b[0].id) ? rank.get(b[0].id) : 1e9 + b[1])).map(x => x[0]);
      }
      const model = [];
      let n = 0;
      for (const s of list) {
        n++;
        const c = spaceContainers(s);
        model.push({title: text(s.title, 120) || `Space ${n}`, pinned: flatten(c.pinned), today: flatten(c.unpinned)});
      }
      const spaceRoots = new Set();
      for (const s of list) { const c = spaceContainers(s); for (const x of [...c.pinned, ...c.unpinned]) spaceRoots.add(x); }
      const favRoots = [...items.values()].filter(it => (isTopAppsContainer(it) || topIds.has(it.id)) && !spaceRoots.has(it.id)).map(it => it.id);
      if (favRoots.length) {
        const fav = flatten(favRoots, new Set());
        if (fav.rootTabs.length || [...fav.folders.values()].some(f => f.tabs.length)) {
          model.push({title: text(options.labels && options.labels.favorites, 120) || 'Arc Favorites', pinned: fav, today: {rootTabs: [], folders: new Map()}});
        }
      }
      return build('sidebar', model, skipped, options);
    } catch (_) { return none(); }
  }

  // ---------- Markdown export ----------
  const LINK_RE = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/;
  function isArcMarkdown(src) {
    if (/^\s*<!-- Browsevo export -->/.test(String(src || ''))) return false; // Browsevo's own export: Smart Import reads it
    try {
      if (typeof src !== 'string' || !src || src.length > 20 * 1024 * 1024) return false;
      const s = src.replace(/^﻿/, '');
      if (/^\s*[{[]/.test(s)) return false;
      let headings = 0, links = 0, other = 0;
      for (const raw of s.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (/^#{1,6}\s+\S/.test(line)) headings++;
        else if (LINK_RE.test(line) || /^(?:[-*+]\s+)?https?:\/\/\S+$/i.test(line)) links++;
        else other++;
      }
      return headings > 0 && links > 0 && other <= (headings + links) * 0.25;
    } catch (_) { return false; }
  }

  function parseMarkdown(src, options = {}) {
    const none = (skipped = 0) => ({recognized:false, kind:'markdown', summary:{spaces:0,windows:0,tabs:0,groups:0,skipped}, payload:null});
    try {
      if (typeof src !== 'string' || !src) return none();
      const lines = src.replace(/^﻿/, '').split(/\r?\n/);
      const heads = lines.map(l => /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l.trim())).filter(Boolean).map(m => m[1].length);
      if (!heads.length) return none();
      let min = Math.min(...heads);
      const sole = heads.filter(h => h === min).length === 1 && heads.some(h => h > min);
      if (sole) min = Math.min(...heads.filter(h => h > min));
      const stripMd = s => s.replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
      const model = [];
      let space = null, section = 'pinned', folder = null, bulletStack = [], skipped = 0, count = 0;
      const newSpace = title => { space = {title: text(title, 120) || `Space ${model.length + 1}`, pinned: {rootTabs: [], folders: new Map()}, today: {rootTabs: [], folders: new Map()}}; model.push(space); section = 'pinned'; folder = null; bulletStack = []; };
      const addTab = (rawUrl, rawTitle, folderTitle) => {
        const url = safeUrl(rawUrl);
        if (!url || count >= MAX_TABS) { skipped++; return; }
        if (!space) newSpace('Arc import');
        count++;
        const row = {url, title: text(rawTitle, 400) || url};
        const sec = space[section];
        if (!folderTitle) sec.rootTabs.push(row);
        else { if (!sec.folders.has(folderTitle)) sec.folders.set(folderTitle, {title: folderTitle, tabs: []}); sec.folders.get(folderTitle).tabs.push(row); }
      };
      let headFolder = null, headTop = null, headPath = [];
      for (const raw of lines) {
        const line = raw.replace(/\s+$/, '');
        if (!line.trim()) continue;
        const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line.trim());
        if (h) {
          const level = h[1].length, title = stripMd(h[2]);
          bulletStack = [];
          if (sole && level < min) continue;
          if (level <= min) { newSpace(title); headFolder = null; headTop = null; continue; }
          if (!space) newSpace('Arc import');
          if (/^(today|unpinned)\b/i.test(title)) { section = 'today'; headFolder = null; headTop = null; folder = null; continue; }
          if (/^(pinned|favorites?)\b/i.test(title)) { section = 'pinned'; headFolder = null; headTop = null; folder = null; continue; }
          const depth = level - min;
          if (depth === 1 || !headTop) { headTop = title || 'Folder'; headPath = [headTop]; headFolder = headTop; }
          else { headPath = headPath.slice(0, depth - 1); headPath.push(title || 'Folder'); headFolder = headPath.join(' / '); }
          if (!space[section].folders.has(headFolder)) space[section].folders.set(headFolder, {title: headFolder, tabs: []});
          continue;
        }
        const indent = (/^[ \t]*/.exec(line)[0]).replace(/\t/g, '    ').length;
        const body = line.trim().replace(/^[-*+]\s+/, '');
        while (bulletStack.length && bulletStack[bulletStack.length - 1].indent >= indent) bulletStack.pop();
        const m = LINK_RE.exec(body);
        const bare = /^https?:\/\/\S+$/i.test(body);
        if (m && /^https?:/i.test(m[2]) === false && !safeUrl(m[2])) { skipped++; continue; }
        if (m || bare) {
          const ctxFolder = bulletStack.length ? bulletStack.map(b => b.title).join(' / ') : null;
          const f = ctxFolder ? (headFolder ? `${headFolder} / ${ctxFolder}` : ctxFolder) : headFolder;
          if (!f && ctxFolder == null) { addTab(m ? m[2] : body, m ? (m[1] || m[2]) : body, null); continue; }
          const top = (headTop || bulletStack[0].title);
          if (!space) newSpace('Arc import');
          const sec = space[section];
          if (!sec.folders.has(f)) sec.folders.set(f, {title: f, tabs: []});
          const url = safeUrl(m ? m[2] : body);
          if (!url || count >= MAX_TABS) { skipped++; continue; }
          count++;
          sec.folders.get(f).tabs.push({url, title: text(m ? (m[1] || m[2]) : body, 400) || url});
        } else if (/^[-*+]\s+/.test(line.trim())) {
          bulletStack.push({indent, title: text(stripMd(body), 120) || 'Folder'});
        }
      }
      return build('markdown', model, skipped, options);
    } catch (_) { return none(); }
  }

  // ---------- shared builder ----------
  function build(kind, model, skipped, options) {
    const none = () => ({recognized:false, kind, summary:{spaces:0,windows:0,tabs:0,groups:0,skipped}, payload:null});
    const labels = options.labels || {};
    const pinnedName = text(labels.pinned, 80) || 'Pinned tabs';
    const todayName = text(labels.today, 80) || 'Today tabs';
    const now = Date.now();
    const spaces = [], entries = [];
    let tabCount = 0, groupCount = 0;
    const seenTitles = new Map();
    model.forEach((sp, si) => {
      // Same Arc Space title (and nth occurrence) -> same Space ID, so the sidebar file and the Markdown export land in one Space.
      const titleKey = String(sp.title || '').trim().toLocaleLowerCase();
      const nth = (seenTitles.get(titleKey) || 0) + 1;
      seenTitles.set(titleKey, nth);
      const spaceId = id('space', `${titleKey}#${nth}`);
      const before = entries.length;
      for (const [sec, name] of [[sp.pinned, pinnedName], [sp.today, todayName]]) {
        const folders = [...sec.folders.values()].filter(f => f.tabs.length);
        if (!sec.rootTabs.length && !folders.length) continue;
        const wsId = id('workspace', `${kind}|${spaceId}|${name}`);
        const groups = [], tabs = [];
        const push = (row, gid) => tabs.push({id: id('tab', `${wsId}|${tabs.length}|${row.url}`), workspaceId: wsId, url: row.url,
          title: row.title, manualOrder: tabs.length, pinned: false, tags: [], note: '', workspaceGroupId: gid, createdAt: now, savedAt: now});
        for (const row of sec.rootTabs) push(row, null);
        // Folders sharing a title (full folder path) share one group.
        const byTitle = new Map();
        for (const f of folders) {
          const title = text(f.title, 120) || 'Folder';
          let gid = byTitle.get(title);
          if (!gid) {
            gid = id('group', `${wsId}|${title}|${groups.length}`);
            byTitle.set(title, gid);
            groups.push({id: gid, workspaceId: wsId, title, color: 'grey', sortOrder: groups.length});
          }
          for (const row of f.tabs) push(row, gid);
        }
        const workspace = {id: wsId, name, spaceId, system: false, archived: false, notes: [], tasks: [], properties: []};
        entries.push({workspace, groups, tabs, resumeSession: null});
        tabCount += tabs.length; groupCount += groups.length;
      }
      if (entries.length > before) spaces.push({id: spaceId, name: text(sp.title, 120) || `Space ${si + 1}`});
    });
    if (!entries.length) return none();
    const summary = {spaces: spaces.length, windows: entries.length, tabs: tabCount, groups: groupCount, skipped};
    const smartSummary = {format: kind === 'sidebar' ? 'Arc sidebar (StorableSidebar.json)' : 'Arc export (Markdown)',
      workspaces: entries.length, groups: groupCount, validUrls: tabCount, invalidUrls: skipped, duplicates: 0, unsupported: 0, skippedFields: [],
      sample: spaces.slice(0, 8).map(s => s.name)};
    return {recognized: true, kind, summary, smartSummary,
      payload: {format: 'tabs-control-workspaces-export', formatVersion: 2, appVersion: 'arc-import', exportedAt: now,
        spaces, activeSpaceId: spaces[0].id,
        summary: {spaceCount: spaces.length, workspaceCount: entries.length, groupCount, tabCount}, workspaces: entries}};
  }

  return {isArcSidebar, isArcMarkdown, parseSidebar, parseMarkdown, MAX_TABS};
});
