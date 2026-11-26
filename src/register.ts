/**
 * Register the Sidekick with OpenDraft — the plugin's entry module.
 *
 * Core compiles it in when OPENDRAFT_PLUGINS names this file (core's
 * frontend/vite.plugins.ts) and imports it before anything renders, in the web
 * app and in the desktop and mobile apps alike.
 */
import { pluginRegistry } from '@core/plugins/registry';
import { registerTranslations } from './i18n';
import { sidekickPlugin } from './plugin';

try {
  registerTranslations();
  pluginRegistry.register(sidekickPlugin);
} catch (err) {
  // A plugin that fails to register must not stop the app from starting.
  console.error('[sidekick] could not register; OpenDraft will start without it', err);
}
