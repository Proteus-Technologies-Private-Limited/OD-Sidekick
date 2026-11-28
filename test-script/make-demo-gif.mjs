#!/usr/bin/env node
/**
 * Records a tour of every OD Sidekick feature as an animated GIF, for the
 * README / GitHub page. It drives the real web app in Google Chrome exactly as
 * e2e.mjs does (no server: ./dist is served through request interception),
 * takes a screenshot at each beat, overlays a caption and a moving "drag
 * ghost", and joins the frames with ffmpeg.
 *
 *   npm run build && node test-script/make-demo-gif.mjs [--headed] [--out docs/media/sidekick-demo.gif]
 *
 * Frames and the intermediate list go to test-script/output/demo/ (gitignored).
 * Needs Chrome and ffmpeg on the machine.
 *
 * Everything on screen is the real UI and the real files it writes. Only the
 * drag itself is staged: browsers under automation will not start a native
 * drag, so the drag events are dispatched (the same handlers run) and a small
 * floating preview is moved across the screen so the gesture can be seen.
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
const GIF_WIDTH = 1060;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain', '.dic': 'text/plain', '.aff': 'text/plain' };
const SCRIPT = '.page .ProseMirror';

const log = (message) => console.log(`  ${message}`);

async function serve(context) {
  await context.addInitScript(() => localStorage.setItem('opendraft:addons:preference:od-sidekick', 'true'));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'data:' || url.protocol === 'about:') return route.continue();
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
async function snap(ms, target = page) {
  ms = ms > 700 ? Math.round(ms * 0.78) : ms; // long holds are trimmed so the tour stays brisk
  const file = path.join(FRAMES, `${String(frames.length).padStart(4, '0')}.png`);
  await target.screenshot({ path: file });
  frames.push({ file, ms });
}

const CAPTION_CSS = `z-index:2147483647;padding:14px 28px;background:#141821;color:#fff;font:600 21px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;gap:14px;align-items:baseline;pointer-events:none;`;

/** The caption bar over the top (or bottom) of the page. */
async function caption(title, detail = '', at = 'top') {
  await page.evaluate(({ title, detail, at, css }) => {
    let bar = document.getElementById('demo-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-caption';
      bar.style.cssText = `position:fixed;left:0;right:0;${css}`;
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
  }, { title, detail, at, css: CAPTION_CSS });
}

/** Outline an element so the eye goes to it; pass null to clear. */
const spotlight = (selector) => page.evaluate((selector) => {
  document.querySelectorAll('[data-demo-spot]').forEach((el) => { el.style.outline = ''; el.style.outlineOffset = ''; el.removeAttribute('data-demo-spot'); });
  const el = selector ? document.querySelector(selector) : null;
  if (el) { el.style.outline = '3px solid #ffb020'; el.style.outlineOffset = '3px'; el.setAttribute('data-demo-spot', '1'); }
}, selector);

// ---- staged drag -------------------------------------------------------------

/** Begin a drag: dragstart on the element (or on the editor's selection) runs the real handlers. */
const dragStart = (sourceSelector) => page.evaluate((sourceSelector) => {
  const sel = getSelection();
  const source = sourceSelector
    ? document.querySelector(sourceSelector)
    : (sel.anchorNode?.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode);
  if (!source) return { error: 'no drag source' };
  const dataTransfer = new DataTransfer();
  window.__demoDrag = { source, dataTransfer };
  source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, composed: true, dataTransfer }));
  return {};
}, sourceSelector).then((r) => { if (r.error) throw new Error(r.error); });

/** Hold the drag over a chip (by label) or over a script element (selector + index). */
const dragOver = (target) => page.evaluate(({ target, SCRIPT }) => {
  const drag = window.__demoDrag;
  const el = target.chip
    ? [...document.querySelectorAll('.sk-chip')].find((c) => c.textContent.includes(target.chip))
    : document.querySelectorAll(`${SCRIPT} ${target.script}`)[target.nth];
  if (!drag || !el) return { error: `no drag or target ${JSON.stringify(target)}` };
  const box = el.getBoundingClientRect();
  const at = { clientX: box.left + Math.min(box.width / 2, 120), clientY: box.top + box.height / 2 };
  drag.target = el;
  drag.at = at;
  for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: drag.dataTransfer, ...at }));
  return {};
}, { target, SCRIPT }).then((r) => { if (r.error) throw new Error(r.error); });

