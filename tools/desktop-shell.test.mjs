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
    // Every bundled input is the shell's own source.
    expect(Object.keys(r.metafile.inputs).filter((p) => !p.startsWith('packages/desktop-shell/src/'))).toEqual([]);
    expect(foreignShellImports({ outputs: { a: { imports: [{ path: 'ws', external: true }] } } })).toEqual(['ws']);
  });
});
