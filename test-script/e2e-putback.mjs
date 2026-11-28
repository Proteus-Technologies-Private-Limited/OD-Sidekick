#!/usr/bin/env node
/**
 * End-to-end check of putting Sidekick content back into the script, in the
 * real web app in Google Chrome (same setup as e2e.mjs: no server, ./dist
 * served through request interception, a throwaway profile).
 *
 *   npm run build && node test-script/e2e-putback.mjs [--headed]
 *
 * Checks, in order:
 *   1. a task type has a "clear after putting back" setting;
 *   2. selecting part of a task's content offers "Insert selection";
 *   3. dragging that part into the script puts it there with its formatting
 *      and (type set to clear) leaves the rest in the Sidekick;
 *   4. dragging a whole task by its handle puts all of it in the script and,
 *      for a type that keeps content, leaves the task alone;
 *   5. a type that clears removes a kept task once all of it is back;
 *   6. the Insert selection button;
 *   7. the full-screen view: edit (type, Enter, bold, undo), close, and the
 *      card shows the change.
 *
 * Screenshots go to test-script/output/e2e/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'test-script', 'output', 'e2e');
const ORIGIN = 'http://sidekick.localhost';
const HEADED = process.argv.includes('--headed');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain', '.dic': 'text/plain', '.aff': 'text/plain' };

let step = 0;
function check(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`  ok ${++step} — ${message}`);
}

async function serve(context) {
  // Sidekick is an add-on that is off until the writer turns it on (Settings → Add-ons):
  // remember that choice before the app starts, as core does when they make it.
  await context.addInitScript(() => localStorage.setItem('opendraft:addons:preference:od-sidekick', 'true'));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"no backend in this test"}' });
    }
    let file = path.join(DIST, decodeURIComponent(url.pathname));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file) });
  });
}

/** The script's own editor (the Sidekick's excerpts are small editors too). */
const SCRIPT = '.page .ProseMirror';

async function openSample(page) {
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('.welcome-choice-sample').click({ timeout: 30_000 });
  await page.locator(`${SCRIPT} .dialogue`).first().waitFor({ timeout: 30_000 });
}

