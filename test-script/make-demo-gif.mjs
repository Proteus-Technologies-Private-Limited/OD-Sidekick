#!/usr/bin/env node
/**
 * Records a short tour of OD Sidekick as an animated GIF, for the README /
 * GitHub page. It drives the real web app in Google Chrome exactly as
 * e2e-putback.mjs does (no server: ./dist is served through request
 * interception), takes a screenshot at each beat, overlays a caption and a
 * moving "drag ghost", and joins the frames with ffmpeg.
 *
 *   npm run build && node test-script/make-demo-gif.mjs [--headed] [--out docs/media/sidekick-demo.gif]
 *
 * Frames and the intermediate list go to test-script/output/demo/ (gitignored).
 * Needs Chrome and ffmpeg on the machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(ROOT, 'test-script', 'output', 'demo');
const FRAMES = path.join(WORK, 'frames');
const argOut = process.argv.indexOf('--out');
const OUT = path.resolve(ROOT, argOut > 0 ? process.argv[argOut + 1] : 'docs/media/sidekick-demo.gif');
const ORIGIN = 'http://sidekick.localhost';
const HEADED = process.argv.includes('--headed');
const WIDTH = 1180;
const HEIGHT = 760;
const GIF_WIDTH = 1180;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain', '.dic': 'text/plain', '.aff': 'text/plain' };
const SCRIPT = '.page .ProseMirror';

const log = (message) => console.log(`  ${message}`);

async function serve(context) {
  await context.addInitScript(() => localStorage.setItem('opendraft:addons:preference:od-sidekick', 'true'));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"no backend"}' });
    }
    let file = path.join(DIST, decodeURIComponent(url.pathname));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file) });
  });
}

// ---- frames ---------------------------------------------------------------

const frames = [];
let page;

/** Take a screenshot that will be shown for `ms` milliseconds. */
async function snap(ms) {
  const file = path.join(FRAMES, `${String(frames.length).padStart(4, '0')}.png`);
  await page.screenshot({ path: file });
  frames.push({ file, ms });
}

/** The caption bar shown over the bottom of the page. */
async function caption(title, detail = '', at = 'top') {
  await page.evaluate(({ title, detail, at }) => {
    let bar = document.getElementById('demo-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-caption';
      bar.style.cssText = 'position:fixed;left:0;right:0;z-index:2147483647;padding:14px 28px;background:#141821;border-bottom:2px solid #2f6fed;color:#fff;font:600 21px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;display:flex;gap:14px;align-items:baseline;pointer-events:none;';
      document.body.append(bar);
    }
    bar.style.top = at === 'top' ? '0' : '';
    bar.style.bottom = at === 'top' ? '' : '0';
    bar.style.borderBottom = at === 'top' ? '2px solid #2f6fed' : 'none';
    bar.style.borderTop = at === 'top' ? 'none' : '2px solid #2f6fed';
    bar.replaceChildren();
    const strong = document.createElement('span');
    strong.textContent = title;
    bar.append(strong);
    if (detail) {
      const rest = document.createElement('span');
      rest.textContent = detail;
      rest.style.cssText = 'font-weight:400;opacity:.78;font-size:18px';
      bar.append(rest);
    }
  }, { title, detail, at });
}

