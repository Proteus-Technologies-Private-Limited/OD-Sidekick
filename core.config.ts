/**
 * Where OpenDraft core is, and how this repo builds on it. Shared by
 * vite.config.ts, vitest.config.ts and scripts/build-app.sh.
 *
 * Core is found through the ./core link (`npm run link-core [path]`, default
 * ../OpenDraft). OPENDRAFT_CORE overrides it for one run:
 *
 *   OPENDRAFT_CORE=../OpenDraft-feature npm run dev
 *
 * The plugin never installs its own React, TipTap or i18next. Every package
 * the plugin imports is resolved from core's node_modules, exactly as if core
 * had imported it, so the bundle holds one copy of each — two copies of
 * ProseMirror or React break at runtime in ways that are hard to trace.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

export const SIDEKICK_ROOT = path.dirname(fileURLToPath(import.meta.url));

/** OPENDRAFT_CORE, else the ./core link (npm run link-core), else ../OpenDraft. */
function coreRoot(): string {
  if (process.env.OPENDRAFT_CORE) return path.resolve(SIDEKICK_ROOT, process.env.OPENDRAFT_CORE);
  const link = path.join(SIDEKICK_ROOT, 'core');
  if (fs.existsSync(link)) return fs.realpathSync(link);
  return path.resolve(SIDEKICK_ROOT, '../OpenDraft');
}

export const CORE_ROOT = coreRoot();
export const CORE_FRONTEND = path.join(CORE_ROOT, 'frontend');
export const CORE_SRC = path.join(CORE_FRONTEND, 'src');

/** Stop early, with directions, when core is not where it should be. */
export function assertCore(): void {
  const missing = [
    [path.join(CORE_SRC, 'plugins', 'registry.ts'), 'OpenDraft core'],
    [path.join(CORE_FRONTEND, 'node_modules', 'react'), "core's installed packages (run npm install in core's frontend/)"],
  ].filter(([file]) => !fs.existsSync(file));
  if (missing.length) {
    throw new Error(
      `OD Sidekick could not find ${missing.map(([, what]) => what).join(' or ')} under ${CORE_ROOT}.\n` +
        'Check out OpenDraft next to this repo (../OpenDraft) or set OPENDRAFT_CORE to its path.',
    );
  }
}

/** A bare package import (`react`, `@tiptap/pm/state`), not a path, alias or virtual id. */
function isBareImport(source: string): boolean {
  return !/^(\.|\/|\\|\0|[a-zA-Z]:|@core\/|virtual:|node:)/.test(source) && !source.startsWith('@sidekick/');
}

/**
 * Resolve the plugin's package imports from core, as if core had made them —
 * for the unit tests. (Builds get the same from core itself: its
 * vite.plugins.ts does this for every plugin named by OPENDRAFT_PLUGINS.)
 * Only files of this repo (outside node_modules) are redirected.
 */
export function resolvePackagesFromCore(): Plugin {
  const coreImporter = path.join(CORE_SRC, 'main.tsx');
  const ownTools = path.join(SIDEKICK_ROOT, 'node_modules');
  return {
    name: 'od-sidekick:packages-from-core',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !isBareImport(source)) return null;
      const from = importer.split('?')[0];
      if (!from.startsWith(SIDEKICK_ROOT) || from.startsWith(ownTools)) return null;
      // Core's files reached through the ./core link resolve on their own.
      if (from.startsWith(path.join(SIDEKICK_ROOT, 'core') + path.sep)) return null;
      // Test tooling is this repo's own.
      if (source === 'vitest' || source.startsWith('vitest/')) return null;
      const resolved = await this.resolve(source, coreImporter, { ...options, skipSelf: true });
      if (!resolved) {
        this.warn(`"${source}" (imported by ${path.relative(SIDEKICK_ROOT, from)}) is not installed in OpenDraft core.`);
      }
      return resolved;
    },
  };
}

export const coreAlias = { '@core': CORE_SRC };