/** Select from the start of the element before the nth dialogue (its cue) through the end of the dialogue. */
async function selectCueAndDialogue(page, nth) {
  return page.evaluate(({ SCRIPT, nth }) => {
    const dialogue = document.querySelectorAll(`${SCRIPT} .dialogue`)[nth];
    const cue = dialogue?.previousElementSibling;
    if (!dialogue || !cue) throw new Error('no cue + dialogue pair in the script');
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

/** Select all the text of the first element matching `selector` inside a card's excerpt. */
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

/**
 * Drag from `sourceSelector` (an element inside the Sidekick) onto the script
 * at the vertical middle of the nth element matching `${SCRIPT} ${targetSelector}`.
 * Browsers under automation do not start a native drag from synthetic mouse
 * input, so the drag events are dispatched: dragstart runs the real handlers
 * (ProseMirror's for a selection, the card's for its handle), and the same
 * DataTransfer reaches the script's drop handler.
 */
async function dragToScript(page, sourceSelector, targetSelector, nth) {
  return page.evaluate(async ({ sourceSelector, targetSelector, nth, SCRIPT }) => {
    const source = document.querySelector(sourceSelector);
    const target = document.querySelectorAll(`${SCRIPT} ${targetSelector}`)[nth];
    if (!source || !target) return { error: `no ${sourceSelector} or ${targetSelector} #${nth}` };
    const box = target.getBoundingClientRect();
    const at = { clientX: box.left + Math.min(box.width / 2, 120), clientY: box.top + box.height / 2 };
    const dataTransfer = new DataTransfer();
    const fire = (el, type, extra = {}) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer, ...extra });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire(source, 'dragstart');
    const types = [...dataTransfer.types];
    fire(target, 'dragenter', at);
    const accepted = fire(target, 'dragover', at);
    const dropped = fire(target, 'drop', at);
    fire(source, 'dragend');
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { types, accepted, dropped };
  }, { sourceSelector, targetSelector, nth, SCRIPT });
}

const scriptText = (page) => page.locator(SCRIPT).first().evaluate((el) => el.textContent);
const cardFor = (page, label) => page.locator('.sk-group').filter({ has: page.getByRole('button', { name: new RegExp(`^${label} .*task`) }) }).locator('.sk-card');

async function setClear(page, typeLabel, value) {
  await page.getByRole('button', { name: 'Edit ' + typeLabel + ' behavior' }).click();
  const row = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit ' + typeLabel + ' behavior' }) });
  await row.getByLabel('After putting it back in the script').selectOption(value);
  await page.getByRole('button', { name: 'Edit ' + typeLabel + ' behavior' }).click();
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('No dist/: run npm run build first.');
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await serve(context);
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error' || /\[sidekick\]/.test(msg.text())) console.log(`  [browser ${msg.type()}] ${msg.text()}`); });
    await openSample(page);
    await page.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
    await page.locator('.sk-panel').waitFor();

    // 1. The setting. Alternate Version clears; Reference keeps.
    await page.getByRole('button', { name: 'Task types' }).click();
    await setClear(page, 'Alternate Version', 'clear');
    await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
    const alt = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit Alternate Version behavior' }) });
    check(await alt.getByLabel('After putting it back in the script').inputValue() === 'clear', 'a task type can be set to clear its content once it is back in the script');
    await page.getByRole('button', { name: 'Edit Alternate Version behavior' }).click();
    await page.getByRole('button', { name: 'Task types' }).click();

    // 2. File a cue + dialogue under Alternate Version (copy), then select part of it.
    const { cue, dialogue } = await selectCueAndDialogue(page, 0);
    await page.waitForTimeout(200);
    await page.locator('.sk-chip', { hasText: /^Alternate Version$/ }).click();
    const card = cardFor(page, 'Alternate Version');
    await card.waitFor();
    check(await card.locator('.sk-excerpt .ProseMirror .screenplay-element').count() === 2 && await card.locator('.sk-excerpt .ProseMirror .dialogue').count() === 1, 'the card shows the two filed elements');
    check(await card.getByRole('button', { name: 'Insert selection' }).count() === 0, 'with nothing selected in the card there is no "Insert selection"');
    await selectInExcerpt(card, '.dialogue');
    await card.getByRole('button', { name: 'Insert selection' }).waitFor({ timeout: 5000 });
    check(true, 'selecting part of the content offers "Insert selection"');

    // 3. Drag the selected part into the script, onto the first action line.
    const before = await scriptText(page);
    const dialoguesBefore = await page.locator(`${SCRIPT} .dialogue`).count();
    const dragged = await dragToScript(page, '.sk-card .sk-excerpt .ProseMirror', '.action', 1);
    if (dragged.error) throw new Error(dragged.error);
    check(dragged.types.includes('application/x-od-sidekick-excerpt') && dragged.types.includes('text/html'), `the drag carries the part for the script and its HTML (${dragged.types.join(', ')})`);
    check(dragged.accepted && dragged.dropped, 'the script takes the drop');
    const after = await scriptText(page);
    const count = (text, needle) => text.split(needle).length - 1;
    check(count(after, dialogue.trim()) === count(before, dialogue.trim()) + 1, 'the dragged part is now in the script one more time');
    check(await page.locator(`${SCRIPT} .dialogue`).count() === dialoguesBefore + 1, 'a whole element dropped between lines stays an element (a new dialogue, not text run into the action)');
    check(await card.locator('.sk-excerpt .ProseMirror .dialogue').count() === 0 && await card.locator('.sk-excerpt .ProseMirror .screenplay-element').count() === 1,
      'the type clears what was put back: the dialogue is gone from the task and the other element is still there');
    await page.screenshot({ path: path.join(OUT, '4-part-dropped.png') });

    // 4/5. Drag all the rest by the handle; a keep type with nothing left is removed.
    const beforeWhole = await scriptText(page);
    const whole = await dragToScript(page, '.sk-card .sk-grip', '.action', 1);
    if (whole.error) throw new Error(whole.error);
    check(whole.types.includes('application/x-od-sidekick-excerpt'), 'the card handle drags the whole content');
    check(count(await scriptText(page), cue.trim()) === count(beforeWhole, cue.trim()) + 1, 'all of the content is put in the script');
    await page.waitForFunction(() => document.querySelectorAll('.sk-card').length === 0, null, { timeout: 5000 });
    check(true, 'a kept task with nothing left to keep is removed once its content is back');

    // 4. A type that keeps content: the task stays, and a whole put-back marks it used
    //    (which the default "Pending" list hides, so show everything).
    await page.locator('#sk-filter').selectOption('all');
    const second = await selectCueAndDialogue(page, 1);
    await page.waitForTimeout(200);
    await page.locator('.sk-chip', { hasText: /^Reference$/ }).click();
    const reference = cardFor(page, 'Reference');
    await reference.waitFor();
    const beforeKeep = await scriptText(page);
    const kept = await dragToScript(page, '.sk-card .sk-grip', '.action', 0);
    if (kept.error) throw new Error(kept.error);
    check((await scriptText(page)).length > beforeKeep.length, 'dragging a Reference task into the script puts its content there');
    check(await reference.locator('.sk-excerpt .ProseMirror .dialogue').count() === 1, 'a type that does not clear keeps the content in the Sidekick');
    check(await reference.locator('select').first().inputValue() === 'used', 'and the kept task is marked used');

    // 6. The Insert selection button (puts the part at the cursor, like a paste).
    await selectInExcerpt(reference, '.screenplay-element:not(.dialogue)');
    await page.evaluate((SCRIPT) => {
      const editor = document.querySelector(SCRIPT).editor;
      const from = editor.view.posAtDOM(editor.view.dom.querySelectorAll('.action')[0], 0);
      editor.commands.setTextSelection(from);
    }, SCRIPT);
    const beforeButton = await scriptText(page);
    await reference.getByRole('button', { name: 'Insert selection' }).click();
    check(count(await scriptText(page), second.cue.trim()) > count(beforeButton, second.cue.trim()), 'the Insert selection button puts the selected part at the cursor');

    // 7. Full screen: read and change the content.
    await reference.getByRole('button', { name: 'Full screen' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('.ProseMirror .dialogue').waitFor();
    check(await dialog.locator('.ProseMirror .screenplay-element').count() === 2 && await dialog.locator('.ProseMirror .dialogue').count() === 1, 'the full-screen view shows the content with its elements');
    const box = await dialog.locator('.sk-dialog__page').boundingBox();
    check(box && box.width > 400, `it shows the content at script size (${box && Math.round(box.width)}px wide)`);
    await dialog.locator('.ProseMirror .dialogue').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' EDITED');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second line');
    check(await dialog.locator('.ProseMirror .dialogue').count() === 2, 'Enter starts a new element of the same type');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    check(await dialog.locator('.ProseMirror .dialogue').count() === 1 && (await dialog.locator('.ProseMirror .dialogue').innerText()).includes('EDITED') === false, 'undo steps back through the edits');
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+y');
    check((await dialog.locator('.ProseMirror').innerText()).includes('EDITED'), 'redo brings them back');
    await page.keyboard.press('Shift+Home');
    await dialog.getByRole('button', { name: 'Bold' }).click();
    check(await dialog.locator('.ProseMirror .dialogue strong').count() >= 1, 'the toolbar formats the selection');
    await page.screenshot({ path: path.join(OUT, '5-full-screen.png') });
    await dialog.getByRole('status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    check(true, 'Escape closes the full-screen view');
    check((await reference.locator('.sk-excerpt').innerText()).includes('EDITED') && await reference.locator('.sk-excerpt .dialogue strong').count() >= 1, 'the card shows the edited content with its formatting');

    // At phone width the page shrinks to fit rather than scrolling sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('plugin-panel:open', { detail: { panelId: 'od-sidekick-panel' } })));
    await page.locator('#sk-filter').selectOption('all');
    // (a click by script: after the resize core's scene navigator still sits over this corner of the page)
    await cardFor(page, 'Reference').getByRole('button', { name: 'Full screen' }).dispatchEvent('click');
    const phoneDialog = page.getByRole('dialog');
    await phoneDialog.locator('.ProseMirror').waitFor();
    const fit = await phoneDialog.evaluate((el) => ({ page: el.querySelector('.sk-dialog__page').getBoundingClientRect().width, overflow: el.scrollWidth - el.clientWidth, scroll: el.querySelector('.sk-dialog__scroll').scrollWidth - el.querySelector('.sk-dialog__scroll').clientWidth }));
    await page.screenshot({ path: path.join(OUT, '6-full-screen-phone.png') });
    check(fit.page <= 390 && fit.overflow <= 0 && fit.scroll <= 1, `at phone width the full-screen page fits (${Math.round(fit.page)}px, no sideways scroll)`);
    await phoneDialog.getByRole('button', { name: 'Close full screen view' }).click();
    await phoneDialog.waitFor({ state: 'detached' });

    const mine = errors.filter((e) => /sidekick|od-sidekick/i.test(e));
    check(mine.length === 0, `no page errors from the Sidekick${mine.length ? `: ${mine.join(' | ')}` : ''}`);
    console.log(`\nAll ${step} checks passed. Screenshots: ${path.relative(ROOT, OUT)}/`);
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
