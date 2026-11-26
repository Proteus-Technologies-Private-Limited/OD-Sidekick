#!/usr/bin/env node
/**
 * Point ./core at an OpenDraft checkout (default ../OpenDraft):
 *
 *   npm run link-core                         # ../OpenDraft
 *   npm run link-core -- ../OpenDraft-feature # a worktree with unreleased core changes
 *
 * Vite, Vitest and TypeScript all read core through ./core, so this one link
 * decides which core the Sidekick is built, tested and type-checked against.
 * OPENDRAFT_CORE still overrides it for a single Vite or Vitest run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.resolve(root, process.argv[2] ?? '../OpenDraft');
const link = path.join(root, 'core');

if (!fs.existsSync(path.join(target, 'frontend', 'src', 'plugins', 'registry.ts'))) {
  console.error(`Not an OpenDraft checkout: ${target}\n(expected frontend/src/plugins/registry.ts inside it)`);
  process.exit(1);
}
try {
  const stat = fs.lstatSync(link, { throwIfNoEntry: false });
  if (stat && !stat.isSymbolicLink()) {
    console.error(`${link} exists and is not a link; move it out of the way first.`);
    process.exit(1);
  }
  if (stat) fs.unlinkSync(link);
  fs.symlinkSync(path.relative(root, target), link, 'dir');
  console.log(`core -> ${path.relative(root, target)}`);
} catch (err) {
  console.error(`Could not link core: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