/** A "drag preview" that follows a path from one point to another, ending on the drop. */
async function ghostDrag({ from, to, label, steps = 9 }) {
  await page.evaluate(({ from, label }) => {
    const ghost = document.createElement('div');
    ghost.id = 'demo-ghost';
    ghost.textContent = label;
    ghost.style.cssText = `position:fixed;z-index:2147483646;left:${from.x}px;top:${from.y}px;max-width:300px;padding:8px 12px;border-radius:6px;background:#fff;color:#111;border:2px solid #2f6fed;box-shadow:0 8px 24px rgba(0,0,0,.28);font:14px/1.3 "Courier Prime",Courier,monospace;opacity:.95;pointer-events:none;transform:translate(-20px,-14px) rotate(-1.5deg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
    document.body.append(ghost);
  }, { from, label });
  await snap(350);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const eased = 1 - (1 - t) ** 2;
    await page.evaluate(({ x, y }) => {
      const ghost = document.getElementById('demo-ghost');
      if (ghost) { ghost.style.left = `${x}px`; ghost.style.top = `${y}px`; }
    }, { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased });
    await snap(i === steps ? 450 : 90);
  }
}

const removeGhost = () => page.evaluate(() => document.getElementById('demo-ghost')?.remove());

// ---- page helpers (same ideas as e2e-putback.mjs) ---------------------------

async function selectCueAndDialogue(nth) {
  return page.evaluate(({ SCRIPT, nth }) => {
    const dialogue = document.querySelectorAll(`${SCRIPT} .dialogue`)[nth];
    const cue = dialogue?.previousElementSibling;
    if (!dialogue || !cue) throw new Error('no cue + dialogue pair in the script');
    document.querySelector(SCRIPT).focus();
    const range = document.createRange();
    range.setStartBefore(cue.firstChild ?? cue);
    range.setEndAfter(dialogue.lastChild ?? dialogue);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return { cue: cue.textContent, dialogue: dialogue.textContent };
  }, { SCRIPT, nth });
}

async function selectInExcerpt(card, selector) {
  await card.locator('.sk-excerpt .ProseMirror').evaluate((root, selector) => {
    const element = root.querySelector(selector);
    const range = document.createRange();
    range.selectNodeContents(element);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }, selector);
}

/** Dispatch the drag events (browsers under automation do not start a native drag from synthetic input). */
async function dropOnScript(sourceSelector, targetSelector, nth) {
  const result = await page.evaluate(async ({ sourceSelector, targetSelector, nth, SCRIPT }) => {
    const source = document.querySelector(sourceSelector);
    const target = document.querySelectorAll(`${SCRIPT} ${targetSelector}`)[nth];
    if (!source || !target) return { error: `no ${sourceSelector} or ${targetSelector} #${nth}` };
    const box = target.getBoundingClientRect();
    const at = { clientX: box.left + Math.min(box.width / 2, 120), clientY: box.top + box.height / 2 };
    const dataTransfer = new DataTransfer();
    const fire = (el, type, extra = {}) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer, ...extra });
      el.dispatchEvent(event);
    };
    fire(source, 'dragstart');
    fire(target, 'dragenter', at);
    fire(target, 'dragover', at);
    fire(target, 'drop', at);
    fire(source, 'dragend');
    await new Promise((resolve) => setTimeout(resolve, 150));
    return {};
  }, { sourceSelector, targetSelector, nth, SCRIPT });
  if (result.error) throw new Error(result.error);
}

