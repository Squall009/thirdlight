/** The receipts of a game folder (real files in a temporary folder): the ones Studio's own connector would name, and no others. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { gameReceipts } from './import-files';
import { parseReceipt, receiptFilePath } from './studio-receipts';

const DIGEST = 'a'.repeat(64);
const receipt = (name: string, files = [`${name}.glb`], more: object = {}): string => JSON.stringify({ format: 'studio-receipt/1', name, kind: 'asset', files: files.map((f) => ({ name: f, bytes: 3, sha256: DIGEST })), ...more });

describe('the receipts of a game folder', () => {
  let game: string;
  const put = (path: string, text: string): void => {
    const file = join(game, ...path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  beforeEach(() => {
    game = mkdtempSync(join(tmpdir(), 'tl-receipts-'));
  });
  afterEach(() => rmSync(game, { recursive: true, force: true }));

  it('are found wherever assets may be, and nowhere else', () => {
    put('crate.studio.json', receipt('crate'));
    put('assets/props/barrel.studio.json', receipt('barrel', ['barrel.glb', 'parts/lid.glb'], { made_with: 'x1', recipe: { kind: 'barrel' } }));
    for (const folder of ['node_modules/pack', '.git/x', 'dist', 'build/web', 'venv', 'thirdlight/cache', '__pycache__']) put(`${folder}/not.studio.json`, receipt('not'));
    put('assets/broken.studio.json', '{ "format": "studio-receipt/1"');
    put('assets/other.studio.json', JSON.stringify({ format: 'something-else/1', name: 'other', kind: 'asset', files: [] }));
    put('assets/out.studio.json', receipt('out', ['../../secret.glb']));
    symlinkSync(join(game, 'crate.studio.json'), join(game, 'assets', 'linked.studio.json'));
    const found = gameReceipts({ projectId: 'demo', dir: join(game, 'thirdlight'), thirdlightDir: join(game, 'thirdlight', '.thirdlight'), gameFolder: game, spaceReserveBytes: 0 });
    expect(found.map((f) => f.path)).toEqual(['assets/props/barrel.studio.json', 'crate.studio.json']);
    // Studio gets its receipt back word for word.
    expect(found[0]!.receipt).toMatchObject({ made_with: 'x1', recipe: { kind: 'barrel' } });
    expect(found[0]!.receipt.files.map((f) => receiptFilePath(found[0]!.path, f.name))).toEqual(['assets/props/barrel.glb', 'assets/props/parts/lid.glb']);
  });

  it('name their files plainly and by digest', () => {
    expect(parseReceipt(receipt('fir', ['fir.glb', 'fir_setup.json']))).not.toBeNull();
    for (const files of [['/abs.glb'], ['.hidden.glb'], ['a//b.glb'], ['a/../b.glb'], ['a\\b.glb']]) expect(parseReceipt(receipt('bad', files)), files[0]).toBeNull();
    expect(parseReceipt(receipt('bad').replace(DIGEST, 'abc'))).toBeNull();
  });
});
