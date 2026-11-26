/**
 * The OD Sidekick host: OpenDraft core's own Vite config, building with this
 * plugin compiled in.
 *
 * Core includes a plugin at build time when OPENDRAFT_PLUGINS names its entry
 * (core's frontend/vite.plugins.ts). So this file sets that, loads core's
 * vite.config.ts unchanged — its plugins, right-to-left CSS, workers and
 * build target — and changes only where it serves and writes:
 *
 * - dev on http://localhost:5175, with /api proxied to the OpenDraft backend
 *   on 8008 (core's own dev server is 5173, OpenDraft-Pro's 5174);
 * - its own optimizer cache, so it never fights core's dev server over one;
 * - the build in ./dist.
 *
 * The app builds (scripts/build-app.sh) use the same variable with core's own
 * Tauri tooling, so the web, desktop and mobile apps all hold the same plugin.
 */
import path from 'node:path';
import { defineConfig, loadConfigFromFile, mergeConfig } from 'vite';
import { CORE_FRONTEND, SIDEKICK_ROOT, assertCore } from './core.config';

export const PLUGIN_ENTRY = path.join(SIDEKICK_ROOT, 'src', 'register.ts');
const BACKEND = process.env.OPENDRAFT_BACKEND ?? 'http://localhost:8008';
const proxy = { '/api': { target: BACKEND, changeOrigin: true, ws: true } };

export default defineConfig(async (env) => {
  assertCore();
  // Read by core's vite.config.ts as it loads, just below.
  process.env.OPENDRAFT_PLUGINS = PLUGIN_ENTRY;
  const loaded = await loadConfigFromFile(env, path.join(CORE_FRONTEND, 'vite.config.ts'), CORE_FRONTEND);
  if (!loaded) throw new Error(`OD Sidekick: could not load core's Vite config from ${CORE_FRONTEND}.`);
  if (!loaded.config.plugins?.flat().some((p) => p && typeof p === 'object' && 'name' in p && p.name === 'opendraft:build-time-plugins')) {
    throw new Error('OD Sidekick: this OpenDraft core cannot build plugins in (no OPENDRAFT_PLUGINS support). Update core.');
  }

  return mergeConfig(loaded.config, {
    root: CORE_FRONTEND,
    cacheDir: path.join(SIDEKICK_ROOT, 'node_modules', '.vite-host'),
    server: { port: 5175, strictPort: true, proxy },
    preview: { port: 5175, strictPort: true, proxy },
    build: { outDir: path.join(SIDEKICK_ROOT, 'dist'), emptyOutDir: true },
  });
});