/** Let go. */
const dragDrop = () => page.evaluate(async () => {
  const { source, target, at, dataTransfer } = window.__demoDrag;
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, composed: true, dataTransfer, ...at }));
  source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, composed: true, dataTransfer }));
  window.__demoDrag = null;
  await new Promise((resolve) => setTimeout(resolve, 200));
});

/** The picture of a drag: a small preview that follows a path from one point to another. */
async function ghostMove({ from, to, label, steps = 5 }) {
  await page.evaluate(({ from, label }) => {
    const ghost = document.createElement('div');
    ghost.id = 'demo-ghost';
    ghost.textContent = label;
    ghost.style.cssText = `position:fixed;z-index:2147483646;left:${from.x}px;top:${from.y}px;max-width:300px;padding:8px 12px;border-radius:6px;background:#fff;color:#111;border:2px solid #2f6fed;box-shadow:0 8px 24px rgba(0,0,0,.28);font:14px/1.3 "Courier Prime",Courier,monospace;opacity:.95;pointer-events:none;transform:translate(-20px,-14px) rotate(-1.5deg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
    document.body.append(ghost);
  }, { from, label });
  await snap(300);
  for (let i = 1; i <= steps; i += 1) {
    const eased = 1 - (1 - i / steps) ** 2;
    await page.evaluate(({ x, y }) => {
      const ghost = document.getElementById('demo-ghost');
      if (ghost) { ghost.style.left = `${x}px`; ghost.style.top = `${y}px`; }
    }, { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased });
    if (i < steps) await snap(80);
  }
}

const removeGhost = () => page.evaluate(() => document.getElementById('demo-ghost')?.remove());

/** A complete staged drag: pick up, move, hold over the target (lit), snap, drop. */
async function drag({ source, from, target, to, label, hold = 1000 }) {
  await dragStart(source);
  await ghostMove({ from, to, label });
  await dragOver(target);
  await page.waitForTimeout(120);
  await snap(hold);
  await removeGhost();
  await dragDrop();
  await page.waitForTimeout(250);
}

// ---- page helpers --------------------------------------------------------------

const centreOf = async (locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Select the whole text of the nth `selector` element in the script; returns its text and where it is. */
async function selectScript(selector, nth = 0, { cue = false } = {}) {
  return page.evaluate(({ SCRIPT, selector, nth, cue }) => {
    const el = document.querySelectorAll(`${SCRIPT} ${selector}`)[nth];
    if (!el) throw new Error(`no ${selector} #${nth} in the script`);
    document.querySelector(SCRIPT).focus();
    const range = document.createRange();
    if (cue && el.previousElementSibling) {
      range.setStartBefore(el.previousElementSibling.firstChild ?? el.previousElementSibling);
      range.setEndAfter(el.lastChild ?? el);
    } else {
      range.selectNodeContents(el);
    }
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    const r = range.getBoundingClientRect();
    return { text: el.textContent, cue: el.previousElementSibling?.textContent ?? '', x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
  }, { SCRIPT, selector, nth, cue });
}

async function selectInExcerpt(card, selector) {
  await card.locator('.sk-excerpt .ProseMirror').evaluate((root, selector) => {
    const range = document.createRange();
    range.selectNodeContents(root.querySelector(selector));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }, selector);
}

const cardFor = (label) => page.locator('.sk-group').filter({ has: page.getByRole('button', { name: new RegExp(`^${label} .*task`) }) }).locator('.sk-card');
const reveal = (locator) => locator.scrollIntoViewIfNeeded();
/** Scroll the panel so a whole task card is in view, near the top. */
const showCard = (card) => card.evaluate((el) => {
  const scroller = el.closest('.sk-panel__scroll');
  if (scroller) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 56;
});
const scrollPanel = (top) => page.locator('.sk-panel__scroll').evaluate((el, top) => { el.scrollTop = top; }, top);
/** Wait for toasts and the undo banner to go, so they do not sit in later frames. */
async function settle() {
  const gone = page.getByText(/^(Filed under|Put in the script|Task deleted|Inserted|Copied)/);
  for (let i = 0; i < 60 && await gone.count() > 0; i += 1) await page.waitForTimeout(250);
}
const chipButton = (label) => page.locator('.sk-chip', { hasText: new RegExp(`^${label}$`) });
const setFilter = (value) => page.locator('#sk-filter').selectOption(value);

/** Remove every task, off camera. */
async function clearPanel() {
  await setFilter('all');
  for (let i = 0; i < 40 && await page.locator('.sk-card').count() > 0; i += 1) {
    await page.locator('.sk-card').first().getByRole('button', { name: /^Delete/ }).click();
    await page.waitForTimeout(120);
  }
  await page.locator('#sk-search').fill('');
}

/** File a selection under a type, off camera. */
async function fileQuick(selector, nth, label, options) {
  await selectScript(selector, nth, options);
  await page.waitForTimeout(150);
  await chipButton(label).click();
  await page.waitForTimeout(250);
}

/**
 * Open a menu path. Moves across to the sub-menu before going down it, so the
 * pointer does not slide over a neighbouring item and close it. Calls
 * `onOpen` while the last level is showing (for a screenshot), then clicks.
 */
async function menu(labels, { onOpen, click = true } = {}) {
  await page.locator('.menu-item', { hasText: labels[0] }).first().click();
  let parent = null;
  for (const label of labels.slice(1)) {
    const last = label === labels[labels.length - 1];
    const item = page.locator(last ? '.menu-dropdown-item' : '.menu-dropdown-item.has-children', { hasText: label }).last();
    if (parent) await page.mouse.move(parent.right + 24, parent.y);
    await item.hover();
    if (!last) {
      const box = await item.boundingBox();
      parent = box && { right: box.x + box.width, y: box.y + box.height / 2 };
    }
  }
  await page.waitForTimeout(200);
  if (onOpen) await onOpen();
  if (click) await page.locator('.menu-dropdown-item', { hasText: labels[labels.length - 1] }).last().click();
}

// ---- stage pages (title cards, phone) -------------------------------------------------

async function showStage(stage, html, ms) {
  await stage.setContent(`<!doctype html><meta charset="utf-8"><body style="margin:0;background:#141821;color:#fff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;overflow:hidden">${html}</body>`);
  await snap(ms, stage);
}

const titleCard = (title, lines, foot = '') => `
  <div style="height:${HEIGHT}px;display:flex;flex-direction:column;justify-content:center;padding:0 110px;box-sizing:border-box">
    <div style="font-size:64px;font-weight:700;letter-spacing:-1px">${title}</div>
    <div style="margin-top:14px;font-size:26px;color:#9fb3d9">${lines[0]}</div>
    ${lines.length > 1 ? `<ul style="margin:34px 0 0;padding:0;list-style:none;display:grid;grid-template-columns:1fr 1fr;gap:12px 40px;font-size:22px;color:#e6ecf8">${lines.slice(1).map((l) => `<li style="display:flex;gap:12px"><span style="color:#2f6fed">●</span><span>${l}</span></li>`).join('')}</ul>` : ''}
    ${foot ? `<div style="margin-top:44px;font-size:19px;color:#8a97b3">${foot}</div>` : ''}
  </div>`;

const phoneCard = (title, detail, pngBase64) => `
  <div style="position:fixed;left:0;right:0;top:0;border-bottom:2px solid #2f6fed;${CAPTION_CSS}position:fixed"><span>${title}</span><span style="font-weight:400;opacity:.78;font-size:18px">${detail}</span></div>
  <div style="height:${HEIGHT}px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:18px;box-sizing:border-box">
    <img alt="" src="data:image/png;base64,${pngBase64}" style="height:${HEIGHT - 84}px;border-radius:22px;box-shadow:0 12px 40px rgba(0,0,0,.5);border:1px solid #2b3345">
  </div>`;

/** A file's real text shown over the page, so the export can be seen without leaving the tour. */
async function showFile(name, text, { lines = 24 } = {}) {
  await page.evaluate(({ name, text }) => {
    const box = document.createElement('div');
    box.id = 'demo-file';
    box.style.cssText = 'position:fixed;z-index:2147483645;left:150px;right:150px;top:84px;bottom:84px;background:#0f131b;border:1px solid #2f6fed;border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,.6);display:flex;flex-direction:column;overflow:hidden';
    const head = document.createElement('div');
    head.textContent = name;
    head.style.cssText = 'padding:10px 18px;background:#1b2230;color:#9fb3d9;font:600 15px -apple-system,Segoe UI,sans-serif';
    const pre = document.createElement('pre');
    pre.textContent = text;
    pre.style.cssText = 'margin:0;padding:16px 22px;color:#e6ecf8;font:15px/1.5 ui-monospace,Menlo,Consolas,monospace;overflow:hidden;white-space:pre-wrap';
    box.append(head, pre);
    document.body.append(box);
  }, { name, text: text.split('\n').slice(0, lines).join('\n') });
}
const hideFile = () => page.evaluate(() => document.getElementById('demo-file')?.remove());

// ---- the tour --------------------------------------------------------------------------

let browser;
let desktop;
let stage;
const downloads = [];

async function openScript(target) {
  await target.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await target.locator('.welcome-choice-sample').click({ timeout: 30_000 });
  await target.locator(`${SCRIPT} .dialogue`).first().waitFor({ timeout: 30_000 });
}

async function tour() {
  await openScript(page);
  await page.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
  await page.locator('.sk-panel').waitFor();
  // Something to show formatting with.
  await page.evaluate((SCRIPT) => {
    const editor = document.querySelector(SCRIPT).editor;
    const from = editor.view.posAtDOM(editor.view.dom.querySelector('.dialogue'), 0);
    editor.chain().setTextSelection({ from, to: from + 4 }).setMark('bold').run();
  }, SCRIPT);
  await page.waitForTimeout(500);

  // ── Intro ──
  await showStage(stage, titleCard('OD Sidekick', ['To-dos and things held for later, kept inside your script.'], 'An OpenDraft add-on — a tour of every feature'), 2400);

  // ── 1. The task types ──
  log('1: task types');
  await caption('1 · Fifteen task types, ready to use', 'to track: open → in progress → done  ·  keep for later: store content to put back');
  await spotlight('.sk-panel .sk-chip');
  await page.evaluate(() => { const c = document.querySelector('.sk-chip'); const wrap = c?.parentElement; if (wrap) { wrap.style.outline = '3px solid #ffb020'; wrap.style.outlineOffset = '4px'; wrap.setAttribute('data-demo-spot', '1'); } });
  await snap(2600);
  await spotlight(null);

  // ── 2. File by dragging ──
  log('2: file by drag');
  const line = await selectScript('.dialogue', 0);
  await page.waitForTimeout(250);
  await caption('2 · Select text in the script and drag it onto a type', 'elements and formatting are kept');
  await snap(1500);
  const chip = await centreOf(chipButton('Polish Dialogue'));
  await drag({ from: { x: line.x, y: line.y }, target: { chip: 'Polish Dialogue' }, to: chip, label: line.text.trim().slice(0, 40), hold: 1300 });
  const polish = cardFor('Polish Dialogue');
  await polish.waitFor();
  await showCard(polish);
  await caption('A task keeps the formatted excerpt, its scene and a status', 'the script itself is untouched — a drop copies');
  await snap(2400);

  // ── 3. The task card ──
  log('3: the task card');
  await polish.getByRole('button', { name: 'Add note' }).click();
  await polish.locator('textarea').fill('Less on the nose — let the silence do the work.');
  await polish.locator('textarea').blur();
  await showCard(polish);
  await caption('3 · Add a note, rename it, move it through its status', 'Open → In progress → Done');
  await snap(2000);
  await polish.locator('select').first().selectOption('in-progress');
  await snap(1500);
  await setFilter('all');
  await polish.getByRole('checkbox').check();
  await page.waitForTimeout(200);
  await caption('Tick it off when it is done', 'the panel and the status bar keep the count');
  await snap(1700);
  await setFilter('closed');
  await caption('Filter by Pending, Done or All — or search', 'here: Done');
  await snap(1500);
  await setFilter('pending');
  await snap(900);
  await setFilter('all');

  // ── 4. Tap to file; keep types and moving text ──
  log('4: tap, move, go to, insert');
  await selectScript('.action', 1);
  await page.waitForTimeout(250);
  await caption('4 · Or just tap a type — Hold for Later moves the text out', 'handy for cuts you might want back');
  await snap(1500);
  const scriptBefore = await page.locator(SCRIPT).first().evaluate((el) => el.textContent);
  await chipButton('Hold for Later').click();
  const hold = cardFor('Hold for Later');
  await hold.waitFor();
  await page.waitForTimeout(350);
  await showCard(hold);
  const gone = (await page.locator(SCRIPT).first().evaluate((el) => el.textContent)).length < scriptBefore.length;
  if (!gone) throw new Error('Hold for Later did not move the text out of the script');
  await caption('The text has left the script — it is safe in the Sidekick', 'with its formatting, scene and place');
  await snap(2200);
  await hold.getByRole('button', { name: 'Go to', exact: true }).click();
  await page.waitForTimeout(300);
  await caption('Go to returns the caret to where it was', 'for copied text it selects the whole passage instead');
  await snap(2000);
  await hold.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.waitForTimeout(350);
  await caption('Insert puts it back in place, formatting and all', 'and marks the task Used');
  await snap(2400);

  // ── 5. Menu and shortcut; cursor-only task ──
  log('5: menu, shortcut, cursor only');
  await caption('5 · Tools → Sidekick, or a shortcut', '⌥⌘T = To Do  ·  ⌥⌘K = Hold for Later', 'bottom');
  await menu(['Tools', 'Sidekick', 'Add Task To'], { click: false, onOpen: () => snap(2800) });
  await page.keyboard.press('Escape');
  await page.mouse.click(40, 700);
  await page.locator(`${SCRIPT} .action`).nth(2).click({ position: { x: 90, y: 8 } });
  await page.waitForTimeout(200);
  await caption('To Do can pin just the caret — no selection needed', 'press ⌥⌘T where you are');
  await snap(1400);
  await page.keyboard.press('Meta+Alt+t');
  await page.waitForTimeout(500);
  const todo = cardFor('To Do');
  await todo.waitFor();
  await showCard(todo);
  await caption('Filed under To Do — Go to returns to that spot', 'a toast confirms what was filed');
  await snap(2400);

  // ── 6. Standalone notes, rename, search ──
  log('6: standalone note, rename, search');
  await settle();
  await page.locator(`${SCRIPT} .action`).nth(0).click({ position: { x: 60, y: 8 } });
  await chipButton('Idea Bank').click();
  const idea = cardFor('Idea Bank');
  await idea.waitFor();
  await showCard(idea);
  await caption('6 · Idea Bank holds standalone notes — no script link', 'click a subject to rename any task');
  await snap(1500);
  const subject = idea.locator('.sk-subject');
  await subject.click();
  await subject.fill('Open on the phone buzzing face-down');
  await subject.press('Enter');
  await page.waitForTimeout(250);
  await snap(1500);
  await page.locator('#sk-search').fill('phone');
  await page.waitForTimeout(300);
  await caption('Search across subjects, notes and content', 'here: “phone”');
  await snap(1800);
  await page.locator('#sk-search').fill('');

  // ── 7. Task types: behaviour and your own types ──
  log('7: task types');
  await settle();
  await page.getByRole('button', { name: 'Task types' }).click();
  await page.getByRole('button', { name: 'Edit Hold for Later behavior' }).click();
  const holdRow = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit Hold for Later behavior' }) });
  await reveal(holdRow);
  await caption('7 · Each type can behave differently', 'copy or move the text · selection required / optional / none · clear after putting back');
  await snap(3000);
  await page.getByRole('button', { name: 'Edit Hold for Later behavior' }).click();
  const newName = page.getByPlaceholder('New type');
  await reveal(newName);
  await newName.fill('Continuity Question');
  await page.locator('.sk-swatch').nth(4).click();
  await caption('Add your own types', 'a name, a kind (track or keep), a colour, and its own behaviour');
  await snap(2400);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Task types' }).click();
  await page.locator('.sk-panel__scroll').evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(250);
  await caption('The new type is a chip like any other', 'ready to file under');
  await snap(2000);

  // ── 8. Dragging content back ──
  log('8: drag back');
  await clearPanel();
  await settle();
  await page.getByRole('button', { name: 'Task types' }).click();
  await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
  const altRow = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit Alternate Version behavior' }) });
  await reveal(altRow);
  await caption('8 · Put content back: choose what happens to the Sidekick copy', 'Task types → Edit → After putting it back in the script');
  await snap(1800);
  await altRow.getByLabel('After putting it back in the script').selectOption('clear');
  await caption('Alternate Version: “Clear it from the Sidekick”', 'off by default for every type — nothing is removed unless you choose');
  await snap(2200);
  await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
  await page.getByRole('button', { name: 'Task types' }).click();
  await page.locator('.sk-panel__scroll').evaluate((el) => { el.scrollTop = 0; });
  const pair = await selectScript('.dialogue', 0, { cue: true });
  await page.waitForTimeout(250);
  await chipButton('Alternate Version').click();
  const alt = cardFor('Alternate Version');
  await alt.waitFor();
  await showCard(alt);
  await page.waitForTimeout(300);
  await selectInExcerpt(alt, '.dialogue');
  await alt.getByRole('button', { name: 'Insert selection' }).waitFor({ timeout: 5000 });
  await caption('Select just part of a task’s content, then drag it back', 'or tap “Insert selection” — no dragging needed');
  await snap(2200);
  await showCard(alt);
  const part = await centreOf(alt.locator('.sk-excerpt .dialogue'));
  const t1 = await page.locator(`${SCRIPT} .action`).nth(1).boundingBox();
  if (!t1) throw new Error('no action line to drop on');
  await caption('Drop it between lines — an element stays an element', 'a part of a line goes into the line');
  await drag({ source: '.sk-card .sk-excerpt .ProseMirror', from: part, target: { script: '.action', nth: 1 }, to: { x: t1.x + 160, y: t1.y + t1.height / 2 }, label: pair.text.trim().slice(0, 40), hold: 1000 });
  await caption('In the script — and gone from the task, as this type clears', 'the rest of the task stays');
  await snap(2600);
  await settle();
  await showCard(alt);
  const grip = await centreOf(alt.locator('.sk-grip'));
  const t2 = await page.locator(`${SCRIPT} .action`).nth(1).boundingBox();
  if (!t2) throw new Error('no action line to drop on');
  await caption('Or drag a whole task by its handle');
  await snap(1200);
  await drag({ source: '.sk-card .sk-grip', from: grip, target: { script: '.action', nth: 1 }, to: { x: t2.x + 160, y: t2.y + t2.height / 2 }, label: pair.cue.trim().slice(0, 40), hold: 900 });
  await page.waitForFunction(() => document.querySelectorAll('.sk-card').length === 0, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await caption('Everything is back — the emptied task is removed', 'Undo is one tap away');
  await snap(2600);

  // ── 9. Full screen ──
  log('9: full screen');
  await settle();
  await setFilter('all');
  await fileQuick('.dialogue', 1, 'Reference', { cue: true });
  const reference = cardFor('Reference');
  await reference.waitFor();
  await showCard(reference);
  await caption('9 · Open any task full screen', 'to read it at script size — and change it');
  await snap(1700);
  await reference.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.ProseMirror .dialogue').waitFor();
  await page.waitForTimeout(400);
  await caption('A clean page at script size', 'type, Enter for a new line, bold / italic / underline, element type, undo / redo', 'bottom');
  await snap(1700);
  await dialog.locator('.ProseMirror .dialogue').click();
  await page.keyboard.press('End');
  const typed = ' — and a new line of my own.';
  for (let i = 0; i < typed.length; i += 7) {
    await page.keyboard.type(typed.slice(i, i + 7), { delay: 12 });
    await snap(110);
  }
  await page.keyboard.press('Shift+Home');
  await snap(600);
  await dialog.getByRole('button', { name: 'Bold' }).click();
  await snap(1500);
  await dialog.getByRole('status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5000 });
  await caption('Saved as you type', 'Esc or Done closes it', 'bottom');
  await snap(1400);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  await caption('The task now holds your edit', 'ready to drag back into the script');
  await snap(1800);

  // ── 10. Status bar, report, export ──
  log('10: status bar, report, export');
  await settle();
  await clearPanel();
  await settle();
  await fileQuick('.dialogue', 0, 'To Do');
  await fileQuick('.dialogue', 1, 'Polish Dialogue');
  await fileQuick('.action', 0, 'Open Question');
  await fileQuick('.action', 2, 'Reference');
  await fileQuick('.dialogue', 2, 'Alternate Version');
  await cardFor('Polish Dialogue').locator('select').first().selectOption('in-progress');
  await cardFor('Open Question').getByRole('checkbox').check();
  await cardFor('To Do').locator('.sk-subject').fill('Check the coffee shop timeline');
  await cardFor('To Do').locator('.sk-subject').press('Enter');
  await scrollPanel(250);
  await page.waitForTimeout(400);
  await caption('10 · The count follows you', 'the status bar shows what is still pending, wherever you are in the script');
  await spotlight('.sk-status');
  await snap(2400);
  await spotlight(null);

  await caption('Tools → Analytics → Reports', 'a “Sidekick tasks” report is among them', 'bottom');
  await menu(['Tools', 'Analytics', 'Reports…'], { click: false, onOpen: () => snap(1500) });
  await caption('The Sidekick tasks report', 'every task in a table — export it as CSV or PDF');
  await page.locator('.menu-dropdown-item', { hasText: 'Reports…' }).last().click();
  await page.getByText('Sidekick tasks', { exact: true }).first().waitFor({ timeout: 10_000 });
  await page.getByText('Sidekick tasks', { exact: true }).first().click();
  await page.waitForTimeout(600);
  await snap(3200);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.waitForTimeout(300);

  await caption('File → Export → Sidekick Tasks (.md)', 'a Markdown checklist that reads well anywhere', 'bottom');
  let markdown = '';
  await menu(['File', 'Export', 'Sidekick Tasks'], {
    click: false,
    onOpen: () => snap(1500),
  });
  const [mdDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    page.locator('.menu-dropdown-item', { hasText: 'Sidekick Tasks' }).last().click(),
  ]);
  const mdPath = path.join(WORK, 'sidekick-tasks.md');
  await mdDownload.saveAs(mdPath);
  markdown = fs.readFileSync(mdPath, 'utf8');
  downloads.push(mdPath);
  await page.waitForTimeout(400);
  await caption('The exported file, as written', 'real output from this script', 'top');
  await showFile('Untitled Screenplay — Sidekick.md', markdown, { lines: 26 });
  await snap(4200);
  await hideFile();

  // ── 11. The tasks live in the script ──
  log('11: round trip');
  await caption('11 · The tasks live inside the script', 'File → Export → Fountain …', 'bottom');
  let fountainPath = '';
  await menu(['File', 'Export', 'Fountain'], { click: false, onOpen: () => snap(1300) });
  const [fDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    page.locator('.menu-dropdown-item', { hasText: 'Fountain (.fountain)' }).last().click(),
  ]);
  fountainPath = path.join(WORK, 'round-trip.fountain');
  await fDownload.saveAs(fountainPath);
  const fountain = fs.readFileSync(fountainPath, 'utf8');
  if (!fountain.includes('"od-sidekick"')) throw new Error('the Fountain export has no Sidekick data');
  await page.waitForTimeout(300);
  await caption('The tasks ride along in the exported file', 'FDX, Fountain, .odraft, backups and collaboration carry them too');
  const start = fountain.indexOf('/* OpenDraft plugin data');
  await showFile('round-trip.fountain  (the end of the file)', fountain.slice(start, start + 1800).replace(/\\n/g, '\n'), { lines: 22 });
  await snap(3600);
  await hideFile();

  // …and open that file in a fresh browser, where nothing remembers the tasks.
  const freshContext = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  await serve(freshContext);
  const fresh = await freshContext.newPage();
  await fresh.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await fresh.locator('.welcome-choice-btn').first().waitFor({ timeout: 30_000 });
  const [chooser] = await Promise.all([fresh.waitForEvent('filechooser', { timeout: 15_000 }), fresh.locator('.welcome-choice-btn', { hasText: /import/i }).click()]);
  await chooser.setFiles(fountainPath);
  await fresh.locator(`${SCRIPT} .dialogue`).first().waitFor({ timeout: 30_000 });
  await fresh.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
  await fresh.locator('.sk-card').first().waitFor({ timeout: 10_000 });
  await fresh.locator('#sk-filter').selectOption('all');
  await fresh.locator('.sk-panel__scroll').evaluate((el) => { el.scrollTop = 250; });
  await fresh.waitForTimeout(500);
  const original = page;
  page = fresh;
  await caption('Open the file in a fresh browser — every task is back', 'subjects, notes, statuses and formatted excerpts', 'top');
  await snap(3200);
  page = original;
  await freshContext.close();

  // ── 12. Phone ──
  log('12: phone');
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await serve(phoneContext);
  const small = await phoneContext.newPage();
  await openScript(small);
  await small.evaluate(() => document.dispatchEvent(new CustomEvent('plugin-panel:open', { detail: { panelId: 'od-sidekick-panel' } })));
  await small.locator('.sk-panel').waitFor({ timeout: 10_000 });
  await small.waitForTimeout(400);
  const phoneShot = async () => (await small.screenshot()).toString('base64');
  await showStage(stage, phoneCard('12 · Made for touch too', 'on a phone there is nothing to drag — every type is a big tap target', await phoneShot()), 2400);
  await small.evaluate((SCRIPT) => {
    const editor = document.querySelector(SCRIPT).editor;
    const from = editor.view.posAtDOM(editor.view.dom.querySelector('.dialogue'), 0);
    editor.commands.setTextSelection({ from, to: from + 12 });
  }, SCRIPT);
  await small.locator('.sk-chip', { hasText: 'Polish Dialogue' }).tap();
  await small.locator('.sk-card').first().waitFor();
  await small.waitForTimeout(500);
  await showStage(stage, phoneCard('Select, tap a type, done', 'then Go to closes the panel and highlights the text in the script', await phoneShot()), 2600);
  await small.getByRole('button', { name: 'Go to' }).dispatchEvent('click');
  await small.locator('.sk-panel').waitFor({ state: 'hidden' });
  await small.waitForTimeout(400);
  await showStage(stage, phoneCard('Go to highlights it in the script', 'Insert, Insert selection and Full screen are all taps too', await phoneShot()), 2400);
  await phoneContext.close();

  // ── Outro ──
  await showStage(stage, titleCard('OD Sidekick', [
    'Everything you set aside, kept inside the script.',
    'To-dos that go open → in progress → done',
    'Keep-for-later types that store content to put back',
    'File by drag, tap, menu or ⌥⌘ shortcut',
    'Drag a part or the whole of a task back',
    'Copy or move, and clear-after-putting-back, per type',
    'Full-screen editing of any task',
    'Your own task types, notes, search and filters',
    'Status-bar count, report (CSV / PDF), Markdown export',
    'Saved in the script: Fountain, FDX, .odraft, sync',
  ], 'Off until you turn it on in Settings → Add-ons · web, desktop and mobile'), 5200);
}

function assemble() {
  const list = path.join(WORK, 'frames.txt');
  const lines = [];
  for (const f of frames) lines.push(`file '${f.file}'`, `duration ${(f.ms / 1000).toFixed(3)}`);
  // The concat demuxer needs the last file repeated for its duration to count.
  lines.push(`file '${frames[frames.length - 1].file}'`);
  fs.writeFileSync(list, lines.join('\n') + '\n');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const filter = `fps=10,scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  const run = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', filter, '-loop', '0', OUT], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr || run.error}`);
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('No dist/: run npm run build first.');
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const errors = [];
  try {
    desktop = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, acceptDownloads: true });
    await serve(desktop);
    page = await desktop.newPage();
    stage = await desktop.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error' && !/503/.test(msg.text())) log(`[browser error] ${msg.text()}`); else if (/\[sidekick\]/.test(msg.text())) log(`[browser] ${msg.text()}`); });
    await page.bringToFront();
    await tour();
    await desktop.close();
  } catch (err) {
    // Keep a picture of where it stopped.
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
