# OD Sidekick — architecture

How the Sidekick uses each OpenDraft extension point, and why it is built the
way it is. Core's contract is `core/docs/PLUGIN_DEVELOPMENT.md`.

## How it gets into the app

**On a web server, as a runtime plugin:** `npm run package` builds
`build/runtime/od-sidekick/` (`vite.runtime.config.ts`): one IIFE script, its
CSS and `plugin.json`. The modules core shares (React, TipTap/ProseMirror,
i18next, `@core/plugins/registry`, `@core/i18n`, `@core/components/Toast`) are
left out and read from core's `__ODP_*` globals; react-icons and the
Sidekick's own code are bundled. Copying the folder into the server's
`backend/plugins/` installs it.

**Compiled in** (desktop, mobile, and the dev host below):

`src/register.ts` registers the plugin when imported. Core compiles it in when
`OPENDRAFT_PLUGINS` names that file (core's `frontend/vite.plugins.ts`); core's
`main.tsx` imports every such entry first, so the plugin is in the registry
before anything renders.

- **Web:** `vite.config.ts` sets the variable and loads core's own
  `vite.config.ts` unchanged, serving on 5175 with its own optimizer cache.
- **Apps:** `scripts/build-app.sh` sets the variable and runs core's own
  Tauri builds. Nothing of core's build tooling is copied.
- **Tests:** `vitest.config.ts` resolves the plugin's package imports from
  core (`core.config.ts`) and uses core's test setup, so tests run against the
  real registry, stores and screenplay schema.

Package imports (`react`, `@tiptap/pm/*`, `react-i18next`, `react-icons`) always
resolve from core's `node_modules`. Two copies of React or ProseMirror break at
run time (hooks fail, `instanceof` checks between schema objects fail), so the
plugin never installs them; they are `peerDependencies` in `package.json` as
documentation only.

## Extension points used

| Core extension point | Sidekick |
|---|---|
| `panels` — `right-sidebar` | `ui/SidekickPanel.tsx`: drop grid, task list, type manager |
| `panels` — `status-bar` | `ui/StatusBarItem.tsx`: pending count, opens the panel |
| `menuItems` — Tools, with `children` | Show Sidekick; Add Selection to To Do / Hold for Later; Add Selection To ▸ every visible type (a getter, so it follows the script's types) |
| `editorExtensions` | `outputs.ts` `SidekickShortcuts`: ⌥⌘T / ⌥⌘K. Key bindings only — no nodes or marks |
| `reports` | `outputs.ts` `report`: Tools → Analytics → Reports, CSV and PDF for free |
| `exporters` | `outputs.ts` `exporter`: File → Export → Sidekick Tasks (.md) |
| `getDocumentData` / `setDocumentData` / `subscribeDocumentData` | `data.ts`: the whole record, kept in the script |
| `getEditor()` | commands that are not handed an editor |
| `addPluginResources` + `labelKey` / `nameKey` | `i18n.ts`, namespace `od-sidekick` |
| `plugin-panel:open` event | `actions.ts` `openPanel()` |
| core's `showToast` | `actions.ts` `notify()` |

It is **not** an opt-in add-on: nothing leaves the device. The data lives in
the script and goes only where the script goes.

## Data

`model.ts` defines the record stored under the plugin id:

```ts
{ version: 1, tasks: Task[], customTypes: TaskType[], hiddenTypeIds: string[] }
```

A task holds its subject, note, status, timestamps, its **excerpt** — the
selection as a ProseMirror slice in JSON (`content`, `openStart`, `openEnd`)
plus plain text — and its **source** (scene heading, scene uid, scene index,
element type).

- **Why a slice in JSON, not HTML:** it keeps every element type and mark
  exactly, is rebuilt with the script's own schema to draw or insert it, and
  can never carry markup into the page.
- **Why document data, not a mark or node in the script:** a script that holds
  a plugin's mark or node opens **blank** anywhere that plugin is missing
  (ProseMirror rejects unknown types). Document data is opaque to core, so the
  script always opens, and core keeps the entry even without the plugin.
- **Why tasks are found by text, not position:** positions move with every
  edit, and FDX/Fountain round trips renumber everything (and drop scene
  uids). `script.ts` `locate()` searches the excerpt's first line inside the
  scene it came from (by uid, then heading text and index), then anywhere,
  and falls back to the scene heading.

**Go to** selects the whole first line of the excerpt where it is found, then
scrolls the page's own container to it (`script.ts` `scrollToPosition`):
ProseMirror's `scrollIntoView` does not move OpenDraft's paginated page. Insert
brings what it put in into view the same way.

`data.ts` normalises whatever the script holds (missing, older or hand-edited)
into a valid record and never throws; changes are pure functions applied by
`updateData`, which returns an error message (e.g. over core's 2 MB limit)
instead of throwing.

Custom types and hidden types are stored with the tasks, so a script opened on
another machine has the same types.

## Filing a selection

Four routes, one code path (`actions.ts`):

1. **Drag** a selection onto a type chip. The drop reads ProseMirror's own
   drag slice (`view.dragging.slice`), which has the exact nodes and marks;
   for a drag from elsewhere it parses `text/html` through the screenplay
   schema (in an inert `<template>`), then falls back to `text/plain`. The
   editor keeps its text: ProseMirror only deletes a dragged range when the
   drop lands back inside the editor.
2. **Tap/click** a type chip: files the current selection. This is the route
   on touch screens, where web views rarely start a drag from selected text.
3. **Tools → Sidekick** menu items.
4. **Keyboard:** ⌥⌘T / ⌥⌘K.

A selection is capped at 20,000 characters so a stray Select All cannot bloat
the script.

## Drawing excerpts

`ExcerptView` builds DOM with the script's own `DOMSerializer`, so excerpts
carry the editor's element classes and marks, then shows them through core's
own screenplay CSS at a reduced `--script-scale` / `--indent-scale`: a
miniature of the page. If the schema cannot read an excerpt (a type the script
no longer has), the plain text is shown.

## Touch and small screens

- Every drag has a tap and a menu equivalent.
- `@media (pointer: coarse)` enlarges chips, buttons, checkboxes and fields.
- The panel is the right-sidebar plugin panel; on phones core shows it as its
  own sheet.
