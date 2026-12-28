/**
 * Desktop builds on real files: the Electron cache over a local HTTP server (download to `.part`, the pinned hash,
 * reuse, a cut transfer), each platform's archive read back entry by entry (tree, renamed program, modes, the game
 * bytes), the refusals (a token in a shell file, an export that is not its recorded digest) and keep-newest pruning.
 * A small stand-in Electron zip is made in the test; the real releases are never read here.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTempBase } from '../testing';
import { zipEntries, zipRead } from '../zip-read';
import { assembleDesktopBuild, type DesktopBuildInput } from './assemble';
import { DESKTOP_PLATFORMS, electronZip, electronZipName, readElectronPin, type DesktopPlatform } from './cache';
import { fakeElectronFiles, fakeElectronZip, fakeEngine, fakeExport, fakePin, readTar } from './fixtures';
import { DESKTOP_BUILD_DIR, listBuilds, pruneBuilds } from './prune';

const REPO = resolve(import.meta.dirname, '..', '..', '..', '..');
const SHELL = join(REPO, 'packages/desktop-shell/dist/shell/main.cjs');
const VERSION = '9.9.9';
const PID = 'my-game';
const NAME = 'My Game: Deluxe!';
const SCAN = { authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', tokenValues: ['secret-token-123456'] };
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

describe('desktop builds', () => {
  let root: string;
  let zips: Record<DesktopPlatform, Uint8Array>;
  let server: Server;
  let base: string;
  let requests = 0;
  /** What the server sends for the next request: the whole zip, or only half of it before cutting the socket. */
  let mode: 'whole' | 'cut' = 'whole';

  beforeAll(async () => {
    root = mkdtempSync(join(testTempBase(), 'tl-desktop-'));
    zips = { 'windows-x64': await fakeElectronZip('windows-x64'), 'linux-x64': await fakeElectronZip('linux-x64') };
    server = createServer((req, res) => {
      requests += 1;
      const name = (req.url ?? '').split('/').pop()!;
      const platform = (Object.keys(zips) as DesktopPlatform[]).find((p) => electronZipName(VERSION, p) === name);
      if (platform === undefined || !(req.url ?? '').startsWith(`/v${VERSION}/`)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      const bytes = zips[platform];
      res.writeHead(200, { 'content-length': String(bytes.length), 'content-type': 'application/zip' });
      if (mode === 'cut') {
        res.write(bytes.subarray(0, bytes.length >> 1), () => res.destroy());
        return;
      }
      res.end(bytes);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr !== null ? addr.port : 0}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the engine's pin from its tree: one hash per platform zip of the pinned version", async () => {
    const pin = await readElectronPin(REPO);
    expect(Object.keys(pin.files).sort()).toEqual(DESKTOP_PLATFORMS.map((p) => electronZipName(pin.version, p)).sort());
  });

  it('downloads to .part, checks the pinned hash, renames, and reuses the cached zip (one request for two builds)', async () => {
    const cacheRoot = join(root, 'cache-ok');
    const pin = fakePin(VERSION, zips);
    requests = 0;
    const first = await electronZip({ cacheRoot, platform: 'linux-x64', pin, releaseBase: base });
    const second = await electronZip({ cacheRoot, platform: 'linux-x64', pin, releaseBase: base });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(requests).toBe(1);
    expect([first.downloaded, second.downloaded]).toEqual([true, false]);
    expect(sha(second.bytes)).toBe(sha(zips['linux-x64']));
    expect(readdirSync(join(cacheRoot, VERSION))).toEqual([electronZipName(VERSION, 'linux-x64')]);

    // A cached zip changed on disk is hashed again before use: refused and deleted.
    const path = join(cacheRoot, VERSION, electronZipName(VERSION, 'linux-x64'));
    const changed = new Uint8Array(zips['linux-x64']);
    changed[100] = changed[100]! ^ 0xff;
    writeFileSync(path, changed);
    const third = await electronZip({ cacheRoot, platform: 'linux-x64', pin, releaseBase: base });
    expect(third.ok ? 'ok' : third.code).toBe('desktop_electron_checksum');
    expect(existsSync(path)).toBe(false);
  });

  it('a download whose hash is not the pinned one leaves no file and refuses desktop_electron_checksum', async () => {
    const cacheRoot = join(root, 'cache-bad');
    const pin = { version: VERSION, files: { [electronZipName(VERSION, 'windows-x64')]: '0'.repeat(64) } };
    const r = await electronZip({ cacheRoot, platform: 'windows-x64', pin, releaseBase: base });
    expect(r.ok ? 'ok' : r.code).toBe('desktop_electron_checksum');
    expect(readdirSync(join(cacheRoot, VERSION))).toEqual([]);
  });

  it('a cut download leaves only .part; the next run starts again and succeeds', async () => {
    const cacheRoot = join(root, 'cache-cut');
    const pin = fakePin(VERSION, zips);
    const name = electronZipName(VERSION, 'windows-x64');
    mode = 'cut';
    const cut = await electronZip({ cacheRoot, platform: 'windows-x64', pin, releaseBase: base });
    mode = 'whole';
    expect(cut.ok ? 'ok' : cut.code).toBe('desktop_electron_download');
    expect(readdirSync(join(cacheRoot, VERSION))).toEqual([`${name}.part`]);
    expect(statSync(join(cacheRoot, VERSION, `${name}.part`)).size).toBeLessThan(zips['windows-x64'].length);
    const again = await electronZip({ cacheRoot, platform: 'windows-x64', pin, releaseBase: base });
    expect(again.ok).toBe(true);
    expect(readdirSync(join(cacheRoot, VERSION))).toEqual([name]);
  });

  const input = (exportRoot: string, exportDir: string, platform: DesktopPlatform, over: Partial<DesktopBuildInput> = {}): DesktopBuildInput => ({
    platform,
    electronZip: zips[platform],
    exportRoot,
    exportDir,
    projectName: NAME,
    shellBundle: SHELL,
    engineRoot: REPO,
    scan: SCAN,
    ...over,
  });

  it('Windows: <Game>/<Game>.exe (the program without spaces: the shell names it in a command that takes none), Electron files without default_app.asar, resources/app and the export byte for byte', async () => {
    const exportRoot = join(root, 'win');
    const ex = fakeExport(exportRoot, PID, 4, { debug: true, basis: true });
    const r = await assembleDesktopBuild(input(exportRoot, ex.dir, 'windows-x64'));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.file).toBe(`${PID}@r4-windows-x64.zip`);
    const zip = readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, r.file));
    expect(r.bytes).toBe(zip.length);
    const listed = zipEntries(zip);
    if (!listed.ok) throw new Error(listed.message);
    const read = (name: string): Uint8Array => {
      const e = listed.value.find((x) => x.name === name)!;
      const got = zipRead(zip, e, 1 << 24);
      if (!got.ok) throw new Error(got.message);
      return got.value;
    };
    const top = 'My Game Deluxe';
    const expected = [
      `${top}/MyGameDeluxe.exe`,
      `${top}/ffmpeg.dll`,
      `${top}/locales/en-US.pak`,
      `${top}/LICENSE`,
      `${top}/resources/app/main.cjs`,
      `${top}/resources/app/package.json`,
      `${top}/resources/app/app.json`,
      `${top}/flags.txt`,
      `${top}/README.txt`,
      ...Object.keys(ex.files).map((f) => `${top}/resources/app/game/${f}`),
    ].sort();
    expect(listed.value.map((e) => e.name).sort()).toEqual(expected);
    // Electron's entries are copied raw: the program's bytes are the release's under its new name.
    const src = fakeElectronFiles('windows-x64');
    expect(sha(read(`${top}/MyGameDeluxe.exe`))).toBe(sha(src.find((f) => f.name === 'electron.exe')!.bytes));
    expect(sha(read(`${top}/LICENSE`))).toBe(sha(src.find((f) => f.name === 'LICENSE')!.bytes));
    for (const [rel, bytes] of Object.entries(ex.files)) expect(sha(read(`${top}/resources/app/game/${rel}`)), rel).toBe(sha(bytes));
    expect(sha(read(`${top}/resources/app/main.cjs`))).toBe(sha(readFileSync(SHELL)));
    expect(JSON.parse(new TextDecoder().decode(read(`${top}/resources/app/app.json`)))).toEqual({ projectId: PID, name: top, revision: 4, buildId: 'build-4', debug: true, allowEval: true, online: null, shellVersion: 3 });
    expect(JSON.parse(new TextDecoder().decode(read(`${top}/resources/app/package.json`)))).toEqual({ name: PID, productName: top, version: '1.0.4', private: true, main: 'main.cjs' });
    const readme = new TextDecoder().decode(read(`${top}/README.txt`));
    for (const line of ['Unblock', 'Extract the WHOLE zip', 'Run MyGameDeluxe.exe', 'Run anyway', `%APPDATA%\\Thirdlight\\${PID}`, 'flags.txt']) expect(readme).toContain(line);
    expect(readdirSync(join(exportRoot, DESKTOP_BUILD_DIR))).toEqual([r.file]);
  });

  it('Linux: <game>/<game>, run.sh and the program 0755, chrome-sandbox 0755, other modes as in the release zip', async () => {
    const exportRoot = join(root, 'linux');
    const ex = fakeExport(exportRoot, PID, 7);
    const r = await assembleDesktopBuild(input(exportRoot, ex.dir, 'linux-x64'));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.file).toBe(`${PID}@r7-linux-x64.tar.gz`);
    const gz = readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, r.file));
    expect(r.bytes).toBe(gz.length);
    const entries = readTar(gunzipSync(gz));
    expect(entries.every((e) => e.sumOk && e.magic === 'ustar' && e.type === '0')).toBe(true);
    const top = 'my-game-deluxe';
    const byName = new Map(entries.map((e) => [e.name, e]));
    const expected = [
      `${top}/${top}`,
      `${top}/chrome-sandbox`,
      `${top}/chrome_crashpad_handler`,
      `${top}/libffmpeg.so`,
      `${top}/locales/en-US.pak`,
      `${top}/icudtl.dat`,
      `${top}/resources/app/main.cjs`,
      `${top}/resources/app/package.json`,
      `${top}/resources/app/app.json`,
      `${top}/flags.txt`,
      `${top}/README.txt`,
      `${top}/run.sh`,
      `${top}/${top}.desktop.in`,
      ...Object.keys(ex.files).map((f) => `${top}/resources/app/game/${f}`),
    ].sort();
    expect([...byName.keys()].sort()).toEqual(expected);
    const modes = Object.fromEntries(entries.map((e) => [e.name.slice(top.length + 1), e.mode]));
    expect(modes).toMatchObject({ [top]: 0o755, 'run.sh': 0o755, 'chrome-sandbox': 0o755, chrome_crashpad_handler: 0o755, 'libffmpeg.so': 0o755, 'locales/en-US.pak': 0o644, 'icudtl.dat': 0o600, 'flags.txt': 0o644, 'resources/app/game/index.html': 0o644 });
    const src = fakeElectronFiles('linux-x64');
    expect(sha(byName.get(`${top}/${top}`)!.data)).toBe(sha(src.find((f) => f.name === 'electron')!.bytes));
    for (const f of src.filter((x) => x.name !== 'electron' && x.name !== 'resources/default_app.asar')) expect(sha(byName.get(`${top}/${f.name}`)!.data), f.name).toBe(sha(f.bytes));
    for (const [rel, bytes] of Object.entries(ex.files)) expect(sha(byName.get(`${top}/resources/app/game/${rel}`)!.data), rel).toBe(sha(bytes));
    const run = new TextDecoder().decode(byName.get(`${top}/run.sh`)!.data);
    expect(run.split('\n')[1]).toBe('cd "$(dirname "$(readlink -f "$0")")" || exit 1');
    expect(run.trimEnd().split('\n').at(-1)).toBe(`exec ./${top} $nosandbox "$@"`);
    for (const check of ['apparmor_restrict_unprivileged_userns', 'unprivileged_userns_clone', 'max_user_namespaces', 'unshare -Ur true']) expect(run).toContain(check);
    const readme = new TextDecoder().decode(byName.get(`${top}/README.txt`)!.data);
    for (const line of ['Add a Non-Steam Game', '"Gamepad"', 'Press any button once', `~/.config/Thirdlight/${PID}`, 'flags.txt is in the', 'run.sh']) expect(readme).toContain(line);
    expect(JSON.parse(new TextDecoder().decode(byName.get(`${top}/resources/app/app.json`)!.data))).toMatchObject({ debug: false, allowEval: false });
  });

  it('a game that is played online brings the server its player hosts with', async () => {
    const exportRoot = join(root, 'online');
    const ex = fakeExport(exportRoot, PID, 5);
    const engineRoot = fakeEngine(join(root, 'engine'));
    const r = await assembleDesktopBuild(input(exportRoot, ex.dir, 'linux-x64', { onlinePort: 27_750, engineRoot }));
    if (!r.ok) throw new Error(r.message);
    const entries = new Map(readTar(gunzipSync(readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, r.file)))).map((e) => [e.name.slice(e.name.indexOf('/') + 1), e]));
    const json = (name: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(entries.get(name)!.data)) as Record<string, unknown>;
    expect(json('resources/app/app.json')['online']).toEqual({ port: 27_750 });
    // The game's scripts are ES modules to the server that imports them.
    expect(json('resources/app/package.json')['type']).toBe('module');
    for (const f of ['server.mjs', 'voxel-worker.mjs']) expect(new TextDecoder().decode(entries.get(`resources/app/server/${f}`)!.data)).toBe(`// ${f}\n`);
  });

  it('refuses a shell file holding a token or a web address, and leaves no temp file', async () => {
    const exportRoot = join(root, 'token');
    const ex = fakeExport(exportRoot, PID, 1);
    const planted = join(root, 'planted-main.cjs');
    for (const [extra, what] of [[`\nconst t = "${SCAN.tokenValues[0]}";\n`, 'token'], ['\nconst u = "https://example.invalid/x";\n', 'web address']] as const) {
      copyFileSync(SHELL, planted);
      writeFileSync(planted, readFileSync(planted, 'utf8') + extra);
      for (const platform of ['windows-x64', 'linux-x64'] as const) {
        const r = await assembleDesktopBuild(input(exportRoot, ex.dir, platform, { shellBundle: planted }));
        expect(r.ok ? 'ok' : r.code, what).toBe('desktop_shell_forbidden_content');
        if (!r.ok) expect(r.message).toContain(what);
      }
    }
    expect(existsSync(join(exportRoot, DESKTOP_BUILD_DIR)) ? readdirSync(join(exportRoot, DESKTOP_BUILD_DIR)) : []).toEqual([]);
  });

  it('refuses an export whose files are not its recorded outputDigest', async () => {
    const exportRoot = join(root, 'mismatch');
    const ex = fakeExport(exportRoot, PID, 2);
    writeFileSync(join(exportRoot, ex.dir, 'js/main.js'), 'console.log("changed");\n');
    const r = await assembleDesktopBuild(input(exportRoot, ex.dir, 'windows-x64'));
    expect(r.ok ? 'ok' : r.code).toBe('desktop_export_mismatch');
    // An extra file changes the digest too; network.json and meta.json are outside it.
    const ex2 = fakeExport(exportRoot, PID, 3);
    writeFileSync(join(exportRoot, ex2.dir, 'network.json'), '{"edited":true}\n');
    expect((await assembleDesktopBuild(input(exportRoot, ex2.dir, 'windows-x64'))).ok).toBe(true);
    mkdirSync(join(exportRoot, ex2.dir, 'extra'));
    writeFileSync(join(exportRoot, ex2.dir, 'extra/x.bin'), 'x');
    const r2 = await assembleDesktopBuild(input(exportRoot, ex2.dir, 'windows-x64'));
    expect(r2.ok ? 'ok' : r2.code).toBe('desktop_export_mismatch');
    expect(readdirSync(join(exportRoot, DESKTOP_BUILD_DIR)).filter((f) => f.startsWith('.'))).toEqual([]);
  });

  it('three builds per platform leave the newest one each and report two pruned with their sizes', async () => {
    const exportRoot = join(root, 'prune');
    const pruned: Record<DesktopPlatform, { file: string; bytes: number }[]> = { 'windows-x64': [], 'linux-x64': [] };
    const sizes = new Map<string, number>();
    for (const revision of [1, 2, 3]) {
      const ex = fakeExport(exportRoot, PID, revision);
      for (const platform of ['windows-x64', 'linux-x64'] as const) {
        const r = await assembleDesktopBuild(input(exportRoot, ex.dir, platform));
        if (!r.ok) throw new Error(r.message);
        sizes.set(r.file, r.bytes);
        pruned[platform].push(...(await pruneBuilds(exportRoot, PID, 'desktop', platform, r.file)));
      }
    }
    // Another project's build is never touched.
    const other = fakeExport(exportRoot, 'other-game', 1);
    expect((await assembleDesktopBuild(input(exportRoot, other.dir, 'linux-x64'))).ok).toBe(true);
    const left = await listBuilds(exportRoot, PID);
    expect(left.map((b) => b.file).sort()).toEqual([`${PID}@r3-linux-x64.tar.gz`, `${PID}@r3-windows-x64.zip`]);
    for (const platform of ['windows-x64', 'linux-x64'] as const) {
      expect(pruned[platform].map((p) => p.file).sort()).toEqual([1, 2].map((rev) => (platform === 'windows-x64' ? `${PID}@r${rev}-windows-x64.zip` : `${PID}@r${rev}-linux-x64.tar.gz`)));
      for (const p of pruned[platform]) expect(p.bytes).toBe(sizes.get(p.file));
    }
    expect(readdirSync(join(exportRoot, DESKTOP_BUILD_DIR)).sort()).toEqual([`${PID}@r3-linux-x64.tar.gz`, `${PID}@r3-windows-x64.zip`, 'other-game@r1-linux-x64.tar.gz']);
  });
});
