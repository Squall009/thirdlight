/**
 * The manual, the reference and the MCP tool texts offer nothing of the
 * level systems the voxel world retired as present: no `tl_docs` topic, no
 * tool text and no manual link names a removed component, content kind,
 * graph kind, visual-script node family, `ctx` member, read op or
 * `tl_content_query` target. The names come from project-model's
 * `retired-formats.ts`, the one list H1 keeps them by. A retired name may
 * still be mentioned in prose (the migration page says what was removed);
 * what may not stay is a way to reach it as if it worked.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { TOOL_DETAILS, TOOL_SUMMARIES } from '../packages/mcp-adapter/src/tool-docs';
import { TOOL_DEFINITIONS } from '../packages/mcp-adapter/src/tools';
import {
  REMOVED_CTX_MEMBERS,
  REMOVED_QUERY_OPS,
  REMOVED_QUERY_TARGETS,
  RETIRED_COMPONENTS,
  RETIRED_CONTENT_KEYS,
  RETIRED_GRAPH_KINDS,
  RETIRED_NODE_PREFIXES,
} from '../packages/project-model/src/retired-formats';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const MANUAL = join(ROOT, 'docs', 'manual');
/** The manual pages archived with the retired systems, at the paths they had in docs/manual. */
const RETIRED_PAGES_DIR = join(ROOT, 'archive', 'manual-retired-48', 'docs', 'manual');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every `tl_docs` topic the reference answers (its index). */
const topics = Object.keys(JSON.parse(readFileSync(join(MANUAL, 'reference', 'index.json'), 'utf8')).topics);

/** The topic names a removed name would be reached by. */
const removedTopics = [
  ...RETIRED_COMPONENTS.map((c) => `component.${c}`),
  ...RETIRED_CONTENT_KEYS.map((k) => `content.${k}`),
  ...RETIRED_GRAPH_KINDS.map((k) => `graph.${k}`),
  ...REMOVED_CTX_MEMBERS.map((m) => `ctx.${m}`),
  ...REMOVED_QUERY_OPS.map((o) => `op.${o}`),
];
/** A topic of a removed node family (`node.behavior.api.grid.…`). */
const removedNodeTopic = (t) => RETIRED_NODE_PREFIXES.some((p) => t.startsWith('node.') && t.includes(`.${p}`));

/** Text that reaches a removed name as if it worked: a `ctx` member call, a query target, a read op, a reference anchor, a topic. */
const reaching = new RegExp(
  [
    ...REMOVED_CTX_MEMBERS.map((m) => `ctx\\.${m}\\b`),
    ...REMOVED_QUERY_TARGETS.map((t) => `target="${t}"`),
    ...REMOVED_QUERY_OPS.map((o) => `\\b${o}\\b`),
    ...RETIRED_COMPONENTS.map((c) => `component[.-]${c}\\b`),
    ...RETIRED_CONTENT_KEYS.map((k) => `content[.-]${k}\\b`),
    ...RETIRED_GRAPH_KINDS.map((k) => `graph[.-]${escape(k)}\\b`),
    ...RETIRED_NODE_PREFIXES.map((p) => escape(p)),
  ].join('|'),
);

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return name.endsWith('.md') ? [path] : [];
  });
}

/** Every link target of a page outside code: [text](target). */
const links = (text) => [...text.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);

describe('retired level systems are not offered as present', () => {
  it('reads the names from retired-formats.ts', () => {
    expect(RETIRED_COMPONENTS).toContain('blockLayer');
    expect(REMOVED_CTX_MEMBERS).toContain('grid');
    expect(REMOVED_QUERY_TARGETS).toContain('terrain');
    expect(topics.length).toBeGreaterThan(500);
    // The pattern catches what it is for.
    expect(reaching.test('ctx.grid.columnTop(x, z)')).toBe(true);
    expect(reaching.test('tl_content_query target="blocks"')).toBe(true);
    expect(reaching.test('reference/components.md#component-terrain')).toBe(true);
    expect(reaching.test('ctx.voxels.surfaceAt and target="voxels"')).toBe(false);
  });

  it('no tl_docs topic names a removed component, content kind, graph kind, node family, ctx member or read op', () => {
    expect(topics.filter((t) => removedTopics.includes(t) || removedTopics.some((r) => t.startsWith(`${r}.`)) || removedNodeTopic(t))).toEqual([]);
  });

  it('no MCP tool text reaches a removed name', () => {
    const texts = [
      ...Object.entries(TOOL_DETAILS).map(([k, v]) => [`TOOL_DETAILS.${k}`, v]),
      ...Object.entries(TOOL_SUMMARIES).map(([k, v]) => [`TOOL_SUMMARIES.${k}`, v]),
      ...TOOL_DEFINITIONS.map((t) => [`tools.ts ${t.name}`, JSON.stringify(t.inputSchema)]),
    ];
    expect(texts.filter(([, v]) => reaching.test(v)).map(([k, v]) => `${k}: …${v.match(reaching)?.[0]}…`)).toEqual([]);
    const targets = TOOL_DEFINITIONS.find((t) => t.name === 'tl_content_query').inputSchema.properties.target.enum;
    expect(targets.filter((t) => REMOVED_QUERY_TARGETS.includes(t))).toEqual([]);
  });

  it('no manual link leads to a removed name or a retired page', () => {
    const retiredPages = new Set(markdownFiles(RETIRED_PAGES_DIR).map((p) => join(MANUAL, relative(RETIRED_PAGES_DIR, p))));
    expect(retiredPages.size).toBeGreaterThan(10);
    const bad = [];
    for (const page of markdownFiles(MANUAL)) {
      for (const target of links(readFileSync(page, 'utf8'))) {
        const file = resolve(dirname(page), decodeURIComponent(target.split('#')[0] || '.'));
        if (reaching.test(target) || retiredPages.has(file)) bad.push(`${relative(ROOT, page)} → ${target}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
