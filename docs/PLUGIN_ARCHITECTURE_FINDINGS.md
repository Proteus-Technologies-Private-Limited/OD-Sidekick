# What building the Sidekick found in OpenDraft's plugin architecture

One purpose of this repo is to test that OpenDraft's plugin architecture works
as documented. Building the Sidekick against it found these gaps. All were
fixed in core, as general extension points, not Sidekick-specific code.

## Fixed before the Sidekick (core PR #295)

Found while writing core's `docs/PLUGIN_DEVELOPMENT.md`:

1. **`init` never ran.** Core never called `initAll()`. Now `init` runs once
   per plugin when a script is open, with a context whose `editor` follows the
   open script.
2. **The `bottom-panel` slot was never drawn.** Now a tab strip above the
   status bar.
3. **`app:startup` / `app:shutdown` backend hooks never fired.** Now fired from
   the lifespan.

## Found by the Sidekick

4. **A plugin had nowhere to keep data in the script.** The save payload is
   rebuilt from a fixed list of fields, so anything else was dropped on the
   next save; FDX and Fountain had no way to carry plugin data either; and a
   custom mark or node makes a script open **blank** wherever the plugin is
   missing.
   *Fix:* plugin document data — `pluginRegistry.getDocumentData /
   setDocumentData / subscribeDocumentData`. Saved as `_pluginData`, restored on
   every load path, carried through .odraft, backups, FDX
   (`<OpenDraftPluginData>`), Fountain (a boneyard block), linked files and
   collaboration; kept even when its plugin is missing.

5. **Plugin translations registered at start-up were thrown away.**
   `i18next.init()` replaces its resource store, and plugins register before
   the app starts i18next, so `addPluginResources` at registration silently did
   nothing.
   *Fix:* words added before init are held and applied as i18next starts.

6. **A plugin could not reach the desktop or mobile apps.** A separate host app
   (OpenDraft-Pro's approach) is web-only; the apps are Tauri builds of core's
   own frontend, and a run-time loader is not allowed on iOS (App Store
   guideline 2.5.2).
   *Fix:* build-time plugins — `OPENDRAFT_PLUGINS=<entry>` on any core build
   compiles the plugin in (`frontend/vite.plugins.ts`), resolving its package
   imports from core's `node_modules` so the bundle holds one React and one
   ProseMirror. Unset, builds are unchanged.

7. **A plugin panel squeezed the script to nothing on phones.** Built-in side
   panels become an overlay at ≤900px and full screen at ≤480px; a plugin's
   right-sidebar panel kept taking its 300px out of the page, leaving a 390px
   phone a script one character wide.
   *Fix:* plugin panels follow the built-in ones — an overlay at ≤900px, full
   width (beside the tab strip) at ≤480px, and placed by the dock on a
   foldable. Two more found on the Android emulator: the overlay sat above
   core's dialogs (Save opened behind it), and its close button sat in the
   system status bar. The overlay now sits under dialogs, and the buttons
   clear the status bar (with the 28px Android floor the built-in panels use).

8. **No drag and drop reached the page in the desktop app.** Core left Tauri's
   native drag-drop handler on (for importing files dropped from Finder). On
   macOS it takes every drag at the window, so a text selection dragged out
   of the script never produced HTML5 drag events: the Sidekick's types could
   not light up or take the drop, and core's "drop a file to import" overlay
   covered the whole window instead. In the docked layout the plugin tab strip
   was also stacked under the panel and pushed off screen.
   *Fix:* desktop windows use HTML5 drag and drop (the handler is off in
   `desktop_windows::with_panel_windows` and the file-association window).
   File drops keep working through the page's own HTML5 handlers — the
   editor, Fonts and the Asset Manager already had them — plus a window-level
   fallback that imports a file dropped anywhere else, as the native handler
   did, and stops the web view opening it as a page. `PluginPanelTabs` now
   lays its panel and strip out in a row of their own.

9. **Installing a plugin on a web server meant replacing core's build.** The
   only way to get a plugin into the web app was a build of core with the
   plugin compiled in, copied over `backend/static` — so adding or removing a
   plugin disturbed core itself.
   *Fix:* runtime plugins. A plugin is a folder in the server's
   `backend/plugins/` (`plugin.json`, `index.js`, `index.css`), listed at
   `/api/plugins`; the web app loads them before its first render, sharing
   React, TipTap/ProseMirror, i18next and three core modules through
   `__ODP_*` globals (plugin API version 1). A plugin's script only hands core
   a function, run inside try/catch, so a broken plugin is logged and skipped
   and never stops start-up. Add = copy the folder, remove = delete it; core's
   build is never touched. (The apps keep build-time plugins: no server, and
   the stores forbid code downloaded at run time.)

Also seen, not changed (core's own behaviour, not the plugin API): the scene
navigator overlay (z-index 3400) opens above core's dialogs (3000) on phones.

## Worked as documented

Right-sidebar and status-bar panels with `{ editor }`; Tools menu items with
nested `children`, functional `disabled`, translated labels; editor extensions
(key bindings); reports with CSV/PDF export; exporters under File → Export;
`getEditor()`; the `plugin-panel:open` event; one registry instance shared with
core.

## Known limits

- **Drag and drop on touch screens:** web views on phones and tablets rarely
  start a drag from selected text. The Sidekick offers tap and menu routes.
- **Collaboration:** plugin document data syncs as one value; two people
  changing tasks at the same moment — last write wins.
- **Mobile builds keep core's app identifier** (the generated projects and
  Kotlin sources are tied to it), so a Sidekick build replaces the OpenDraft
  debug build on that emulator or simulator.
- **PDF, DOCX and Fade In** exports do not carry plugin data; they are print or
  other-app formats.
