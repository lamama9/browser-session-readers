# browser-session-readers

[![npm](https://img.shields.io/npm/v/browser-session-readers)](https://www.npmjs.com/package/browser-session-readers) [![license](https://img.shields.io/npm/l/browser-session-readers)](LICENSE)

Read Chrome / Edge / Brave / Opera / Vivaldi `Session_*` and `Tabs_*` (SNSS) files and Arc browser `StorableSidebar.json` / `Arc Data Export.md` in plain JavaScript. Zero dependencies, runs in the browser and in Node. Files are parsed in memory and never uploaded.

Use it to restore tabs from a crashed or closed Chrome session file, or to get your Spaces, pinned tabs and folders out of Arc after it shut down.

## Why

- **Recover tabs after a crash.** Chromium browsers keep the open windows and tabs in `Session_*` files, and recently closed tabs in `Tabs_*` files, in the profile's `Sessions` folder. The format is binary (SNSS). This package turns those files into windows, tabs, titles, pinned flags and tab groups.
- **Move off Arc.** Arc keeps its sidebar (Spaces, pinned tabs, folders, Favorites) in `StorableSidebar.json`, and can export `Arc Data Export.md`. This package reads both and gives you the tabs grouped by Space and folder.

## Install

```
npm install browser-session-readers
```

```js
const { chromeSession, arc } = require('browser-session-readers');
```

Or copy a single file from `src/`: each one works on its own.

## Usage in Node

```js
const fs = require('fs');
const { chromeSession, arc } = require('browser-session-readers');

// Chrome / Edge / Brave / Opera / Vivaldi
const name = 'Session_13441892335404217';
const bytes = new Uint8Array(fs.readFileSync(name));
const result = chromeSession.parse(bytes, { fileName: name });
if (result.recognized) {
  for (const entry of result.payload.workspaces) {
    console.log(entry.workspace.name);
    for (const tab of entry.tabs) console.log(' ', tab.title, tab.url);
  }
}

// Arc sidebar
const json = JSON.parse(fs.readFileSync('StorableSidebar.json', 'utf8'));
const arcResult = arc.parseSidebar(json);

// Arc Markdown export
const mdResult = arc.parseMarkdown(fs.readFileSync('Arc Data Export.md', 'utf8'));
```

## Usage in the browser

Each source file is a UMD module. Loaded with a plain `<script>` tag it sets a global: `BrowsevoChromeSessionReader` and `BrowsevoArcReader`.

```html
<input type="file" id="f">
<script src="src/chrome-session-reader.js"></script>
<script src="src/arc-import-reader.js"></script>
<script>
  document.getElementById('f').addEventListener('change', async e => {
    const file = e.target.files[0];
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = BrowsevoChromeSessionReader.parse(bytes, { fileName: file.name, lastModified: file.lastModified });
    console.log(result.summary, result.payload);
  });
</script>
```

For an Arc file, read it with `file.text()`, `JSON.parse` it and call `BrowsevoArcReader.parseSidebar(json)`. The file never leaves the page.

## API

All parse functions return a result object and do not throw on bad input. An unreadable file gives `{recognized: false, ...}` with `payload: null`.

### `chromeSession` (`src/chrome-session-reader.js`)

- `isSnss(bytes)` - true if the `Uint8Array` starts with the `SNSS` magic.
- `parse(bytes, options?)` - `bytes` must be a `Uint8Array`. Options: `fileName` (a `Tabs_` prefix selects the recently-closed layout, `Session_` the session layout; any other name is auto-detected), `lastModified` (ms, fallback date), `profileName`, `space` (`{id, name}`). Returns `{recognized, kind, summary, smartSummary, payload}`. `kind` is `'session'` or `'tabs'`. `summary` is `{windows, tabs, groups, skipped, damaged}`. `payload.workspaces[]` holds `{workspace, groups, tabs, resumeSession}`; each tab has `url`, `title`, `pinned`, `manualOrder`, `workspaceGroupId`. Only `http:`, `https:`, `file:` and `ftp:` addresses are kept.
- `describe(bytes, options?)` - one-line description for a file list. Options: `fileName`, `lastModified`, `profile`, `profileName`, `space`. Returns `{fileName, profile, kind, dateMs, dateLabel, windows, tabs, groups, titles, result}` or `null` if the bytes are not a readable session.
- `nameDate(fileName, fallbackMs?)` - the creation time Chrome encodes in the file name. Returns `{ms, label}` (`label` is `YYYY-MM-DD`, or `''`).
- `MAX_BYTES`, `MAX_TABS` - the limits below.

### `arc` (`src/arc-import-reader.js`)

- `isArcSidebar(json)` - true if a parsed JSON value looks like `StorableSidebar.json`.
- `parseSidebar(json, options?)` - options: `labels` (`{pinned, today, favorites}`, default `Pinned tabs`, `Today tabs`, `Arc Favorites`). Returns `{recognized, kind: 'sidebar', summary, smartSummary, payload}`; `summary` is `{spaces, windows, tabs, groups, skipped}`. Spaces, pinned and unpinned tabs, nested folders (as `Folder / Sub`) and Favorites are read.
- `isArcMarkdown(text)` - true if a string looks like an Arc Markdown export.
- `parseMarkdown(text, options?)` - same result shape, `kind: 'markdown'`.
- `MAX_TABS` - the limit below.

## Where the files are

- Chrome, Windows: `%LOCALAPPDATA%\Google\Chrome\User Data\<Profile>\Sessions` (any profile). The file of the currently open session is locked; use an older one or copy the folder first. Incognito and Guest windows are not saved by Chrome.
- Arc, macOS: `~/Library/Application Support/Arc/StorableSidebar.json`
- Arc, Windows: `%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_*\LocalCache\Local\Arc\StorableSidebar.json`
- `Arc Data Export.md` is the file Arc's "Export Data" produces.

Paths for other browsers and systems are not listed here because they are not documented in this repository.

## Limits

- `MAX_BYTES` = 50 MB: larger session files are not recognized.
- `MAX_TABS` = 15000 per parse (Chrome and Arc); extra tabs are counted as skipped.
- URLs longer than 8192 characters are skipped. Arc accepts only `http:` and `https:` addresses.
- **Encrypted session files are not readable.** Some Chrome versions write the records encrypted (they start with `v10`). The file still begins with the `SNSS` magic, but the records cannot be decoded, so `parse()` returns `recognized: false` without throwing. The test suite checks this with a real encrypted fixture.
- Truncated or damaged files are read as far as possible and flagged with `summary.damaged: true`.
- The Arc format has no official schema. The reader is reverse-engineered and defensive; the exact heading levels of the Markdown export could not be confirmed, so headings are read generically.

## Format notes and credits

- Chrome SNSS command ids follow Chromium `components/sessions/core/session_service_commands.cc`; recently-closed (`Tabs_*`) ids follow `components/sessions/core/tab_restore_service_helper` / `persistent_tab_restore_service.cc`.
- The Arc sidebar layout is documented from [ivnvxd/arc-export](https://github.com/ivnvxd/arc-export) (`main.py`, `read_json`, `convert_to_bookmarks`) and [happylinks/arc-mcp](https://github.com/happylinks/arc-mcp) (`src/arc.ts`, `SidebarData`).
- Arc's help article on the Markdown export: https://resources.arc.net/hc/en-us/articles/25583851606039

## Tests

`npm test` (Node 18+, uses `node:test`; fixtures in `test/fixtures/snss` contain only example URLs).

## License

MIT

Used in Browsevo, a free tab and workspace manager for Chrome: https://browsevo.com/recover-tabs and https://browsevo.com/arc-export
