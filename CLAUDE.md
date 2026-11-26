# OD Sidekick — Claude instructions

An example OpenDraft plugin (to-dos and kept excerpts stored inside the script)
and a test bed for OpenDraft's plugin architecture.

## Rules

- **Never edit OpenDraft core from this repo** (`./core` is a link to a core
  checkout). A missing extension point is added to core, as a general-purpose
  hook, in a core PR — then used here. Record what was found in
  `docs/PLUGIN_ARCHITECTURE_FINDINGS.md`.
- Core's contract: `core/docs/PLUGIN_DEVELOPMENT.md`,
  `core/frontend/src/plugins/registry.ts`.
- **Never install React, TipTap, ProseMirror or i18next here.** They come from
  core's `node_modules` (one copy in the bundle). `.npmrc` sets
  `legacy-peer-deps` so npm does not install the peers.
- **Data goes in plugin document data**, never in a custom node or mark (a
  script holding one opens blank without the plugin).
- Frontend only: the desktop and mobile apps have no Python backend.
- Every drag needs a tap/menu route (touch web views rarely drag text).
- No other mobile platform's name in UI text (App Review 2.3.10).

## Commands

```bash
npm run link-core [-- <path>]   # ./core -> ../OpenDraft by default
npm test                        # vitest against the real core
npm run typecheck
npm run dev                     # http://localhost:5175 — the user runs servers; don't start one
scripts/build-app.sh desktop|android|ios-sim
```

`OPENDRAFT_CORE=<path>` overrides `./core` for one Vite/Vitest run.

## Layout

See `README.md` and `docs/ARCHITECTURE.md`. Test scripts go in `test-script/`,
their output in `test-script/output/` (gitignored); docs in `docs/`.
