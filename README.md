# OD Sidekick

An example [OpenDraft](https://github.com/Proteus-Technologies-Private-Limited/OpenDraft)
plugin, and a test that OpenDraft's plugin architecture does what it promises.

![A tour of OD Sidekick: filing by drag, tap, menu and shortcut; statuses, notes and search; moving text out and putting it back; per-type settings; full-screen editing; report and export; phone size](docs/media/sidekick-demo.gif)

The Sidekick keeps **to-dos and material held for later inside the script**:

- Select part of the script and **drag it onto a task type** in the Sidekick
  panel, **tap a type** to file a task, use **Tools → Sidekick**, or
  press **⌥⌘T** (To Do) / **⌥⌘K** (Hold for Later); Ctrl+Alt on Windows/Linux.
- Each task keeps a **subject**, the **selected content with its formatting**
  (scene headings, dialogue, bold, italic…), where it came from, a note and a
  status.
- **Track** types (To Do, Rewrite, Polish Dialogue, Fix Continuity, Research /
  Fact-check, Trim for Length, Address Feedback, Open Question, Setup / Payoff,
  Production Check) go open → in progress → done.
- **Keep** types (Hold for Later, Cut but Keep, Alternate Version, Idea Bank,
  Reference) store the content for later: **Insert** puts it back into the
  script, formatting and all, and marks it used.
- **Go to** highlights the full copied selection or returns the caret to the
  saved location for moved text and cursor-only tasks. For moved text, use
  **Go to** followed by **Insert** to restore it in place.
- **Drag content back into the script.** Select any part of a task's content in
  the Sidekick and drag it into the script (elements and formatting come with
  it), or drag the whole of it by the handle on the task's card. Where there is
  no dragging, **Insert** puts all of it below the cursor's element and
  **Insert selection** puts the selected part at the cursor.
- **Full screen** opens a task's content at script size to read and **edit**
  (type, Enter, bold / italic / underline, element type, undo / redo). Changes
  save as you type.
- Under **Task types**, choose whether each type copies or moves selected text,
  whether it requires a selection, accepts a cursor, or needs no script link,
  and whether content **put back in the script is cleared from the Sidekick**
  (a part clears only that part; a kept task with nothing left is removed).
  Hold for Later and Cut but Keep move text by default. To Do accepts a cursor,
  and Idea Bank can be used for standalone notes.
- A status-bar count, a **Sidekick tasks** report (Tools → Analytics →
  Reports, with CSV and PDF export) and a **Markdown export** (File → Export).

The tasks are stored **in the script** through OpenDraft's plugin document data,
so they survive save and reopen, .odraft, backups, **FDX and Fountain export
and import**, and collaboration — and a script opened where the Sidekick is not
installed keeps them untouched.

It runs in the **web app and in the desktop and mobile apps**: it is
frontend-only, and OpenDraft compiles it in at build time.

## Layout

```
src/
  register.ts      the entry core compiles in: registers the plugin
  plugin.ts        the OpenDraftPlugin object — one field per extension point
  model.ts         task types (15 built in), tasks, the stored record
  data.ts          reading/changing the record through pluginRegistry document data
  script.ts        capture a selection or drop, find it again, insert, draw,
                   take a drop of excerpt content back into the script
  excerptEditor.ts an excerpt as a small ProseMirror editor: select a part, clear
                   a part, the editing commands and undo of the full-screen view
  actions.ts       commands shared by menu, panel, shortcuts and drops
  outputs.ts       report, Markdown exporter, keyboard shortcuts
  i18n.ts          English strings (namespace od-sidekick)
  ui/              panel, task card, excerpt view, full-screen dialog, drop grid,
                   type manager, status-bar item
  *.test.ts        unit tests, run against the real core
core.config.ts     where core is; package resolution for the tests
vite.config.ts     core's own Vite config with this plugin built in
scripts/
  link-core.mjs    point ./core at an OpenDraft checkout
  build-app.sh     desktop / Android / iOS-simulator builds
vite.runtime.config.ts  the runtime plugin folder (npm run package)
docs/              architecture and what this example found in core
```

## Setup

OpenDraft is expected next to this repo (`../OpenDraft`) with its frontend
dependencies installed.

```bash
npm install
npm run link-core            # ./core -> ../OpenDraft (or: npm run link-core -- <path>)
```

The plugin installs no React, TipTap or i18next of its own: every package it
imports is resolved from core's `node_modules`, so the app holds one copy.

## Install on an OpenDraft server (web) — a folder, nothing else

```bash
npm run package              # → build/runtime/od-sidekick/ (plugin.json, index.js, index.css)
cp -R build/runtime/od-sidekick /path/to/OpenDraft/backend/plugins/
```

Reload the web app: the Sidekick is listed in Settings → Add-ons, off until
the writer turns it on. Delete the folder (or rename it `_od-sidekick`) to
remove it from the server. OpenDraft's own build in
`backend/static` is never touched, and the server needs no restart. A plugin
that fails is logged and skipped; it never stops OpenDraft from starting.
Needs an OpenDraft with runtime plugin support (plugin API version 1).

## Run (web, for development)

Start the OpenDraft backend as usual (port 8008), then:

```bash
npm run dev                  # http://localhost:5175
```

## Test

```bash
npm test                     # unit tests against core's registry, stores and schema
npm run typecheck
npm run build && npm run e2e && npm run e2e:putback  # the real web app in Google Chrome (no server needed)
npm run package && npm run runtime-e2e  # plain core loading the plugin folder
```

`npm run e2e` serves `dist/` through request interception and drives your
installed Google Chrome with a throwaway profile: filing by drag and by tap,
the formatted excerpt, a Fountain export → import round trip of the tasks, and
the panel at phone size. `npm run e2e:putback` covers dragging a part or the
whole of a task back into the script, the clear setting, Insert selection and
the full-screen editor. Screenshots land in `test-script/output/e2e/`.

Checked by hand on each app build: the desktop app (save, quit, reopen; Go to;
Insert; menu and ⌥⌘T), the Android emulator (tap to file, save, force-stop,
reopen; crash recovery) and the iOS simulator (tap to file).

## Apps

```bash
scripts/build-app.sh desktop             # "OpenDraft Sidekick" app, its own library
scripts/build-app.sh android --install   # debug APK on the running emulator
scripts/build-app.sh ios-sim "OpenDraft iPhone"
```

Each runs core's own build with `OPENDRAFT_PLUGINS` set to `src/register.ts`.
The desktop app gets its own identifier (`com.proteus.opendraft.sidekick`) and
never touches an installed OpenDraft. The mobile builds keep core's identifier,
so installing replaces the OpenDraft debug build on that emulator or simulator.
Set `CARGO_TARGET_DIR` to put Rust's build output (several GB) elsewhere.

## Requirements on core

- `pluginRegistry.getDocumentData / setDocumentData / subscribeDocumentData`
- runtime plugins (`backend/app/frontend_plugins.py`, `frontend/src/plugins/runtimeLoader.ts`, API version 1)
- `OPENDRAFT_PLUGINS` build-time plugins (`frontend/vite.plugins.ts`)
- `pluginRegistry.getEditor()` and the `status-bar` slot passing `{ editor }`

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/PLUGIN_ARCHITECTURE_FINDINGS.md](docs/PLUGIN_ARCHITECTURE_FINDINGS.md).

## Licence

MIT, like OpenDraft.
