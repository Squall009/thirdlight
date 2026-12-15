import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The floor constants of the four memory rows that scale with the machine (project-model quality-levels.ts MEMORY_SCALED_IDS). */
const ROW_CONSTANTS = ['TEXTURE_BUDGET_DEFAULT_MB', 'VOXEL_MATERIAL_POOL_BYTES_BY_TIER', 'FAR_GPU_BUDGET_BYTES_BY_TIER', 'IMPOSTOR_BUDGET_BYTES_BY_TIER'];
const OWNER = 'packages/project-model/src/quality-levels.ts';

function sources(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'dist') sources(p, out);
    } else if (/\.(ts|tsx|mts|mjs)$/.test(e.name) && !/\.test\.|\.e2e\./.test(e.name)) out.push(p);
  }
  return out;
}

describe('the scaled memory rows', () => {
  it('are read through memoryBudgetBytes: no source but quality-levels.ts imports their floor constants', () => {
    const root = process.cwd();
    const found = [];
    for (const pkg of readdirSync(join(root, 'packages'))) {
      let files;
      try {
        files = sources(join(root, 'packages', pkg, 'src'));
      } catch {
        continue;
      }
      for (const f of files) {
        const rel = f.slice(root.length + 1);
        if (rel === OWNER) continue;
        const text = readFileSync(f, 'utf8');
        for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from/g)) {
          for (const name of ROW_CONSTANTS) if (new RegExp(`\\b${name}\\b`).test(m[1])) found.push(`${rel}: ${name}`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
