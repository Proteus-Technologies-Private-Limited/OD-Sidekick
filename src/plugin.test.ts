/**
 * The Sidekick as core sees it: what it registers, and its record surviving
 * the trips core promises for plugin document data — save/reopen, Fountain
 * and FDX — through core's real code.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PluginRegistry } from '@core/plugins/registry';
import { usePluginDataStore } from '@core/stores/pluginDataStore';
import { exportFountain } from '@core/utils/fountainExporter';
import { exportFDX } from '@core/utils/fdxExporter';
import { parseScreenplayImport } from '@core/utils/importScreenplay';
import { hydrateEditorStoresFromContent } from '@core/utils/hydrateStores';
import { stripSaveMetadata } from '@core/utils/saveContent';
import { i18next } from '@core/i18n';
import { addTask, readData, updateData } from './data';
import { PANEL_ID, PLUGIN_ID, emptyData, type TaskSource } from './model';
import { sidekickPlugin } from './plugin';
import { registerTranslations } from './i18n';
import { buildReport, toMarkdown } from './outputs';

const source: TaskSource = { sceneHeading: 'INT. KITCHEN - NIGHT', sceneUid: null, sceneIndex: 0, elementType: 'action' };
const doc = { type: 'doc', content: [{ type: 'sceneHeading', content: [{ type: 'text', text: 'INT. KITCHEN - NIGHT' }] }, { type: 'action', content: [{ type: 'text', text: 'Anna waits.' }] }] };

function fileTwo() {
  const error = updateData((data) => {
    let next = addTask(data, { typeId: 'todo', excerpt: { content: [{ type: 'action', content: [{ type: 'text', text: 'Anna waits.', marks: [{ type: 'bold' }] }] }], openStart: 0, openEnd: 0, text: 'Anna waits.' }, source }).data;
    next = addTask(next, { typeId: 'hold', subject: 'A better */ line', excerpt: { content: [], openStart: 0, openEnd: 0, text: 'She never <b>came</b> back & "left".' }, source }).data;
    return next;
  });
  expect(error).toBeNull();
}

beforeEach(() => {
  usePluginDataStore.getState().setAll({});
});

describe('registration', () => {
  it('contributes a panel, a status item, a Tools menu, a report, an exporter and shortcuts', () => {
    const registry = new PluginRegistry();
    registry.register(sidekickPlugin);
    expect(registry.getPanels('right-sidebar').map((p) => p.id)).toEqual([PANEL_ID]);
    expect(registry.getPanels('status-bar')).toHaveLength(1);
    const menu = registry.getMenuItems('Tools')[0];
    expect(menu.children?.map((c) => c.id)).toEqual(['od-sidekick-open', 'od-sidekick-sep', 'od-sidekick-add-todo', 'od-sidekick-add-hold', 'od-sidekick-add-to']);
    // One "Add Selection To" item per visible type.
    expect(menu.children?.[4].children).toHaveLength(15);
    expect(registry.getReports().map((r) => r.id)).toEqual(['od-sidekick-tasks']);
    expect(registry.getExporters().map((e) => e.extension)).toEqual(['md']);
    expect(registry.getEditorExtensions().map((e) => e.name)).toEqual(['odSidekickShortcuts']);
  });

  it('brings its own words', () => {
    registerTranslations();
    expect(i18next.t(`${PLUGIN_ID}:types.hold.label`)).toBe('Hold for Later');
  });
});

describe('the record in the script', () => {
  it('is stored under the plugin id in the save payload and comes back on reopen', () => {
    fileTwo();
    const saved = { ...doc, _notes: [], _pluginData: usePluginDataStore.getState().data };
    const { metadata } = stripSaveMetadata(JSON.parse(JSON.stringify(saved)));
    expect(Object.keys(metadata._pluginData as object)).toEqual([PLUGIN_ID]);

    usePluginDataStore.getState().setAll({});
    expect(readData()).toEqual(emptyData());
    hydrateEditorStoresFromContent(JSON.parse(JSON.stringify(saved)));
    expect(readData().tasks.map((t) => t.subject)).toEqual(['A better */ line', 'Anna waits.']);
  });

  it('survives a Fountain export and import exactly', async () => {
    fileTwo();
    const before = readData();
    const text = exportFountain(doc, { pluginData: usePluginDataStore.getState().data });
    usePluginDataStore.getState().setAll({});
    await parseScreenplayImport('round-trip.fountain', text);
    expect(readData()).toEqual(before);
  });

  it('is written into an FDX export', () => {
    fileTwo();
    const xml = exportFDX(doc, 'T', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { pluginData: usePluginDataStore.getState().data });
    expect(xml).toContain(`<Plugin Id="${PLUGIN_ID}">`);
    expect(xml).toContain('&lt;b&gt;came&lt;/b&gt;');
  });
});

describe('outputs', () => {
  it('reports every task with its status and scene', () => {
    fileTwo();
    const table = buildReport(readData(), 'Draft 3');
    expect(table.rows).toHaveLength(2);
    expect(table.rows[1]).toEqual(expect.arrayContaining(['To Do', 'Anna waits.', 'Open', 'INT. KITCHEN - NIGHT']));
    expect(table.summary).toContain('2 pending');
  });

  it('exports a Markdown checklist', () => {
    fileTwo();
    const md = toMarkdown(readData(), 'Draft 3');
    expect(md).toContain('## To Do');
    expect(md).toContain('- [ ] **Anna waits.**');
    expect(md).toContain('## Hold for Later');
    expect(md).toContain('  > She never <b>came</b> back & "left".');
  });
});
