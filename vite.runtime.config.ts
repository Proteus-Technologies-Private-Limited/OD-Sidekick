/**
 * The Sidekick as a runtime plugin: one folder to drop into an OpenDraft
 * server's plugins directory (backend/plugins/<id>/), no rebuild of core.
 *
 *   npm run package     →   build/runtime/od-sidekick/{plugin.json, index.js, index.css}
 *
 * Install: copy that folder into the server's plugins directory and reload the
 * page. Uninstall: delete it (or rename it with a leading "_").
 *
 * How it fits core's runtime plugin API (core: src/plugins/runtimeHost.ts):
 * - The modules core shares — React, TipTap/ProseMirror, i18next and a few of
 *   core's own — are left out of the bundle and read from the globals core
 *   publishes (`__ODP_react`, …). Everything else (react-icons, the plugin's
 *   own code) is bundled.
 * - An import from core that is not shared fails the build here, rather than
 *   at run time on someone's server.
 * - The script is wrapped so that loading it runs nothing: it hands core a
 *   function, which core runs inside try/catch. A plugin that breaks is
 *   skipped; it never stops OpenDraft from starting.
 */
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { SIDEKICK_ROOT, assertCore, coreAlias, resolvePackagesFromCore } from './core.config';

const PLUGIN_ID = 'od-sidekick';
const API_VERSION = 1;
const OUT_DIR = path.join(SIDEKICK_ROOT, 'build', 'runtime', PLUGIN_ID);

/** Core's shared modules for plugin API 1 — keep in step with core's runtimeHost.ts SHARED_MODULES. */
const SHARED = new Set([
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@tiptap/core', '@tiptap/react', '@tiptap/pm/state', '@tiptap/pm/model', '@tiptap/pm/view', '@tiptap/pm/transform',
  'i18next', 'react-i18next',
  '@core/plugins/registry', '@core/i18n', '@core/components/Toast',
]);

/** core's runtimeHost.ts globalNameFor(). */
const globalNameFor = (specifier: string) => `__ODP_${specifier.replace(/[^a-zA-Z0-9]/g, '_')}`;

function isShared(id: string): boolean {
  if (SHARED.has(id)) return true;
  if (id.startsWith('@core/')) {
    throw new Error(
      `"${id}" is not available to runtime plugins. Shared with plugins: ${[...SHARED].filter((s) => s.startsWith('@core/')).join(', ')}. ` +
        'Use one of those, or ask for the module to be added to core\'s runtime plugin API.',
    );
  }
  // A shared package reached by a subpath this list does not name (e.g.
  // react-dom/server) would be bundled as a second copy: refuse it too.
  for (const shared of SHARED) {
    if (!shared.startsWith('@core/') && id.startsWith(`${shared}/`) && !SHARED.has(id)) {
      throw new Error(`"${id}" would bundle a second copy of ${shared}; only ${[...SHARED].filter((s) => s.startsWith(shared)).join(', ')} are shared.`);
    }
  }
  return false;
}

/** Write plugin.json next to the script, from package.json. */
function manifest(): Plugin {
  return {
    name: 'od-sidekick:manifest',
    closeBundle() {
      const pkg = JSON.parse(fs.readFileSync(path.join(SIDEKICK_ROOT, 'package.json'), 'utf8'));
      const style = fs.existsSync(path.join(OUT_DIR, 'index.css')) ? 'index.css' : null;
      const data = { id: PLUGIN_ID, name: 'Sidekick', version: pkg.version, apiVersion: API_VERSION, script: 'index.js', ...(style ? { style } : {}) };
      fs.writeFileSync(path.join(OUT_DIR, 'plugin.json'), `${JSON.stringify(data, null, 2)}\n`);
    },
  };
}

export default defineConfig(() => {
  assertCore();
  return {
    plugins: [resolvePackagesFromCore(), manifest()],
    resolve: { alias: coreAlias },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: OUT_DIR,
      emptyOutDir: true,
      target: 'safari15', // core's floor (frontend/vite.config.ts)
      lib: {
        entry: path.join(SIDEKICK_ROOT, 'src', 'register.ts'),
        formats: ['iife'],
        name: 'ODSidekick',
        fileName: () => 'index.js',
        cssFileName: 'index',
      },
      rollupOptions: {
        external: (id: string) => isShared(id),
        output: {
          globals: (id: string) => globalNameFor(id),
          // Loading the script only hands core a function to run (runtimeLoader.ts).
          banner: `(globalThis.__OPENDRAFT_PLUGIN_QUEUE__ = globalThis.__OPENDRAFT_PLUGIN_QUEUE__ || []).push([${JSON.stringify(PLUGIN_ID)}, function () {`,
          footer: '}]);',
        },
      },
    },
  };
});
