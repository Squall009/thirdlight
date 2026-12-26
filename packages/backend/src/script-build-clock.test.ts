/**
 * A script that is built while the backend's own thread is busy with other
 * work (a large save, an import, another project's undo) is built all the
 * same: the time a build may take is what the thread waits for it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { COMPILER_LIMITS } from '@thirdlight/behavior-build';

import { createBehaviorCompilerPort } from './content';

let busy = false;
afterEach(() => {
  busy = false;
});
/** Every turn of this thread takes half the time a build may take. */
function holdUp(): void {
  const from = performance.now();
  while (performance.now() - from < COMPILER_LIMITS.timeoutMs / 2);
  if (busy) setTimeout(holdUp, 0);
}

const source = (files: Record<string, string>): Uint8Array =>
  new TextEncoder().encode(`${JSON.stringify({ graphVersion: 1, entryPath: 'src/index.ts', requiredModules: ['@thirdlight/runtime'], ownedTransforms: [], files: Object.entries(files).sort().map(([path, text]) => ({ path, text })) }, null, 2)}\n`);

describe('the time a script build may take', () => {
  it('is not used up by what the thread does in between', async () => {
    const compiler = createBehaviorCompilerPort(() => Date.now());
    // The first build starts the compiler; it is not what is asked about here.
    expect((await compiler.compile({ behaviorId: 'first', declaration: { properties: [] }, containerBytes: source({ 'src/index.ts': 'export default { step() {} };\n' }) } as never)).ok).toBe(true);
    busy = true;
    setTimeout(holdUp, 0);
    // Two files: each is asked for in a turn of its own, so together the turns take longer than the bound.
    const built = await compiler.compile({ behaviorId: 'second', declaration: { properties: [] }, containerBytes: source({ 'src/index.ts': "import { n } from './part';\nexport default { step() { return n; } };\n", 'src/part.ts': 'export const n = 1;\n' }) } as never);
    expect(built.ok, JSON.stringify(built).slice(0, 400)).toBe(true);
  }, 60_000);
});
