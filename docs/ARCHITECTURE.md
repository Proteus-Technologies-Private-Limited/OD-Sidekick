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
| `menuItems` — Tools, with `children` | Show Sidekick; Add to To Do / Hold for Later; Add Task To ▸ every visible type (a getter, so it follows the script's types) |
| `editorExtensions` | `outputs.ts` `SidekickShortcuts`: ⌥⌘T / ⌥⌘K. Key bindings only — no nodes or marks |
| `reports` | `outputs.ts` `report`: Tools → Analytics → Reports, CSV and PDF for free |
| `exporters` | `outputs.ts` `exporter`: File → Export → Sidekick Tasks (.md) |
| `getDocumentData` / `setDocumentData` / `subscribeDocumentData` | `data.ts`: the whole record, kept in the script |
| `getEditor()` | commands that are not handed an editor |
| `addPluginResources` + `labelKey` / `nameKey` | `i18n.ts`, namespace `od-sidekick` |
| `plugin-panel:open` event | `actions.ts` `openPanel()` |
| core's `showToast` | `actions.ts` `notify()` |

It is an **add-on** (`optIn`), **off until the writer turns it on** in Tools →
System Settings → Add-ons, like every other add-on. Turning it on shows its
description and its `privacy` statement (it makes no network requests). No
bundled, manifest or administrator default turns it on; only the writer does.
Turning it off removes its panel, menus and shortcuts and leaves its tasks in
the script. The data lives in the script and goes only where the script goes.

Official OpenDraft releases build Sidekick into every platform from this
repository's `main` (core's `docs/RELEASE.md`, "Add-ons built into every
platform"), so what is merged here ships with the next OpenDraft tag, off until each
writer turns it on.

## Data

`model.ts` defines the record stored under the plugin id:

```ts
{ version: 2, tasks: Task[], customTypes: TaskType[], hiddenTypeIds: string[], typeOverrides: Record<string, TaskTypeBehavior> }
```

A task holds its subject, note, status, timestamps, its **excerpt** — the
selection as a ProseMirror slice in JSON (`content`, `openStart`, `openEnd`)
plus plain text — and its **source** (scene identity, navigation mode and,
when linked, a scene-relative offset with surrounding text).

- **Why a slice in JSON, not HTML:** it keeps every element type and mark
  exactly, is rebuilt with the script's own schema to draw or insert it, and
  can never carry markup into the page.
- **Why document data, not a mark or node in the script:** a script that holds
  a plugin's mark or node opens **blank** anywhere that plugin is missing
  (ProseMirror rejects unknown types). Document data is opaque to core, so the
  script always opens, and core keeps the entry even without the plugin.
- `script.ts` `locate()` resolves the scene by uid, then by heading and index.
  It uses nearby text to recover the saved position after edits inside the
  scene. Copied excerpts match across formatting, line breaks and elements.
  Older tasks without an anchor can fall back to the scene heading.

**Go to** selects the copied range or places the cursor at the saved position,
then scrolls the editor's page container. On narrow layouts it dismisses the
panel overlay and highlights the selection without raising the keyboard.
Unlinked tasks have no Go to button.

`data.ts` normalises whatever the script holds (missing, older or hand-edited)
into a valid record and never throws; changes are pure functions applied by
`updateData`, which returns an error message (e.g. over core's 2 MB limit)
instead of throwing.

Custom types and hidden types are stored with the tasks, so a script opened on
another machine has the same types.

## Filing a selection

Four routes, one code path (`actions.ts`):

1. **Drag** a selection onto a type chip. Sidekick identifies a drag from the
   current editor and captures its original selection with formatting. A copy
   type also accepts an outside drop, parsing `text/html` through the screenplay
   schema and falling back to `text/plain`.
2. **Tap/click** a type chip. Selection-optional types use the cursor when
   there is no selection. Unlinked types create a standalone task.
3. **Tools → Sidekick** menu items.
4. **Keyboard:** ⌥⌘T / ⌥⌘K.

Move types save the excerpt before the editor deletes it and record the new
cursor position. A selection is capped at 20,000 characters.

## Putting content back into the script

Three routes, one rule for what the Sidekick keeps afterwards (`actions.ts`
`planPutBack` / `applyPutBack`):

1. **Drag a selected part.** `ui/ExcerptView.tsx` draws the excerpt in a
   read-only ProseMirror view (`excerptEditor.ts`), so text in it can be
   selected. ProseMirror writes the drag's HTML and text; the view then adds
   `application/x-od-sidekick-excerpt` (JSON: task id, the part as a slice, and
   where it sits in the excerpt). An end of the selection that takes a whole
   element is closed, so a whole element dropped between lines stays an element,
   while a part of a line goes into the line.
2. **Drag the whole excerpt** by the handle on the card: the same payload, with
   closed edges.
3. **Insert / Insert selection** buttons (the route without dragging).

The script side is one `handleDrop` prop on `sidekickScriptPlugin` (`script.ts`):
it recognises the payload, places the slice with `dropPoint` + `replaceRange`
(what ProseMirror does for a dropped slice), then calls the listener that
`actions.ts` registers. An ordinary text or HTML drop from the same drag works
without the plugin, through the HTML ProseMirror wrote.

**Clearing.** `TaskTypeBehavior.clearOnInsert` (default off, set per type under
Task types) decides it. Off: nothing is taken out; a whole kept excerpt put back
is marked used, as before. On: the part that went back is removed from the
excerpt (`withoutPart`: an element whose text was all taken goes with it, an
element partly taken keeps the rest); when nothing is left a *keep* task is
removed (the panel offers Undo for the button route), and a *track* task keeps
its subject and note. If the excerpt no longer has the dragged text at those
positions, nothing is cleared.

## Full-screen view

`ui/ExcerptDialog.tsx` is a portal over the app with an editable ProseMirror
view of the same schema, shown at `--script-scale: 1`. Runtime plugins share
only core's `state`, `model`, `view` and `transform` ProseMirror modules (not
history, keymap or commands), so `excerptEditor.ts` has its own small commands
(Enter, Shift-Enter, Backspace / Delete across elements, marks, element type)
and snapshot undo / redo. Edits go to the task's excerpt through `setTaskExcerpt`
500 ms after typing and when the view closes. The view is built once from the
excerpt as it was when it opened, so a save never resets the caret.

## Drawing excerpts

`ExcerptView` mounts a read-only ProseMirror view over a document of the
script's own schema, so excerpts carry the editor's element classes and marks,
then shows them through core's own screenplay CSS at a reduced `--script-scale`
/ `--indent-scale`: a miniature of the page. If the schema cannot read an
excerpt (a type the script no longer has), the plain text is shown. Note each
excerpt is a `.ProseMirror` element in the panel: anything that looks for the
script by that class alone (tests included) should scope to `.page .ProseMirror`.

## Touch and small screens

- Every drag has a tap and a menu equivalent (Insert, Insert selection, Full
  screen).
- `@media (pointer: coarse)` enlarges chips, buttons, checkboxes and fields.
- The panel is the right-sidebar plugin panel; on phones core shows it as its
  own sheet.
