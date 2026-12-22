/* Browsevo Chrome session-file reader — local-only parser for Chrome `Session_*` / `Tabs_*` files (SNSS).
 * The user picks the file; bytes are parsed in memory, never uploaded, and nothing is written here:
 * the UI passes the generated payload to the existing selectable import review.
 */
(function(root, factory) {
  const api = factory();
  root.BrowsevoChromeSessionReader = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const MAX_BYTES = 50 * 1024 * 1024;
  const MAX_TABS = 15000;
  const MAX_URL = 8192;
  const GROUP_COLORS = ['grey','blue','red','yellow','green','pink','purple','cyan','orange'];
  // Chromium components/sessions/core/session_service_commands.cc
  const S = {SET_TAB_WINDOW:0,SET_TAB_INDEX:2,PRUNE_BACK:5,UPDATE_NAV:6,SET_SEL_NAV:7,SET_SEL_TAB:8,SET_WINDOW_TYPE:9,
    PRUNE_FRONT:11,SET_PINNED:12,TAB_CLOSED:16,WINDOW_CLOSED:17,PRUNE_PATH:24,SET_TAB_GROUP:25,GROUP_META2:27};
  // Chromium components/sessions/core/tab_restore_service_helper / persistent_tab_restore_service.cc
  const T = {UPDATE_NAV:1,SEL_NAV:4,PINNED:5,GROUP:10};
  const hash = input => {
    let a=2166136261,b=2246822519;
    for(let i=0;i<input.length;i++){
      const c=input.charCodeAt(i);a=Math.imul(a^c,16777619);
      b=Math.imul(b^(c+(i&255)),3266489917);
    }
    return (a>>>0).toString(36).padStart(7,'0')+(b>>>0).toString(36).padStart(7,'0');
  };
  const id = (kind, value) => `chrome_${kind}_${hash(String(value))}`;
  const text = (s, length=300) => typeof s === 'string' ? s.trim().slice(0,length) : '';

  function isSnss(bytes) {
    return !!bytes && bytes.length >= 4 && bytes[0]===0x53 && bytes[1]===0x4e && bytes[2]===0x53 && bytes[3]===0x53;
  }
  function safeUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_URL) return '';
    try {
      const u = new URL(raw.trim());
      if (!['http:','https:','file:','ftp:'].includes(u.protocol)) return '';
      if (u.protocol !== 'file:' && (!u.hostname || u.username || u.password)) return '';
      return u.href;
    } catch (_) { return ''; }
  }
  // Split the byte stream into [commandId, payload] records. Malformed tails are counted, never thrown.
  function records(bytes) {
    const out = []; let bad = 0, damaged = false;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 8;
    while (o + 2 <= bytes.length) {
      const size = dv.getUint16(o, true);
      if (size < 1 || o + 2 + size > bytes.length) { if (size) { bad++; damaged = true; } break; }
      out.push([bytes[o+2], bytes.subarray(o+3, o+2+size)]);
      o += 2 + size;
    }
    return {recs: out, bad, damaged};
  }
  // Minimal base::Pickle reader (4-byte aligned fields). Reading past the end throws; callers catch.
  function pickle(p) {
    if (p.length < 4) throw new RangeError('short');
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    const end = Math.min(p.length, 4 + dv.getUint32(0, true));
    let o = 4;
    const need = n => { if (n < 0 || o + n > end) throw new RangeError('pickle'); };
    const pad = n => (n + 3) & ~3;
    return {
      int(){ need(4); const v = dv.getInt32(o, true); o += 4; return v; },
      u64(){ need(8); const v = dv.getBigUint64(o, true); o += 8; return v; },
      str(){ const n = this.int(); need(n); const v = new TextDecoder('utf-8').decode(p.subarray(o, o+n)); o += pad(n); return v; },
      str16(){ const n = this.int(); need(n*2); const v = new TextDecoder('utf-16le').decode(p.subarray(o, o+n*2)); o += pad(n*2); return v; }
    };
  }
  function i32(p, off) { return p.length >= off+4 ? new DataView(p.buffer, p.byteOffset, p.byteLength).getInt32(off, true) : null; }
  function tokenKey(hi, lo) { return hi.toString(16).padStart(16,'0') + lo.toString(16).padStart(16,'0'); }
  function readNav(p) {
    const pk = pickle(p);
    const tabId = pk.int(), index = pk.int(), url = pk.str();
    let title = ''; try { title = pk.str16(); } catch (_) {}
    return {tabId, index, url, title};
  }
  function chooseNav(navs, selected) {
    if (!navs || !navs.size) return null;
    if (selected != null && navs.has(selected)) return navs.get(selected);
    return navs.get(Math.max(...navs.keys()));
  }
  function pruneNavs(tab, kind, a, b) {
    if (!tab) return;
    const navs = tab.navs;
    if (kind === 'back') { for (const k of [...navs.keys()]) if (k >= a) navs.delete(k); }
    else {
      const from = kind === 'front' ? 0 : a, count = kind === 'front' ? a : b;
      if (!(count > 0)) return;
      const next = new Map();
      for (const [k, v] of navs) {
        if (k < from) next.set(k, v); else if (k >= from + count) next.set(k - count, v);
      }
      tab.navs = next;
      if (tab.selected != null && tab.selected >= from) tab.selected = Math.max(from > 0 ? from - 1 : 0, tab.selected - count);
    }
  }

  function replaySession(recs) {
    const tabs = new Map(), windows = new Map(), groupMeta = new Map();
    const tab = tid => { let t = tabs.get(tid); if (!t) { t = {id:tid, navs:new Map(), selected:null, index:null, windowId:null, pinned:false, group:null}; tabs.set(tid, t); } return t; };
    const win = wid => { let w = windows.get(wid); if (!w) { w = {id:wid, type:0, closed:false}; windows.set(wid, w); } return w; };
    let skipped = 0;
    for (const [cmd, p] of recs) {
      try {
        if (cmd === S.SET_TAB_WINDOW) { const w = i32(p,0), t = i32(p,4); if (w==null||t==null) {skipped++;continue;} win(w); tab(t).windowId = w; }
        else if (cmd === S.SET_TAB_INDEX) { const t = i32(p,0), ix = i32(p,4); if (t==null||ix==null) {skipped++;continue;} tab(t).index = ix; }
        else if (cmd === S.UPDATE_NAV) { const n = readNav(p); tab(n.tabId).navs.set(n.index, n); }
        else if (cmd === S.SET_SEL_NAV) { const t = i32(p,0), ix = i32(p,4); if (t==null||ix==null) {skipped++;continue;} tab(t).selected = ix; }
        else if (cmd === S.SET_WINDOW_TYPE) { const w = i32(p,0), ty = i32(p,4); if (w==null||ty==null) {skipped++;continue;} win(w).type = ty; }
        else if (cmd === S.SET_PINNED) { const t = i32(p,0), v = i32(p,4); if (t==null||v==null) {skipped++;continue;} tab(t).pinned = (v & 0xff) !== 0; }
        else if (cmd === S.TAB_CLOSED) { const t = i32(p,0); if (t==null) {skipped++;continue;} tabs.delete(t); }
        else if (cmd === S.WINDOW_CLOSED) { const w = i32(p,0); if (w==null) {skipped++;continue;} win(w).closed = true; }
        else if (cmd === S.PRUNE_BACK) { const t = i32(p,0), ix = i32(p,4); if (t!=null&&ix!=null) pruneNavs(tabs.get(t), 'back', ix); }
        else if (cmd === S.PRUNE_FRONT) { const t = i32(p,0), n = i32(p,4); if (t!=null&&n!=null) pruneNavs(tabs.get(t), 'front', n); }
        else if (cmd === S.PRUNE_PATH) { const t = i32(p,0), ix = i32(p,4), n = i32(p,8); if (t!=null&&ix!=null&&n!=null) pruneNavs(tabs.get(t), 'path', ix, n); }
        else if (cmd === S.SET_TAB_GROUP) {
          if (p.length < 25) {skipped++;continue;}
          const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
          const t = dv.getInt32(0,true), has = p[24] !== 0;
          tab(t).group = has ? tokenKey(dv.getBigUint64(8,true), dv.getBigUint64(16,true)) : null;
        }
        else if (cmd === S.GROUP_META2) {
          const pk = pickle(p), hi = pk.u64(), lo = pk.u64(), title = pk.str16();
          let color = 0; try { color = pk.int(); } catch (_) {}
          groupMeta.set(tokenKey(hi, lo), {title, color});
        }
      } catch (_) { skipped++; }
    }
    // Windows (sorted by first appearance), each with its live tabs sorted by tab strip index.
    const out = [];
    for (const w of windows.values()) {
      if (w.closed || w.type === 3 || w.type === 5) continue;
      const list = [...tabs.values()].filter(t => t.windowId === w.id)
        .sort((a, b) => (a.index ?? 1e9) - (b.index ?? 1e9));
      out.push({id:w.id, tabs:list});
    }
    return {windows: out, groupMeta, skipped, orphanTabs: [...tabs.values()].filter(t => t.windowId == null).length};
  }

  function replayTabs(recs) {
    const tabs = new Map(), groupMeta = new Map(), order = [];
    let current = null, skipped = 0;
    const tab = tid => { let t = tabs.get(tid); if (!t) { t = {id:tid, navs:new Map(), selected:null, pinned:false, group:null}; tabs.set(tid, t); order.push(t); } return t; };
    for (const [cmd, p] of recs) {
      try {
        if (cmd === T.UPDATE_NAV) { const n = readNav(p); tab(n.tabId).navs.set(n.index, n); }
        else if (cmd === T.SEL_NAV) { const t = i32(p,0), ix = i32(p,4); if (t==null||ix==null) {skipped++;continue;} current = tab(t); current.selected = ix; }
        else if (cmd === T.PINNED) { if (current && p.length >= 1) current.pinned = p[0] !== 0; }
        else if (cmd === T.GROUP) {
          if (!current) {skipped++;continue;}
          const pk = pickle(p), hi = pk.u64(), lo = pk.u64(), title = pk.str16();
          let color = 0; try { color = pk.int(); } catch (_) {}
          const key = tokenKey(hi, lo);
          groupMeta.set(key, {title, color}); current.group = key;
        }
      } catch (_) { skipped++; }
    }
    return {tabs: order, groupMeta, skipped};
  }

  // Chrome stores the file's creation time in its name as Windows-epoch microseconds.
  function nameDate(fileName, fallbackMs) {
    const m = /_(\d{15,18})$/.exec(String(fileName||''));
    let ms = null;
    if (m) { const v = Number(m[1]) / 1000 - 11644473600000; if (v > 9e11 && v < 4.2e12) ms = v; }
    if (ms == null && Number.isFinite(fallbackMs) && fallbackMs > 0) ms = fallbackMs;
    if (ms == null) return {ms: null, label: ''};
    const d = new Date(ms), p2 = n => String(n).padStart(2,'0');
    return {ms, label: `${d.getFullYear()}-${p2(d.getMonth()+1)}-${p2(d.getDate())}`};
  }

  function parse(bytes, options = {}) {
    const none = (kind, skipped = 0) => ({recognized:false, kind, summary:{windows:0,tabs:0,groups:0,skipped}, payload:null});
    try {
      if (!(bytes instanceof Uint8Array)) return none(null);
      if (bytes.length > MAX_BYTES || !isSnss(bytes) || bytes.length < 8) return none(null);
      const fileName = String(options.fileName || '');
      const hint = /^Tabs_/i.test(fileName) ? 'tabs' : /^Session_/i.test(fileName) ? 'session' : null;
      const {recs, bad, damaged} = records(bytes);
      let kind = hint || 'session';
      let model = kind === 'tabs' ? tabsModel(recs) : sessionModel(recs);
      if (!hint && !model.count) { const alt = tabsModel(recs); if (alt.count) { model = alt; kind = 'tabs'; } }
      if (!model.count) return none(kind, model.skipped + bad);
      return build(kind, model, fileName, options, model.skipped + bad, damaged);
    } catch (_) { return none(null); }
  }

  function toRow(t, meta) {
    const nav = chooseNav(t.navs, t.selected);
    const url = nav ? safeUrl(nav.url) : '';
    if (!url) return null;
    return {url, title: text(nav.title, 400) || url, pinned: !!t.pinned, group: t.group ? (meta.get(t.group) || {title:'',color:0}) : null, groupKey: t.group};
  }
  function sessionModel(recs) {
    const r = replaySession(recs);
    let skipped = r.skipped, count = 0;
    const windows = [];
    for (const w of r.windows) {
      const rows = [];
      for (const t of w.tabs) {
        const row = toRow(t, r.groupMeta);
        if (row) { if (count < MAX_TABS) { rows.push(row); count++; } else skipped++; } else skipped++;
      }
      if (rows.length) windows.push({rows});
    }
    return {windows, skipped, count};
  }
  function tabsModel(recs) {
    const r = replayTabs(recs);
    let skipped = r.skipped, count = 0;
    const rows = [], seen = new Set();
    for (const t of r.tabs) {
      const row = toRow(t, r.groupMeta);
      if (!row) { skipped++; continue; }
      const key = row.url + '|' + (row.groupKey || '');
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      if (count >= MAX_TABS) { skipped++; continue; }
      rows.push(row); count++;
    }
    return {windows: rows.length ? [{rows, closed:true}] : [], skipped, count};
  }

  function build(kind, model, fileName, options, skipped, damaged = false) {
    const space = options.space || {};
    const rootSpace = {id: text(space.id) || 'space_main', name: text(space.name) || 'Default Space'};
    const date = nameDate(fileName, options.lastModified);
    const pname = text(options.profileName, 80);
    const suffix = (pname ? ` · ${pname}` : '') + (date.label ? ` · ${date.label}` : '');
    const now = Date.now();
    const stamp = date.ms || now;
    const entries = [];
    let tabCount = 0, groupCount = 0;
    model.windows.forEach((w, wi) => {
      const name = kind === 'tabs' ? `Recently closed in Chrome${suffix}` : `Chrome window ${wi+1}${suffix}`;
      const wsId = id('workspace', `${fileName}|${kind}|${wi}${pname ? '|' + pname : ''}`);
      const groupIds = new Map(), groups = [];
      for (const row of w.rows) {
        if (!row.groupKey || groupIds.has(row.groupKey)) continue;
        const gid = id('group', `${wsId}|${row.groupKey}`);
        groupIds.set(row.groupKey, gid);
        groups.push({id:gid, workspaceId:wsId, title: text(row.group.title, 120) || `Group ${groups.length+1}`,
          color: GROUP_COLORS[row.group.color] || 'grey', sortOrder: groups.length});
      }
      const tabs = w.rows.map((row, i) => ({id: id('tab', `${wsId}|${i}|${row.url}`), workspaceId: wsId, url: row.url,
        title: row.title, manualOrder: i, pinned: row.pinned, tags: [], note: '',
        workspaceGroupId: groupIds.get(row.groupKey) || null, createdAt: stamp, savedAt: stamp}));
      const workspace = {id:wsId, name, spaceId:rootSpace.id, system:false, archived:false, notes:[], tasks:[], properties:[]};
      entries.push({workspace, groups, tabs, resumeSession:null});
      tabCount += tabs.length; groupCount += groups.length;
    });
    const summary = {windows: entries.length, tabs: tabCount, groups: groupCount, skipped, damaged: !!damaged};
    const smartSummary = {format: kind === 'tabs' ? 'Chrome recently closed (Tabs file)' : 'Chrome session file', workspaces: entries.length,
      groups: groupCount, validUrls: tabCount, invalidUrls: skipped, duplicates: 0, unsupported: 0, skippedFields: [], damaged: !!damaged,
      sample: entries.slice(0, 8).map(e => e.workspace.name)};
    return {recognized:true, kind, summary, smartSummary,
      payload:{format:'tabs-control-workspaces-export', formatVersion:2, appVersion:'chrome-session-file', exportedAt: now,
        spaces:[rootSpace], activeSpaceId: rootSpace.id,
        summary:{spaceCount:1, workspaceCount: entries.length, groupCount, tabCount}, workspaces: entries}};
  }

  // One-line description of a session file for the "all sessions" list. Null when the bytes are not a readable session.
  function describe(bytes, options = {}) {
    const fileName = String(options.fileName || '');
    const result = parse(bytes, {fileName, space: options.space, lastModified: options.lastModified, profileName: options.profileName});
    if (!result.recognized) return null;
    const when = nameDate(fileName, options.lastModified);
    const titles = [];
    const entries = (result.payload && result.payload.workspaces) || [];
    for (const e of entries) {
      for (const t of (e.tabs || [])) { if (titles.length >= 3) break; const v = text(t.title || t.url, 120); if (v) titles.push(v); }
      if (titles.length >= 3) break;
    }
    return {fileName, profile: String(options.profile || ''), kind: result.kind, dateMs: when.ms, dateLabel: when.label,
      windows: result.summary.windows, tabs: result.summary.tabs, groups: result.summary.groups, titles, result};
  }

  return {isSnss, parse, describe, nameDate, MAX_BYTES, MAX_TABS};
});
