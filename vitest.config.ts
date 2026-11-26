/**
 * Unit tests for the plugin, run against the real core: the same registry,
 * stores and screenplay schema the app uses, resolved through core.config.ts.
 * Core's test setup provides the localStorage shim and starts i18next.
 */
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { CORE_SRC, assertCore, coreAlias, resolvePackagesFromCore } from './core.config';

assertCore();

export default defineConfig({
  plugins: [resolvePackagesFromCore()],
  resolve: { alias: coreAlias },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: [path.join(CORE_SRC, 'test', 'setup.ts')],
  },
});
