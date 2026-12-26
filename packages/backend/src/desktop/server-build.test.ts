/**
 * Dedicated servers on real files: Node taken out of its release archives (and nothing else of them), the folder each
 * platform gets, what refuses a build, and the listing with desktop builds beside them. Stand-ins for the releases are
 * made in the test; `tests/integration/game-server` runs a server that was packed here.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTempBase } from '../testing';
import { zipEntries, zipRead } from '../zip-read';
import { fakeEngine, fakeExport, fakeNodeRelease, readTar } from './fixtures';
import { nodeRuntime, readNodePin, nodeArchiveName } from './node-release';
import { packageBuilds, type Packaging } from './package';
import type { ReleasePin } from './pinned-file';
import { buildListing, DESKTOP_BUILD_DIR, parseBuildName } from './prune';
import { filesOfTarGz } from './tar-read';
import { writeTarGz } from './tar-write';
import { SERVER_PLATFORMS } from '@thirdlight/protocol';

const VERSION = '9.9.9';
const PID = 'my-game';
const SCAN = { authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', tokenValues: ['secret-token-123456'] };
const SETTINGS = 'name = "My Game: Deluxe!"\n';
/** Not text, and longer than what is read in one piece. */
const NODE = Uint8Array.from({ length: 300_001 }, (_, i) => (i * 13 + (i >> 7)) & 0xff);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('dedicated servers', () => {
  let root: string;
  let cacheRoot: string;
  let engineRoot: string;
  let pin: ReleasePin;

  beforeAll(async () => {
    root = mkdtempSync(join(testTempBase(), 'tl-server-build-'));
    cacheRoot = join(root, 'cache');
    engineRoot = fakeEngine(join(root, 'engine'));
    pin = await fakeNodeRelease(cacheRoot, VERSION, NODE, SERVER_PLATFORMS);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const packaging = (exportRoot: string, exportDir: string, over: Partial<Packaging> = {}): Packaging => ({
    exportRoot,
    exportDir,
    projectName: 'My Game: Deluxe!',
    asked: { server: { platforms: [...SERVER_PLATFORMS] } },
    online: { port: 27_750, settings: SETTINGS },
    engineRoot,
    electron: { cacheRoot },
    node: { cacheRoot, pin },
    scan: SCAN,
    ...over,
  });

  it('the pin names an official release archive for every platform', async () => {
    const real = await readNodePin(resolve(import.meta.dirname, '..', '..', '..', '..'));
    expect(Object.keys(real.files).sort()).toEqual(SERVER_PLATFORMS.map((p) => nodeArchiveName(real.version, p)).sort());
    // A long-term release: servers run for years.
    expect(Number(real.version.split('.')[0]) % 2).toBe(0);
    for (const h of Object.values(real.files)) expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('each platform gets its folder: a start script, the settings, Node, the program and the whole game', async () => {
    const exportRoot = join(root, 'all');
    const ex = fakeExport(exportRoot, PID, 4);
    const r = await packageBuilds(packaging(exportRoot, ex.dir));
    expect(r.failed).toBeUndefined();
    expect(r.made.server.map((b) => [b.platform, b.file])).toEqual([
      ['windows-x64', `${PID}@r4-server-windows-x64.zip`],
      ['linux-x64', `${PID}@r4-server-linux-x64.tar.gz`],
      ['linux-arm64', `${PID}@r4-server-linux-arm64.tar.gz`],
    ]);
    const bytes = (file: string): Buffer => readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, file));
    const common = ['README.txt', 'server.toml', 'program/server.mjs', 'program/voxel-worker.mjs', 'program/game.json', 'runtime/LICENSE', 'game/package.json', ...Object.keys(ex.files).map((f) => `game/${f}`)];
    for (const file of r.made.server.slice(1).map((b) => b.file)) {
      const entries = readTar(gunzipSync(bytes(file)));
      const of = new Map(entries.map((e) => [e.name.replace('my-game-deluxe-server/', ''), e]));
      expect([...of.keys()].sort()).toEqual([...common, 'start.sh', 'runtime/node'].sort());
      expect(Buffer.compare(of.get('runtime/node')!.data, NODE)).toBe(0);
      expect([of.get('runtime/node')!.mode, of.get('start.sh')!.mode, of.get('server.toml')!.mode]).toEqual([0o755, 0o755, 0o644]);
      expect(text(of.get('server.toml')!.data)).toBe(SETTINGS);
      expect(JSON.parse(text(of.get('program/game.json')!.data))).toEqual({ name: 'My Game: Deluxe!', projectId: PID, revision: 4, buildId: 'build-4' });
      expect(JSON.parse(text(of.get('game/package.json')!.data))).toMatchObject({ type: 'module' });
      for (const [rel, was] of Object.entries(ex.files)) expect(Buffer.compare(of.get(`game/${rel}`)!.data, was), rel).toBe(0);
      expect(text(of.get('README.txt')!.data)).toContain('/etc/systemd/system/my-game-deluxe-server.service');
    }
    const zip = bytes(r.made.server[0]!.file);
    const listed = zipEntries(zip);
    if (!listed.ok) throw new Error(listed.message);
    expect(listed.value.map((e) => e.name).sort()).toEqual([...common, 'start.bat', 'runtime/node.exe'].map((n) => `My Game Deluxe Server/${n}`).sort());
    const read = (name: string): Uint8Array => {
      const got = zipRead(zip, listed.value.find((e) => e.name === `My Game Deluxe Server/${name}`)!, 1 << 24);
      if (!got.ok) throw new Error(got.message);
      return got.value;
    };
    expect(Buffer.compare(read('runtime/node.exe'), NODE)).toBe(0);
    // A batch file's lines end as Windows ends them.
    expect(text(read('start.bat')).split('\r\n')).toEqual(['@echo off', 'title My Game Deluxe server', 'cd /d "%~dp0"', 'runtime\\node.exe program\\server.mjs %*', 'if errorlevel 1 pause', '']);
    expect(text(read('README.txt'))).toContain('TCP port 27750');
  });

  it('is refused for a game that is not played online, and by an archive that is not the pinned one', async () => {
    const exportRoot = join(root, 'refused');
    const ex = fakeExport(exportRoot, PID, 1);
    const { online: _online, ...alone } = packaging(exportRoot, ex.dir);
    expect((await packageBuilds(alone)).failed).toMatchObject({ kind: 'server', platform: 'windows-x64', code: 'server_not_online' });
    const other = join(root, 'other-cache');
    const changed = await fakeNodeRelease(other, VERSION, NODE.slice(1), ['linux-x64']);
    const wrong = await packageBuilds(packaging(exportRoot, ex.dir, { asked: { server: { platforms: ['linux-x64'] } }, node: { cacheRoot: other, pin } }));
    expect(wrong.failed).toMatchObject({ platform: 'linux-x64', code: 'server_node_checksum' });
    expect(readdirSync(join(other, VERSION))).toEqual([]);
    expect(changed.files).not.toEqual(pin.files);
    // The program's own files are looked through for this backend's secrets.
    const leaky = fakeEngine(join(root, 'leaky'));
    writeFileSync(join(leaky, 'dist/game-server/server.mjs'), `// ${SCAN.tokenValues[0]!}\n`);
    const token = await packageBuilds(packaging(exportRoot, ex.dir, { engineRoot: leaky }));
    expect(token.failed).toMatchObject({ code: 'server_forbidden_content', message: "the server's files may not ship: program/server.mjs holds a token value" });
    const missing = await packageBuilds(packaging(exportRoot, ex.dir, { engineRoot: join(root, 'nowhere') }));
    expect(missing.failed).toMatchObject({ code: 'server_build_failed' });
    expect(await buildListing(exportRoot, PID)).toEqual({ desktop: [], server: [] });
  });

  it('keeps the newest of each platform, apart from the desktop builds', async () => {
    const exportRoot = join(root, 'keep');
    for (const revision of [1, 2]) {
      const ex = fakeExport(exportRoot, PID, revision);
      const r = await packageBuilds(packaging(exportRoot, ex.dir, { asked: { server: { platforms: ['linux-x64'] } } }));
      expect(r.pruned.map((p) => p.file)).toEqual(revision === 1 ? [] : [`${PID}@r1-server-linux-x64.tar.gz`]);
      writeFileSync(join(exportRoot, DESKTOP_BUILD_DIR, `${PID}@r${revision}-linux-x64.tar.gz`), 'desktop');
    }
    const listed = await buildListing(exportRoot, PID);
    expect(listed.server.map((b) => [b.platform, b.revision])).toEqual([['linux-x64', 2]]);
    expect(listed.desktop.map((b) => b.revision).sort()).toEqual([1, 2]);
    expect(Object.keys(listed.server[0]!)).not.toContain('kind');
    expect(['my-game@r1-server-linux-arm64.tar.gz', 'my-game@r1-linux-arm64.tar.gz', 'my-game@r1-server-linux-x64.zip', 'a@r1-server-mac-arm64.zip'].map((n) => parseBuildName(n)?.kind ?? null)).toEqual(['server', null, null, null]);
  });

  it('files come out of a tar.gz whatever stands around them', async () => {
    const path = join(root, 'some.tar.gz');
    const body = (n: number, seed: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * seed) & 0xff);
    const long = `${'d'.repeat(90)}/${'n'.repeat(60)}`;
    const files = [['a', body(512, 3)], ['b', body(0, 1)], [long, body(100_000, 7)], ['c', body(513, 5)], ['z', body(9, 9)]] as const;
    await writeTarGz(path, files.map(([name, b]) => ({ name, mode: 0o644, size: b.length, body: b })));
    const got = await filesOfTarGz(readFileSync(path), ['b', long, 'c', 'missing']);
    expect([...got.keys()]).toEqual(['b', long, 'c']);
    for (const [name, b] of files.slice(1, 4)) expect(Buffer.compare(got.get(name)!, b), name).toBe(0);
    const { gzipSync } = await import('node:zlib');
    await expect(filesOfTarGz(gzipSync(Buffer.alloc(2048, 1)), ['a'])).rejects.toThrow('it is not a tar archive');
    await expect(filesOfTarGz(Buffer.from('not gzip'), ['a'])).rejects.toThrow();
    await expect(nodeRuntime({ cacheRoot: join(root, 'none'), platform: 'linux-x64', pin: { version: VERSION, files: {} } })).resolves.toMatchObject({ ok: false, code: 'server_node_checksum' });
  });
});
