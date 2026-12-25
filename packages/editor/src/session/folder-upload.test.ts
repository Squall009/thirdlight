import { describe, expect, it } from 'vitest';

import { UPLOADS_AT_ONCE, describeFolderImport, parseLabels, planFolderUpload, uploadFiles } from './folder-upload';

const f = (relativePath: string) => ({ relativePath, file: new File(['x'], relativePath.split('/').pop()!) });

describe('folder upload planning', () => {
  it('keeps the picked folder under its own name, or the next free one; hidden entries stay home', () => {
    const plan = planFolderUpload([f('voice/a.ogg'), f('voice/act2/b.ogg'), f('voice/.DS_Store'), f('voice/.git/x')], 'assets/props', new Set());
    expect(plan?.folder).toBe('assets/props/voice');
    expect(plan?.files.map((x) => x.path)).toEqual(['assets/props/voice/a.ogg', 'assets/props/voice/act2/b.ogg']);
    expect(planFolderUpload([f('voice/a.ogg')], 'assets', new Set(['voice', 'voice-2']))?.folder).toBe('assets/voice-3');
    expect(planFolderUpload([f('voice/.hidden')], 'assets', new Set())).toBeNull();
  });

  it('sends a few files at once, reports a refused one and sends the rest; nothing more once the server is gone', async () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ path: `assets/pile/t-${i}.png`, file: new File([`${i}`], `t-${i}.png`) }));
    let running = 0;
    let most = 0;
    const sent: string[] = [];
    const server = (answer: (path: string) => { ok: true } | { ok: false; error: { code: string; message: string } }) => async (path: string) => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 1));
      running -= 1;
      const r = answer(path);
      if (r.ok) sent.push(path);
      return r;
    };
    const progress: number[] = [];
    const refusing = server((path) => (path.endsWith('/t-3.png') ? { ok: false, error: { code: 'path_rejected', message: 'not here' } } : { ok: true }));
    expect(await uploadFiles(files, refusing, (n) => progress.push(n))).toEqual([{ path: 'assets/pile/t-3.png', message: 'not here' }]);
    expect(most).toBe(UPLOADS_AT_ONCE);
    expect([...sent].sort()).toEqual(files.map((x) => x.path).filter((x) => !x.endsWith('/t-3.png')).sort());
    expect(progress).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));

    let asked = 0;
    const gone = server(() => (++asked > 5 ? { ok: false, error: { code: 'network', message: 'the backend was unreachable' } } : { ok: true }));
    const failed = await uploadFiles(files, gone, () => undefined);
    expect(failed).toHaveLength(15);
    expect(asked).toBeLessThanOrEqual(5 + UPLOADS_AT_ONCE);
  });

  it('reads labels typed with commas or spaces and reports what is not one', () => {
    expect(parseLabels('voice, act-1  voice level/3')).toEqual({ labels: ['voice', 'act-1', 'level/3'], invalid: [] });
    expect(parseLabels('ok, -bad, a+b').invalid).toEqual(['-bad', 'a+b']);
  });

  it('says what an import did in one line', () => {
    expect(describeFolderImport(3, { folder: 'a', prepared: 3, skipped: [{ path: 'a/x.ogg', assetId: 'x' }], unsupported: [{ path: 'a/notes.txt', reason: 'no importer takes .txt files' }], rejected: [] })).toBe(
      'imported 3 assets · 1 already imported · not imported: notes.txt (no importer takes .txt files)',
    );
  });
});
