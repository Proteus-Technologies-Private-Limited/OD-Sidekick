#!/usr/bin/env node
/**
 * The Sidekick as a runtime plugin: plain OpenDraft (built without the
 * Sidekick) loads it from a server plugins folder — and starts normally
 * without it, or next to a broken plugin.
 *
 *   npm run package && node test-script/runtime-e2e.mjs
 *
 * No server: core's built frontend (core/frontend/dist — build it there with
 * `npm run build`, OPENDRAFT_PLUGINS unset) is served through request
 * interception, and /api/plugins plus /plugins/<id>/… are answered from plugin
 * folders exactly as core's backend does (backend/app/frontend_plugins.py).
 * Uses the installed Google Chrome with a throwaway profile.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_DIST = path.join(fs.realpathSync(path.join(ROOT, 'core')), 'frontend', 'dist');
const SIDEKICK = path.join(ROOT, 'build', 'runtime', 'od-sidekick');
const OUT = path.join(ROOT, 'test-script', 'output', 'runtime');
const ORIGIN = 'http://runtime.localhost';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

let step = 0;
function check(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`  ok ${++step} — ${message}`);
}

/** A plugin folder in memory: id → { manifest, files }. */
const sidekickFolder = () => ({
  manifest: JSON.parse(fs.readFileSync(path.join(SIDEKICK, 'plugin.json'), 'utf8')),
  files: Object.fromEntries(fs.readdirSync(SIDEKICK).map((f) => [f, fs.readFileSync(path.join(SIDEKICK, f))])),
});
const wrap = (id, body) => `(globalThis.__OPENDRAFT_PLUGIN_QUEUE__ = globalThis.__OPENDRAFT_PLUGIN_QUEUE__ || []).push([${JSON.stringify(id)}, function () {${body}}]);`;
const fakeFolder = (id, script, apiVersion = 1) => ({
  manifest: { id, name: id, version: '1', apiVersion, script: 'index.js' },
  files: script === null ? {} : { 'index.js': Buffer.from(script) },
});

async function open(browser, folders) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/api/plugins') {
      // What core's backend lists (apiVersion is checked there too; here the app's own check is exercised).
      const list = Object.entries(folders).map(([id, f]) => ({
        id, name: f.manifest.name, version: f.manifest.version, apiVersion: f.manifest.apiVersion,
        script: `/plugins/${id}/${f.manifest.script}?v=1`, style: f.manifest.style ? `/plugins/${id}/${f.manifest.style}?v=1` : null,
      }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list) });
    }
    const plugin = url.pathname.match(/^\/plugins\/([^/]+)\/(.+)$/);
    if (plugin) {
      const body = folders[plugin[1]]?.files[plugin[2]];
      return body ? route.fulfill({ status: 200, contentType: TYPES[path.extname(plugin[2])] ?? 'application/octet-stream', body }) : route.fulfill({ status: 404, body: 'not found' });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    let file = path.join(CORE_DIST, decodeURIComponent(url.pathname));
    if (!file.startsWith(CORE_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(CORE_DIST, 'index.html');
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file) });
  });
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('.welcome-choice-sample').click({ timeout: 30_000 });
  await page.locator('.ProseMirror .dialogue').first().waitFor({ timeout: 30_000 });
  return { context, page, logs };
}

const tabs = (page) => page.locator('.plugin-panel-tabs__tab').allInnerTexts();
const fatal = (page) => page.locator('#_fatal').count();

async function main() {
  if (!fs.existsSync(path.join(CORE_DIST, 'index.html'))) throw new Error(`No core build at ${CORE_DIST}: run npm run build in core's frontend/.`);
  if (!fs.existsSync(path.join(SIDEKICK, 'plugin.json'))) throw new Error('No runtime build: run npm run package first.');
  const core = fs.readdirSync(path.join(CORE_DIST, 'assets')).filter((f) => f.endsWith('.js')).some((f) => fs.readFileSync(path.join(CORE_DIST, 'assets', f), 'utf8').includes('od-sidekick-panel'));
  check(!core, 'the core build under test does not have the Sidekick compiled in');
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    // 1. Installed: the folder is all it takes.
    {
      const { context, page } = await open(browser, { 'od-sidekick': sidekickFolder() });
      check((await tabs(page)).some((t) => /sidekick/i.test(t)), 'with the od-sidekick folder installed, the Sidekick tab is there');
      await page.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
      check(await page.locator('.sk-chip').count() === 15, 'its panel shows the 15 task types, styled from its own index.css');
      const chipColor = await page.locator('.sk-chip').first().evaluate((el) => getComputedStyle(el).borderStyle);
      check(chipColor === 'dashed', "the plugin's style sheet is applied");
      await page.evaluate(() => {
        const pm = document.querySelector('.ProseMirror');
        pm.focus();
        const el = pm.querySelectorAll('.dialogue')[0];
        const r = document.createRange();
        r.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
      });
      await page.waitForTimeout(200);
      await page.locator('.sk-chip', { hasText: 'To Do' }).click();
      await page.locator('.sk-card').first().waitFor({ timeout: 5000 });
      check(await page.locator('.sk-card .sk-excerpt .dialogue').count() === 1, 'filing a selection works, with its formatting (shared React, TipTap and registry)');
      check(await page.evaluate(() => typeof globalThis.__OPENDRAFT_PLUGIN_HOST__?.apiVersion) === 'number', 'core published its plugin host');
      await page.screenshot({ path: path.join(OUT, '1-installed.png') });
      await context.close();
    }

    // 2. Removed: core runs as if it never existed.
    {
      const { context, page } = await open(browser, {});
      check(!(await tabs(page)).some((t) => /sidekick/i.test(t)), 'with the folder removed, there is no Sidekick and the app runs');
      await context.close();
    }

    // 3. A broken plugin and a missing script never stop the app, nor the good plugin.
    {
      const { context, page, logs } = await open(browser, {
        'aa-throws': fakeFolder('aa-throws', wrap('aa-throws', 'throw new Error("plugin bug");')),
        'ab-missing-global': fakeFolder('ab-missing-global', wrap('ab-missing-global', '__ODP_not_a_shared_module.nope();')),
        'ac-no-script': fakeFolder('ac-no-script', null),
        'od-sidekick': sidekickFolder(),
      });
      check(await fatal(page) === 0, 'no "failed to start" screen with broken plugins installed');
      check((await tabs(page)).some((t) => /sidekick/i.test(t)), 'the Sidekick still loads beside them');
      check(logs.some((l) => l.includes('aa-throws failed to start')) && logs.some((l) => l.includes('ab-missing-global failed to start')), 'each broken plugin is logged by id');
      check(logs.some((l) => /could not load .*ac-no-script/.test(l)), 'a plugin whose script is missing is logged and skipped');
      await context.close();
    }

    // 4. A plugin for a newer plugin API is not run.
    {
      const { context, page, logs } = await open(browser, { 'zz-future': fakeFolder('zz-future', wrap('zz-future', 'window.__ranFuture = true;'), 99) });
      check(!(await page.evaluate(() => window.__ranFuture === true)) && logs.some((l) => l.includes('zz-future needs plugin API 99')), 'a plugin needing a newer plugin API is skipped');
      await context.close();
    }
    console.log(`\nAll ${step} checks passed. Screenshots: ${path.relative(ROOT, OUT)}/`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