const cardFor = (label) => page.locator('.sk-group').filter({ has: page.getByRole('button', { name: new RegExp(`^${label} .*task`) }) }).locator('.sk-card');
const centreOf = async (locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Highlight the script element a drop is about to land on. */
const markTarget = (nth, on) => page.evaluate(({ SCRIPT, nth, on }) => {
  const el = document.querySelectorAll(`${SCRIPT} .action`)[nth];
  if (el) el.style.boxShadow = on ? '0 -3px 0 0 #2f6fed' : '';
}, { SCRIPT, nth, on });

// ---- the tour ----------------------------------------------------------------

async function tour() {
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('.welcome-choice-sample').click({ timeout: 30_000 });
  await page.locator(`${SCRIPT} .dialogue`).first().waitFor({ timeout: 30_000 });
  await page.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
  await page.locator('.sk-panel').waitFor();
  await page.waitForTimeout(500);

  // 0. Intro
  await caption('OD Sidekick', 'to-dos and kept excerpts, stored inside your script');
  await snap(1800);

  // 1. File part of the script under a task type.
  log('1: file an excerpt');
  const { cue, dialogue } = await selectCueAndDialogue(0);
  await page.waitForTimeout(250);
  await caption('1 · Select part of the script', 'elements and formatting are kept');
  await snap(1800);
  await page.locator('.sk-chip', { hasText: /^Alternate Version$/ }).click();
  const card = cardFor('Alternate Version');
  await card.waitFor();
  await page.waitForTimeout(300);
  await caption('…and file it under a task type', 'here: Alternate Version');
  await snap(2200);

  // 2. The clear setting.
  log('2: the clear setting');
  await page.getByRole('button', { name: 'Task types' }).click();
  await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
  const row = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit Alternate Version behavior' }) });
  await row.scrollIntoViewIfNeeded();
  await caption('2 · Each task type can clear what you put back', 'Task types → Edit → After putting it back in the script');
  await snap(2200);
  await row.getByLabel('After putting it back in the script').selectOption('clear');
  await page.waitForTimeout(200);
  await caption('2 · Set to “Clear it from the Sidekick”', 'off by default — nothing is removed unless you choose it');
  await snap(2000);
  await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
  await page.getByRole('button', { name: 'Task types' }).click();
  await card.waitFor();
  await page.waitForTimeout(300);

  // 3. Select part of a task and drag just that part back.
  log('3: drag a part');
  await selectInExcerpt(card, '.dialogue');
  await card.getByRole('button', { name: 'Insert selection' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);
  await caption('3 · Select just part of a task’s content', 'then drag it — or tap “Insert selection”');
  await snap(2400);

  const part = await centreOf(card.locator('.sk-excerpt .dialogue'));
  const target = await page.locator(`${SCRIPT} .action`).nth(1).boundingBox();
  if (!target) throw new Error('no action line to drop on');
  await caption('3 · Drag it into the script', 'a whole element dropped between lines stays an element');
  await markTarget(1, true);
  await ghostDrag({ from: part, to: { x: target.x + 160, y: target.y + target.height / 2 }, label: dialogue.trim().slice(0, 40) });
  await removeGhost();
  await markTarget(1, false);
  await dropOnScript('.sk-card .sk-excerpt .ProseMirror', '.action', 1);
  await page.waitForTimeout(300);
  await caption('The part is in the script', 'and — since this type clears — gone from the task. The rest stays.');
  await snap(3200);

  // 4. Drag the whole task by its handle.
  log('4: drag a whole task');
  const grip = await centreOf(card.locator('.sk-grip'));
  const target2 = await page.locator(`${SCRIPT} .action`).nth(1).boundingBox();
  if (!target2) throw new Error('no action line to drop on');
  await caption('4 · Or drag a whole task by its handle');
  await snap(1500);
  await markTarget(1, true);
  await ghostDrag({ from: grip, to: { x: target2.x + 160, y: target2.y + target2.height / 2 }, label: cue.trim().slice(0, 40) });
  await removeGhost();
  await markTarget(1, false);
  await dropOnScript('.sk-card .sk-grip', '.action', 1);
  await page.waitForFunction(() => document.querySelectorAll('.sk-card').length === 0, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await caption('Everything is back — the emptied task is removed', 'Insert and Undo are still on hand for taps');
  await snap(3000);

  // 5. Full screen editing.
  log('5: full screen');
  await page.locator('#sk-filter').selectOption('all');
  await selectCueAndDialogue(1);
  await page.waitForTimeout(250);
  await page.locator('.sk-chip', { hasText: /^Reference$/ }).click();
  const reference = cardFor('Reference');
  await reference.waitFor();
  await page.waitForTimeout(300);
  await caption('5 · Open any task full screen', 'to read it at script size — and change it');
  await snap(1800);
  await reference.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.ProseMirror .dialogue').waitFor();
  await page.waitForTimeout(400);
  await caption('5 · Full screen, at script size', 'a clean page to read and rework the content', 'bottom');
  await snap(1800);
  await dialog.locator('.ProseMirror .dialogue').click();
  await page.keyboard.press('End');
  await caption('Edit in place', 'type, Enter for a new line, bold / italic / underline, element type, undo', 'bottom');
  const typed = ' — and a new line of my own.';
  for (let i = 0; i < typed.length; i += 7) {
    await page.keyboard.type(typed.slice(i, i + 7), { delay: 12 });
    await snap(110);
  }
  await page.keyboard.press('Shift+Home');
  await snap(700);
  await dialog.getByRole('button', { name: 'Bold' }).click();
  await snap(1800);
  await dialog.getByRole('status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5000 });
  await caption('Saved as you type', 'Esc or Done closes it', 'bottom');
  await snap(1600);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  await caption('The task now holds your edit', 'ready to drag back into the script');
  await snap(2600);

  await caption('OD Sidekick', 'drag back · clear or keep per task type · partial drags · full-screen editing');
  await snap(2600);
}

function assemble() {
  const list = path.join(WORK, 'frames.txt');
  const lines = [];
  for (const f of frames) lines.push(`file '${f.file}'`, `duration ${(f.ms / 1000).toFixed(3)}`);
  // The concat demuxer needs the last file repeated for its duration to count.
  lines.push(`file '${frames[frames.length - 1].file}'`);
  fs.writeFileSync(list, lines.join('\n') + '\n');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const filter = `fps=12,scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  const run = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', filter, '-loop', '0', OUT], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr || run.error}`);
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('No dist/: run npm run build first.');
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
    await serve(context);
    page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error' || /\[sidekick\]/.test(msg.text())) log(`[browser ${msg.type()}] ${msg.text()}`); });
    await tour();
    await context.close();
  } catch (err) {
    // Keep what was captured so far to see where it stopped.
    try { await page?.screenshot({ path: path.join(WORK, 'failure.png') }); } catch { /* the page may be gone */ }
    throw err;
  } finally {
    await browser.close();
  }
  if (errors.some((e) => /sidekick/i.test(e))) throw new Error(`page errors: ${errors.join(' | ')}`);
  assemble();
  const kb = Math.round(fs.statSync(OUT).size / 1024);
  const seconds = frames.reduce((sum, f) => sum + f.ms, 0) / 1000;
  console.log(`\n${frames.length} frames, ${seconds.toFixed(1)}s → ${path.relative(ROOT, OUT)} (${kb} KB)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
