import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { FolderWatch } from './file-watch';

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const base = process.env.TMPDIR ?? join(homedir(), '.cache', 'thirdlight-tmp');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) rmSync(tempRoots.pop()!, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for folder watch condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('FolderWatch', () => {
  it('tracks nested file writes without losing watchers and skips excluded directories', async () => {
    const root = makeTempDir('tl-fw-');
    const nested = join(root, 'assets', 'props');
    const skipped = join(root, 'voxels');
    mkdirSync(nested, { recursive: true });
    mkdirSync(join(skipped, 'sub'), { recursive: true });
    const seen: string[] = [];
    const lost: string[] = [];
    const watch = new FolderWatch({
      roots: [root],
      mode: 'directories',
      skip: (d) => d === skipped,
      onChange: (p) => seen.push(p),
      onLost: (why) => lost.push(why),
    });
    try {
      expect(await watch.ready).toBe(true);
      const baseWatches = watch.watchCount;
      // root, assets, assets/props (voxels and voxels/sub are skipped).
      expect(baseWatches).toBe(3);

      for (let i = 0; i < 60; i += 1) {
        writeFileSync(join(nested, `f-${i}.bin`), `data-${i}`);
      }
      writeFileSync(join(skipped, 'sub', 'ignored.bin'), 'ignored');
      await waitFor(() => seen.some((p) => p.endsWith('f-59.bin')));
      await new Promise((r) => setTimeout(r, 80));

      expect(lost).toEqual([]);
      expect(watch.watchCount).toBe(baseWatches);
      expect(seen.some((p) => p.includes('ignored.bin'))).toBe(false);
    } finally {
      watch.close();
    }
  });

  it('closes a removed directory subtree without touching sibling watchers', async () => {
    const root = makeTempDir('tl-fw-rm-');
    const victim = join(root, 'a');
    const nested = join(victim, 'b', 'c');
    const sibling = join(root, 'keep');
    mkdirSync(nested, { recursive: true });
    mkdirSync(sibling, { recursive: true });
    const seen: string[] = [];
    const lost: string[] = [];
    const watch = new FolderWatch({
      roots: [root],
      mode: 'directories',
      skip: () => false,
      onChange: (p) => seen.push(p),
      onLost: (why) => lost.push(why),
    });
    try {
      expect(await watch.ready).toBe(true);
      // root, a, a/b, a/b/c, keep
      expect(watch.watchCount).toBe(5);

      rmSync(victim, { recursive: true, force: true });
      await waitFor(() => watch.watchCount === 2);
      expect(lost).toEqual([]);

      const marker = join(sibling, 'alive.txt');
      writeFileSync(marker, 'ok');
      await waitFor(() => seen.includes(marker));
      expect(watch.watchCount).toBe(2);
    } finally {
      watch.close();
    }
  });
});
