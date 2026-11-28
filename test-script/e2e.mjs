#!/usr/bin/env node
/**
 * End-to-end check of the Sidekick in the real web app, in Google Chrome.
 *
 *   npm run build && node test-script/e2e.mjs [--headed]
 *
 * No server: the built app in ./dist is served through request interception
 * on http://sidekick.localhost, and /api answers 503 (the editor works on an
 * unsaved script without a backend). Uses the installed Google Chrome with a
 * throwaway profile (playwright-core downloads no browser).
 *
 * Checks, in order:
 *   1. dragging a selected dialogue line onto "Polish Dialogue" files it,
 *      keeping the element and its formatting, and the script keeps its text
 *      (the drag events are dispatched — see dragSelectionTo);
 *   2. tapping Hold for Later moves the selection and saves its location;
 *   3. File → Export → Fountain writes the tasks into the file, and importing
 *      that file brings them back;
 *   4. task types can be edited and accept cursor-only or standalone tasks;
 *   5. at phone size the panel fits and Go to reveals the selection.
 *
 * Screenshots go to test-script/output/e2e/. Exits non-zero on the first failure.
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

async function openSample(page) {
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('.welcome-choice-sample').click({ timeout: 30_000 });
  await page.locator('.ProseMirror .dialogue').first().waitFor({ timeout: 30_000 });
}

/** Select the whole text of the nth element matching `selector` in the script (not in a Sidekick excerpt, which is a small editor too); returns its text and box. */
async function selectElement(page, selector, nth = 0) {
  return page.evaluate(({ selector, nth }) => {
    const el = document.querySelectorAll(`.page .ProseMirror ${selector}`)[nth];
    if (!el) throw new Error(`no ${selector} #${nth} in the script`);
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    const r = range.getBoundingClientRect();
    return { text: el.textContent, x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
  }, { selector, nth });
}

/**
 * Drag the editor's selection onto a type chip. Browsers under automation do
 * not start a native drag of selected text from synthetic mouse input, so the
 * drag events are dispatched: dragstart on the selected text runs
 * ProseMirror's real handler (it fills the DataTransfer and records the
 * dragged slice), then dragenter/dragover/drop reach the chip with that same
 * DataTransfer — the Sidekick's whole drop path, end to end.
 */
async function dragSelectionTo(page, label) {
  const result = await page.evaluate(async (label) => {
    const target = [...document.querySelectorAll('.sk-chip')].find((el) => el.textContent.includes(label));
    if (!target) return { error: `no "${label}" chip` };
    const sel = window.getSelection();
    const source = sel.anchorNode?.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
    const dataTransfer = new DataTransfer();
    const fire = (el, type) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire(source, 'dragstart');
    const types = [...dataTransfer.types];
    fire(target, 'dragenter');
    const accepted = fire(target, 'dragover');
    await new Promise((resolve) => setTimeout(resolve, 50)); // let React show the drag state
    const highlighted = !!document.querySelector('.sk-drop--active') && target.classList.contains('sk-chip--over');
    fire(target, 'drop');
    fire(source, 'dragend');
    return { types, accepted, highlighted };
  }, label);
  if (result.error) throw new Error(result.error);
  check(result.types.includes('text/html'), `ProseMirror's dragstart put ${result.types.join(', ')} on the drag`);
  check(result.accepted, `the ${label} chip accepts the drag (dragover prevented)`);
  check(result.highlighted, 'while dragging, the drop area is outlined and the chip under the pointer is lit');
}

async function chip(page, label) {
  const box = await page.locator('.sk-chip', { hasText: label }).first().boundingBox();
  if (!box) throw new Error(`no "${label}" chip`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function menu(page, ...labels) {
  await page.locator('.menu-item', { hasText: labels[0] }).first().click();
  for (const label of labels.slice(1, -1)) {
    await page.locator('.menu-dropdown-item.has-children', { hasText: label }).first().hover();
  }
  await page.locator('.menu-dropdown-item', { hasText: labels[labels.length - 1] }).last().click();
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('No dist/: run npm run build first.');
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const errors = [];
  try {
    // ── Desktop size ──
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await serve(context);
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    await openSample(page);
    await page.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
    await page.locator('.sk-panel').waitFor();
    check(await page.locator('.sk-chip').count() === 15, 'the panel offers the 15 built-in task types');
    const headerButtons = await page.locator('.plugin-panel-tabs__content > .plugin-panel-tabs__close').evaluateAll((buttons) =>
      buttons.map((button) => ({ left: button.getBoundingClientRect().left, right: button.getBoundingClientRect().right })));
    check(headerButtons.length === 2 && headerButtons[0].right <= headerButtons[1].left, 'the pop-out and close buttons have separate hit areas');

    // 1. Drag a selected dialogue line onto a type.
    // The script's own words, element by element (innerText also carries page
    // furniture that settles after load, which made the comparison flaky).
    // Core adds automatic extensions such as (CONT'D) a moment after load, so
    // they are left out of the comparison.
    const scriptText = () => page.evaluate(() => [...document.querySelectorAll('.page .ProseMirror .screenplay-element')]
      .map((el) => el.textContent.replace(/\s*\(CONT'D\)/gi, '')));
    await page.evaluate(() => {
      const editor = document.querySelector('.ProseMirror').editor;
      const from = editor.view.posAtDOM(editor.view.dom.querySelector('.dialogue'), 0);
      editor.chain().setTextSelection({ from, to: from + 4 }).setMark('bold').run();
    });
    const before = await scriptText();
    const line = await selectElement(page, '.dialogue', 0);
    await page.waitForTimeout(200); // ProseMirror reads the DOM selection on selectionchange
    await dragSelectionTo(page, 'Polish Dialogue');
    await page.locator('.sk-card').first().waitFor({ timeout: 5000 });
    check(await page.locator('.sk-card').count() === 1, 'dragging a selection onto Polish Dialogue files one task');
    check(await page.locator('.sk-group__heading', { hasText: 'Polish Dialogue' }).count() === 1, 'the task is under Polish Dialogue');
    check(await page.locator('.sk-card .sk-excerpt .dialogue').count() === 1, 'its excerpt keeps the dialogue element');
    check(await page.locator('.sk-card .sk-excerpt .dialogue strong').count() === 1, 'its excerpt keeps the inline formatting');
    check((await page.locator('.sk-card .sk-excerpt').innerText()).trim() === line.text.trim(), 'its excerpt is the dragged text');
    const after = await scriptText();
    const changed = before.findIndex((text, i) => text !== after[i]);
    if (changed >= 0 || before.length !== after.length) {
      console.log(`  (element ${changed} changed: ${JSON.stringify(before[changed])} -> ${JSON.stringify(after[changed])}; ${before.length} -> ${after.length} elements)`);
    }
    check(changed < 0 && before.length === after.length, 'the script still has the dragged text (a drop on the panel copies)');
    await page.screenshot({ path: path.join(OUT, '1-dragged.png') });

    // 2. The tap route.
    await selectElement(page, '.action', 1);
    const beforeMove = await scriptText();
    await page.locator('.sk-chip', { hasText: 'Hold for Later' }).click();
    await page.locator('.sk-group__heading', { hasText: 'Hold for Later' }).waitFor({ timeout: 5000 });
    check(await page.locator('.sk-card').count() === 2, 'tapping Hold for Later files the selection');
    check(JSON.stringify(await scriptText()) !== JSON.stringify(beforeMove), 'Hold for Later removes the selected text from the editor');
    const movePosition = await page.evaluate(() => document.querySelector('.ProseMirror').editor.state.selection.from);
    await page.locator('.sk-group').filter({ has: page.getByRole('button', { name: /^Hold for Later/ }) }).getByRole('button', { name: 'Go to' }).click();
    const restored = await page.evaluate(() => {
      const { selection } = document.querySelector('.ProseMirror').editor.state;
      return selection.empty ? selection.from : -1;
    });
    check(restored === movePosition, 'Go to places the cursor where text was moved');
    check(await page.locator('.sk-status').innerText().then((t) => t.includes('2')), 'the status bar counts 2 pending');

    // The plugin tab strip stays beside the panel and on screen, however tall
    // the panel's content (in a workspace dock it used to drop below it).
    const strip = await page.evaluate(() => {
      const s = document.querySelector('.plugin-panel-tabs__strip')?.getBoundingClientRect();
      const c = document.querySelector('.plugin-panel-tabs__content')?.getBoundingClientRect();
      return s && c ? { stripLeft: s.left, stripTop: s.top, stripBottom: s.bottom, contentRight: c.right, viewport: innerHeight } : null;
    });
    check(strip && strip.stripLeft >= strip.contentRight - 1 && strip.stripTop < strip.viewport && strip.stripBottom <= strip.viewport + 1,
      `the plugin tab strip sits beside the panel, on screen (${JSON.stringify(strip)})`);

    // 3. Fountain round trip.
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), menu(page, 'File', 'Export', 'Fountain (.fountain)')]);
    const fountainPath = path.join(OUT, 'round-trip.fountain');
    await download.saveAs(fountainPath);
    const fountain = fs.readFileSync(fountainPath, 'utf8');
    check(fountain.includes('/* OpenDraft plugin data') && fountain.includes('"od-sidekick"'), 'the Fountain export carries the tasks in a boneyard block');

    // A fresh browser profile, so nothing survives in memory or storage, then import the file.
    const freshContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await serve(freshContext);
    const fresh = await freshContext.newPage();
    fresh.on('pageerror', (err) => errors.push(err.message));
    await fresh.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
    await fresh.locator('.welcome-choice-btn').first().waitFor({ timeout: 30_000 });
    const [chooser] = await Promise.all([fresh.waitForEvent('filechooser', { timeout: 15_000 }), fresh.locator('.welcome-choice-btn', { hasText: /import/i }).click()]);
    await chooser.setFiles(fountainPath);
    await fresh.locator('.ProseMirror .dialogue').first().waitFor({ timeout: 30_000 });
    await fresh.locator('.plugin-panel-tabs__tab', { hasText: /sidekick/i }).click();
    await fresh.locator('.sk-card').first().waitFor({ timeout: 10_000 });
    check(await fresh.locator('.sk-card').count() === 2, 'importing the Fountain file brings both tasks back');
    check(await fresh.locator('.sk-card .sk-excerpt .dialogue').count() === 1, 'the imported excerpt still has its dialogue element');
    await fresh.screenshot({ path: path.join(OUT, '2-after-fountain-import.png') });

    // Go to: with the script scrolled away to its end, the task's text is
    // selected and brought into view.
    await fresh.evaluate(() => {
      let el = document.querySelector('.ProseMirror')?.parentElement;
      while (el && !(['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
    await fresh.waitForTimeout(300);
    await fresh.locator('.sk-card').filter({ has: fresh.locator('.sk-excerpt .dialogue') }).locator('.sk-action', { hasText: 'Go to' }).click();
    await fresh.waitForFunction(() => {
      const selection = getSelection();
      return selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).getBoundingClientRect().top >= 0;
    });
    const shown = await fresh.evaluate(() => {
      const sel = getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { selected: '', visible: false };
      const r = sel.getRangeAt(0).getBoundingClientRect();
      return { selected: sel.toString(), visible: r.top >= 0 && r.bottom <= innerHeight && r.height > 0 };
    });
    check(shown.selected === line.text && shown.visible, `Go to selects the complete formatted passage and scrolls it into view ("${shown.selected}")`);

    // A file dropped outside the editor (here on the Sidekick panel) is still
    // imported: core's window-level HTML5 fallback, which replaced Tauri's
    // native file-drop handler on desktop. The page must not open the file.
    const dropped = await fresh.evaluate(async () => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['Title: Dropped\n\nINT. FINDER - DAY\n\nA file dropped outside the editor.\n'], 'dropped.fountain', { type: 'text/plain' }));
      const target = document.querySelector('.sk-panel');
      const fire = (type) => { const e = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer }); target.dispatchEvent(e); return e.defaultPrevented; };
      const over = fire('dragover');
      const prevented = fire('drop');
      return { over, prevented, href: location.href };
    });
    check(dropped.over && dropped.prevented, 'a file dragged over the window is taken by the page, not opened by the browser');
    await fresh.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent.includes('A file dropped outside the editor.'), null, { timeout: 15_000 })
      .catch(async () => {
        // An unsaved script asks first; accept the import.
        const discard = fresh.locator('.dialog-box button', { hasText: /discard|don.t save|import/i }).first();
        if (await discard.count()) await discard.click();
        await fresh.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent.includes('A file dropped outside the editor.'), null, { timeout: 15_000 });
      });
    check(true, 'the dropped file was imported');
    await freshContext.close();

    const beforeCut = await scriptText();
    await selectElement(page, '.dialogue', 0);
    await dragSelectionTo(page, 'Cut but Keep');
    await page.getByRole('button', { name: /^Cut but Keep .*task/ }).waitFor();
    check(!(await scriptText()).includes(line.text), 'dragging to a move type removes its text from the editor');
    const cutTask = page.locator('.sk-group').filter({ has: page.getByRole('button', { name: /^Cut but Keep .*task/ }) });
    await cutTask.getByRole('button', { name: 'Go to', exact: true }).click();
    await cutTask.getByRole('button', { name: 'Insert', exact: true }).click();
    check(JSON.stringify(await scriptText()) === JSON.stringify(beforeCut), 'Go to then Insert restores the moved line in place without adding a screenplay element');
    check(await page.locator('.ProseMirror .dialogue').first().locator('strong').count() === 1, 'the restored dialogue retains its formatting');
    await page.keyboard.press('ArrowRight');

    await page.locator('.sk-chip', { hasText: /^To Do$/ }).click();
    const cursorTask = page.locator('.sk-group').filter({ has: page.getByRole('button', { name: /^To Do .*task/ }) }).locator('.sk-card');
    check(await cursorTask.getByRole('button', { name: 'Go to' }).count() === 1 && await cursorTask.locator('.sk-excerpt').count() === 0, 'To Do can be filed from the cursor alone');

    await page.locator('.sk-chip', { hasText: /^Idea Bank$/ }).click();
    const ideaTask = page.locator('.sk-group').filter({ has: page.getByRole('button', { name: /^Idea Bank .*task/ }) }).locator('.sk-card');
    await ideaTask.waitFor();
    check(await ideaTask.getByRole('button', { name: 'Go to' }).count() === 0 && await ideaTask.locator('.sk-excerpt').count() === 0, 'standalone tasks have no source controls');

    await page.getByRole('button', { name: 'Task types' }).click();
    await page.getByRole('button', { name: 'Edit Hold for Later behavior' }).click();
    const holdSettings = page.locator('.sk-types__list li').filter({ has: page.getByRole('button', { name: 'Edit Hold for Later behavior' }) });
    await holdSettings.getByLabel('Selected text').selectOption('copy');
    await holdSettings.getByLabel('Script link').selectOption('optional');
    await page.getByRole('button', { name: 'Task types' }).click();
    const holdChip = page.locator('.sk-chip', { hasText: /^Hold for Later$/ });
    check(await holdChip.getAttribute('aria-disabled') === 'false' && (await holdChip.getAttribute('title')).includes('Copy text to Sidekick'), 'type settings update the chip behavior');
    await context.close();

    // ── Phone size ──
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, acceptDownloads: true });
    await serve(phone);
    const small = await phone.newPage();
    small.on('pageerror', (err) => errors.push(err.message));
    await openSample(small);
    await small.evaluate(() => document.dispatchEvent(new CustomEvent('plugin-panel:open', { detail: { panelId: 'od-sidekick-panel' } })));
    await small.locator('.sk-panel').waitFor({ timeout: 10_000 });
    const fit = await small.locator('.sk-panel').evaluate((el) => ({ width: el.getBoundingClientRect().width, overflow: el.querySelector('.sk-panel__scroll')?.scrollWidth - el.querySelector('.sk-panel__scroll')?.clientWidth }));
    await small.screenshot({ path: path.join(OUT, '3-phone.png') });
    check(fit.width > 0 && fit.width <= 390, `the panel opens at phone width (${Math.round(fit.width)}px)`);
    check(fit.overflow <= 1, 'it fits without sideways scrolling');
    const layers = await small.evaluate(() => {
      const panel = document.querySelector('.plugin-panel-tabs__content');
      const close = panel?.querySelector(':scope > .plugin-panel-tabs__close');
      return { panelZ: Number(getComputedStyle(panel).zIndex), closeTop: close ? close.getBoundingClientRect().top - panel.getBoundingClientRect().top : null, padTop: parseFloat(getComputedStyle(panel).paddingTop) };
    });
    check(layers.panelZ < 3000, `the panel sits under dialogs (z-index ${layers.panelZ} < 3000)`);
    check(layers.closeTop === null || layers.closeTop >= layers.padTop, 'its close button sits below the status-bar inset');
    const chipBox = await small.locator('.sk-chip').first().boundingBox();
    check(chipBox && chipBox.height >= 36, `type chips are big enough to tap (${chipBox && Math.round(chipBox.height)}px)`);
    await small.evaluate(() => {
      const editor = document.querySelector('.ProseMirror').editor;
      const from = editor.view.posAtDOM(editor.view.dom.querySelector('.dialogue'), 0);
      editor.commands.setTextSelection({ from, to: from + 4 });
    });
    await small.locator('.sk-chip', { hasText: 'Polish Dialogue' }).click();
    await small.getByRole('button', { name: 'Go to' }).click();
    await small.locator('.sk-panel').waitFor({ state: 'hidden' });
    check(await small.locator('.ProseMirror .sk-script-selection').innerText() === line.text.slice(0, 4), 'Go to closes the phone overlay and highlights the selected text');
    await phone.close();

    const mine = errors.filter((e) => /sidekick|od-sidekick/i.test(e));
    check(mine.length === 0, `no page errors from the Sidekick${mine.length ? `: ${mine.join(' | ')}` : ''}`);
    console.log(`\nAll ${step} checks passed. Screenshots: ${path.relative(ROOT, OUT)}/`);
    if (errors.length) console.log(`(other page errors, not the Sidekick's: ${[...new Set(errors)].slice(0, 5).join(' | ')})`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
