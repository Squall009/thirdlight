import { describe, expect, it } from 'vitest';
import { buildDesktopShell, foreignShellImports } from './desktop-shell.mjs';

describe('the desktop shell bundle', () => {
  it('imports nothing but electron and node: built-ins (from the metafile)', async () => {
    const r = await buildDesktopShell(process.cwd(), { write: false });
    expect(r.errors).toEqual([]);
    const outs = Object.values(r.metafile.outputs);
    expect(outs).toHaveLength(1);
    const externals = outs[0].imports.filter((i) => i.external).map((i) => i.path);
    expect(externals).toContain('electron');
    expect(externals.filter((p) => p.startsWith('node:')).length).toBeGreaterThan(0);
    expect(foreignShellImports(r.metafile)).toEqual([]);
    // Every bundled input is the shell's own source or the leaf's; of the leaf only the machine-memory fields, the
    // capture file's name rule (the shell saves only a capture of that exact name) and the game origin constants land in it.
    expect(Object.keys(r.metafile.inputs).filter((p) => !p.startsWith('packages/desktop-shell/src/') && !p.startsWith('packages/shared/src/'))).toEqual([]);
    const landed = Object.entries(outs[0].inputs).filter(([p, i]) => p.startsWith('packages/shared/src/') && i.bytesInOutput > 0).map(([p]) => p);
    expect(landed).toEqual(['packages/shared/src/machine-memory.ts', 'packages/shared/src/profile-capture-file.ts', 'packages/shared/src/game-origin.ts']);
    expect(foreignShellImports({ outputs: { a: { imports: [{ path: 'ws', external: true }] } } })).toEqual(['ws']);
  });
});
