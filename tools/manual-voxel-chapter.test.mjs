/**
 * The manual's voxel chapter (docs/manual/features/voxel/) covers what MCP
 * offers on voxel worlds: every voxel world op and voxel component the
 * tl_command reference names in its voxel areas, and every voxel query
 * target of tl_content_query, has a heading of its own in the chapter, its
 * name as code (`editVoxels`; a target as `tl_content_query
 * target="voxels"`). The names are read from the tool texts (mcp-adapter
 * tool-docs.ts), so a new op, component or target documented there and not
 * in the chapter fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { STRUCTURE_OPS, VOXEL_WORLD_OPS } from '../packages/commands/src/mutation-ops';
import { TOOL_DETAILS, toolDocSections } from '../packages/mcp-adapter/src/tool-docs';
import { pageSections } from '../packages/backend/src/docs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const CHAPTER = join(ROOT, 'docs', 'manual', 'features', 'voxel');

/** Every heading of the chapter's pages, as written (backticks kept). */
function chapterHeadings() {
  return readdirSync(CHAPTER)
    .filter((n) => n.endsWith('.md'))
    .flatMap((n) => {
      const text = readFileSync(join(CHAPTER, n), 'utf8');
      // pageSections strips backticks from titles; take the heading lines it found, as written.
      const lines = text.split('\n');
      return pageSections(text).sections.map((s) => ({ page: n, line: lines[s.start].startsWith('<a id') ? lines[s.start + 1] : lines[s.start] }));
    });
}

/** The tl_command text of its voxel areas (voxel worlds, structures). */
const voxelAreas = toolDocSections('tl_command').filter((a) => a.id.startsWith('voxel')).map((a) => a.text).join('\n');

/** Ops: a name written `name {…}` in the voxel areas that the command route knows as a voxel world or structure op. */
const voxelOpNames = new Set([...VOXEL_WORLD_OPS, ...STRUCTURE_OPS]);
const ops = [...new Set([...voxelAreas.matchAll(/\b([a-z][A-Za-z]+) \{/g)].map((m) => m[1]))].filter((n) => voxelOpNames.has(n));
/** Components: every `a <name> component` of the voxel areas. */
const components = [...new Set([...voxelAreas.matchAll(/\ba ([a-z][A-Za-z]+) component\b/g)].map((m) => m[1]))];
/** Query targets: the tl_content_query targets that read voxel worlds. */
const targets = [...new Set([...TOOL_DETAILS.tl_content_query.matchAll(/target="([a-z]+)"/g)].map((m) => m[1]))].filter((t) => t.startsWith('voxel'));

describe('the manual\'s voxel chapter', () => {
  const headings = chapterHeadings();
  /** The code spans of a heading line. */
  const spans = (line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  /** No heading has a code span that is the name (or, for a target, holds it). */
  const missing = (test) => !headings.some((h) => spans(h.line).some(test));

  it('reads names from the tool texts', () => {
    expect(ops.length).toBeGreaterThan(0);
    expect(components.length).toBeGreaterThan(0);
    expect(targets.length).toBeGreaterThan(0);
  });

  it('has a section for every voxel world op the tool texts name', () => {
    expect(ops.filter((op) => missing((s) => s === op))).toEqual([]);
  });

  it('has a section for every voxel component the tool texts name', () => {
    expect(components.filter((c) => missing((s) => s === c))).toEqual([]);
  });

  it('has a section for every voxel query target', () => {
    expect(targets.filter((t) => missing((s) => s.split(' ').includes(`target="${t}"`)))).toEqual([]);
  });
});
