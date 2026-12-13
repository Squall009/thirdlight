# Plan — phase 58: desktop export (Windows, Linux, Steam Deck)

**Status: DONE + MERGED + DEPLOYED 2026-12-13 (4ecb7781). APPROVED 2026-12-13 by the owner (all §7b defaults stand).** Written from a read of main `a370fbdb` (57 merged and
deployed). The format, protocol and security questions (§7a) went to the independent reviewer, the owner's delegate
for them (register 2026-12-07); its verdict (approve with changes, 2026-12-13) is applied below. The owner answers only
§7b. Lean run rules apply when it is built (owner 2026-12-10): one `tools/gate.sh check` before the merge, no close
review, acceptance page or phase run. After it the work stops for the owner.

## 1. Where this comes from

The owner (2026-12-13): a dedicated desktop export so he can package a build and run it on his own machines instead
of in a browser tab on this contended container. Platforms: **Windows** (a portable zip, no installer), **Linux**
(an archive he unpacks and runs) and the **Steam Deck** (Linux x64: added to Steam as a non-Steam game, played in
Game Mode with its controls). **No macOS at all**: Mac players use the browser export. A reusable "player app" that
opens any plain export is a later option (§10, roadmap noted-for-after), not this phase.

What a desktop build is: the plain web export of one revision, unchanged byte for byte, inside an official Electron
build, with a small shell that serves the export to one window. The game does not know it runs on a desktop: the
runtime rule (exports never import editor, server or MCP code) and the export scan stay as they are.

Expected size of the work: about a day of building, like 57; seven items.

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| The export is a folder `<exportRoot>/<projectId>@r<revision>` written to a temp dir and renamed into place | `exporter/src/export-io.ts:40-60`, `:94-170` | A desktop build is made **after** the export is published, from the published folder; the export path itself does not change |
| The page reads every file relative to `document.baseURI` (manifest, scene, `network.json`, workers, physics WASM, decoders, scripts) | `exporter/src/export-bootstrap.ts:41-48`, `:59`, `:101-114` | Any origin that serves the folder works; a standard custom scheme replaces `file://`, which does not load (`manual/guides/export.md` "Serve over HTTP") |
| The page has no CSP of its own (`<meta charset>`, `<meta viewport>`, one module script) | `exporter/src/export-m3.ts:85-105` | "The game's CSP" does not exist today; a CSP is the shell's choice, sent as a header, desktop-only (§3b, R2) |
| COOP/COEP are optional: with them the simulation worker shares memory with the page | `manual/guides/export.md` "Optional headers", `threading.ts:56` | The shell sends them; the game already falls back when isolation does not take, so no feature switch |
| Saves live in `localStorage` under `thirdlight:<projectId>`; the debug line and console only when `debug_console` = 1 | `export-bootstrap.ts:116-121`, `:131-135` | Saves persist when the origin and profile folder are stable per game; the shell's devtools follow the same flag (read from `manifest.json`) |
| The export scan judges every byte of the game's files (patterns a–j, the pinned three's recorded exceptions) | `exporter/src/scan.ts:1-40`, `export-m3.ts:380-400` | The game files are scanned once, at export; the shell's files are a separate tree and get their own small scan (§3d) |
| Export is `POST /api/v1/admin/projects/:id/export`, admin scope only, body checked as "no args"; "never a browser command, not an MCP tool" | `backend/src/admin-routes.ts:345-420`, `auth.ts:46-55` | The route gains one option; it stays admin scope and off MCP (R6) |
| The editor calls that route and downloads one export as a zip through `GET …/exports/:dir/zip` | `editor/src/session/client.ts:191-210`, `ui/shell/EditorDialogs.tsx:34-50`, `backend/src/project-routes.ts:245-275` | The dialog gets a Desktop section; desktop builds download through a new route that streams the file from disk; the export zip route is untouched |
| The listing only takes `^[a-z0-9][a-z0-9_-]{0,63}@r\d+$` directories; the zip is built whole in memory, stored, no unix modes, 16-bit counts, no zip64 | `backend/src/exports.ts:11-40`, `:72-130` | The zip writer gains a chunk sink: a memory sink for `zipDirectory` (bytes identical), a file sink for the packager; Linux needs file modes, so Linux ships a tar.gz (§3d) |
| A bounded zip reader exists (central directory, stored and deflated, CRC checked, no zip64) | `backend/src/zip-read.ts` | The packager reuses it: `ZipEntry` gains `externalAttrs` and a raw-bytes accessor; no second reader |
| MCP has no export tool; MCP's client holds a project-scoped or admin token | `manual/guides/export.md:28`, `mcp-adapter/src/backend-client.ts:19-20` | Stays so (R6); an MCP export tool is noted for after (§10) |
| The boot check's export test serves the export statically with the backend stopped | `tests/e2e/boot.e2e.ts:157-180`, `tests/support/serve-dir.ts` | `serve-dir.ts` gains one `handler` option that test 5 passes, wrapping the shell's `serve.ts`: its headers and CSP are exercised in Chromium on every check, with no new browser test; other callers untouched |
| Dependency pins: every installed package must be in `PINS`; `TOOLCHAIN_PINS` (esbuild, typescript, three) is read by check-deps | `tools/check-deps.mjs:1-60`, `:392-410`, `project-model/src/manifest.ts:20` | Electron is not an npm package here (its npm package downloads binaries in postinstall); its version and per-platform SHA-256 live in one `electron-pin.json` that the packager and check-deps both read (§3f) |
| Charter: "Export targets the web, not exclusively WebGL" | `architecture/charter.md:18` | The row gains "and desktop (Windows, Linux)" in 58.6 with the register row |

Electron (read 2026-12-13, `releases.electronjs.org`): the newest stable major is **45**, newest patch **45.7.0**
(2026-12-09, Chromium 156.0.8078.129); 44.12.2 and 43.9.2 are the other supported majors; 46 is in beta. API facts
used (`electronjs.org/docs/latest/api/protocol`): `protocol.registerSchemesAsPrivileged` only before `ready`, called
once; `protocol.handle(scheme, handler)` returns a `Response`; web storage is disabled for non-standard schemes; a
handler is per session; the docs' bundle example rejects a resolved path that is empty, starts with `..` or is
absolute. Chrome's WebGPU on Linux (Chrome 144+) runs on Vulkan beside a GL compositor and is rolled out by GPU
(Intel Gen12+ first, then NVIDIA on Wayland, 147–148); AMD (the Deck's APU) is not confirmed on by default, and
Electron has no field-trial rollout, so Linux builds pass switches (§3b).

## 3. The design

Foundations it sits on: the one export (its closure, bundle, scan and publish: nothing about the game is rebuilt),
the backend's export route and listing, its zip writer and zip reader, the editor's export dialog. Nothing second is
built: no second export path, bundle or scan of the game; one zip writer and one zip reader.

### 3a. Where the code lives

- **The shell**: `packages/desktop-shell` (new), runs inside Electron's main process and holds only the shell.
  `main.ts` is thin wiring; the logic is in pure modules testable in Node without Electron: `serve.ts` (a request →
  a response for a folder), `switches.ts` (the command-line switches for a platform, merged with `flags.txt`),
  `policy.ts` (which navigation, window, permission and network requests pass), `shell-config.ts` (reads the build's
  `app.json`). Built by esbuild (the pinned one) at `npm run build` into `packages/desktop-shell/dist/shell/main.cjs`
  (`electron` external), frozen like the export engine dir. The boundary rule: it imports only `electron`, `node:*`
  and its own files.
- **The packager**: `backend/src/desktop/` (Node, in the backend): `cache.ts` (the Electron cache), `assemble.ts`,
  `tar-write.ts`, `prune.ts`, and `electron-pin.json`. It reads the shell's built `main.cjs` as a file, never imports
  it.

### 3b. The shell

- **Origin.** One privileged scheme registered before `ready`: `tlgame` with `standard`, `secure`,
  `supportFetchAPI`, `corsEnabled`, `stream` and `codeCache`; never `bypassCSP` or `allowServiceWorkers`. The window
  loads `tlgame://game/index.html`; the host is fixed (`game`), so the origin never depends on a project id's
  spelling. `protocol.handle('tlgame', …)` on the default session hands each request to `serve.ts` with the build's
  game folder as root.
- **`serve.ts`.** Decode the URL path, refuse anything but GET/HEAD (405), resolve under the root and refuse a
  result that is empty, absolute, starts with `..`, holds a NUL or (after `realpath`) leaves the root (404, never
  the file); a directory is 404 except `/` → `index.html`. No Range requests. The type from one extension table
  (`.html`, `.js` and `.mjs` `text/javascript`, `.json`, `.map`, `.css`, `.wasm` `application/wasm`, `.png`,
  `.webp`, `.ogg`, `.mp3`, `.wav`, `.woff2`, `.ktx2`, `.bin`, `.glb`; unknown `application/octet-stream`). Every
  answer, 404 and 405 included, carries `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin`,
  `X-Content-Type-Options: nosniff` and the CSP: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval';
  worker-src 'self' blob:; connect-src 'self' blob: data: wss:; img-src 'self' data: blob:; media-src 'self' blob:
  data:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self';
  frame-src 'none'` (blob workers for KTX2Loader, blob images from GLTFLoader, data fonts from the ui layer; `wss:`
  because `network.json` takes only `wss://`). Desktop-only: the web export's `index.html` does not get it.
  SharedArrayBuffer relies on isolation only. Files stream from disk. The handler is a pure function over an
  injected file reader.
- **The window.** Created with `fullscreen: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`, no preload, `webSecurity: true`; no application menu (`Menu.setApplicationMenu(null)`);
  `will-navigate` and `will-redirect` refused unless the target's origin is `tlgame://game`; `setWindowOpenHandler`
  → deny; webviews refused (`will-attach-webview`); permission requests allowed only for `fullscreen` and
  `pointerLock` (gamepads need none), the rest denied. `session.webRequest` is a deny-list: it cancels `http://*/*`,
  `https://*/*`, `ws://*/*`, `file://*/*` and `ftp://*/*` (the game's `wss://` sockets pass). `backgroundThrottling`
  left on (the game's hidden-tab rule applies as in a browser).
- **Saves.** Before `ready`, `app.setName(<game>)` and `app.setPath('userData', <appData>/Thirdlight/<projectId>)`
  (Windows `%APPDATA%\Thirdlight\<id>`, Linux and Deck `~/.config/Thirdlight/<id>`), so every revision of one game
  opens the same `localStorage` (`thirdlight:<projectId>` as today) and two games never share one.
  `flushStorageData()` on `before-quit` and when the window loses focus or is hidden; SIGTERM and SIGINT call
  `app.quit()` (Steam's "Exit game" sends SIGTERM) so writes are flushed.
- **Fullscreen and keys.** The window starts fullscreen (§7b Q3); F11 and Alt+Enter toggle; Esc belongs to the game
  (Chromium's own Esc-leaves-fullscreen applies only to the page's `requestFullscreen`, which the shell does not use).
  Closing the window quits. `app.requestSingleInstanceLock()`: a second launch focuses the first window and exits.
- **Debug.** `app.json` carries the export's `debug_console` (read from `manifest.json` at packaging): with it, F12
  opens devtools and the shell's own lines go to stdout only (no log file); without it, F12 does nothing and the
  shell logs nothing. This is not a lock: Electron's fuses stay as shipped, so `--inspect` still works, and the docs
  never claim inspection is closed (R4). `crashReporter` is never started.
- **Switches** (`switches.ts`, applied with `app.commandLine.appendSwitch` before `ready`): Windows none (WebGPU on
  D3D12 is on by default). Linux defaults: `enable-unsafe-webgpu`, `ignore-gpu-blocklist`, `enable-features=Vulkan`
  and `ozone-platform=x11` (gamescope in Game Mode is X11); no `use-angle=vulkan`. All `enable-features` values,
  from the defaults and `flags.txt`, are merged into one comma list (a second `appendSwitch` replaces the first); a
  default the command line already sets (`hasSwitch`) is skipped. 58.0 checks each switch name against Chromium 156
  and the pinned Electron's docs before the code names it; a switch that is gone is dropped and named in the log.
- **`flags.txt`** beside the binary on both platforms: one `--switch[=value]` per line, `#` comments, applied before
  `ready`, overriding a same-named default. Two shell flags: `--tl-no-default-gpu-flags` drops the Linux defaults;
  `--tl-gpu-info` loads `chrome://gpu` instead of the game. The README names both and two things to try when WebGPU
  does not start: remove `Vulkan`, or add `--use-angle=vulkan`.
- **No remote content**: nothing loads from the network but the game's own `wss://` sockets; no auto-update, no
  crash reporter.

### 3c. Linux and the Steam Deck

- The Linux build is a folder in a `.tar.gz` (modes kept): `<game>/<game>` (the renamed `electron` binary),
  Electron's files, `resources/app/…`, `run.sh`, `flags.txt`, `<game>.desktop.in` and `README.txt`. Modes come from
  the Electron zip's `externalAttrs`; only `run.sh` and the renamed binary are forced to 0755; `chrome-sandbox` is
  written 0755 (SUID without root ownership does nothing).
- `run.sh` (the documented entry) starts with `cd "$(dirname "$(readlink -f "$0")")"` and ends with
  `exec ./<game> … "$@"`. The sandbox stays on; it adds `--no-sandbox`, and prints why, only when
  `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` = 1, `/proc/sys/kernel/unprivileged_userns_clone` = 0,
  `/proc/sys/user/max_user_namespaces` = 0, or `unshare -Ur true` fails where `unshare` exists. No AppArmor profile
  note. The Deck (SteamOS) allows user namespaces: the sandbox stays on there.
- **Steam Deck**: README steps: Desktop Mode → unpack → Steam → "Add a Non-Steam Game" → `run.sh`; in the shortcut's
  controller settings pick the layout "Gamepad"; play in Game Mode and press a button once (the Gamepad API shows a
  pad only after its first input). The README names where saves live (`~/.config/Thirdlight/<id>`) and where
  `flags.txt` is. The window is fullscreen at creation; the on-screen keyboard is Steam's. Unverified here: the
  owner tries it (§8).
- **No AppImage** (R7): it needs a squashfs writer plus the AppImage runtime binary: a second download and a second
  format. A tar.gz with `run.sh` gives the same "unpack and run" on a Deck; AppImage is noted for after (§10).

### 3d. Packaging on the container

Nothing heavy runs: no Electron launch, no wine, no electron-builder (it would bring about 300 npm packages and
downloads of its own; everything it does here is renaming files and writing an archive). No archive library and no
zip64 (R7). Nothing blocks the backend's event loop: the tar goes through `zlib.createGzip` in a stream pipeline,
large entries are inflated through `createInflateRaw`, and no `*Sync` zlib call touches an entry over 1 MiB.

1. **Electron cache** (`desktop/cache.ts`): the zip for each platform (`electron-v45.7.0-win32-x64.zip`,
   `…-linux-x64.zip`) from the GitHub release, downloaded once into `$XDG_CACHE_HOME/thirdlight/electron/<version>/`
   (default `~/.cache/thirdlight/electron/…`; backend config `desktopCacheRoot`; never the repo, never `/tmp`),
   written as `<name>.part` and renamed only when its SHA-256 equals the **pinned** value in `electron-pin.json` (the
   release's `SHASUMS256.txt` is read once at 58.0 to fill it; a download is checked against the repo's pin, not
   against a list fetched beside it). A cached file is hashed again before each use (about 110 MB, under a second).
   A mismatch deletes the file and refuses `desktop_electron_checksum`.
2. **Archives**: `backend/src/zip-read.ts` is reused (`ZipEntry` gains `externalAttrs` and a raw-bytes accessor);
   the cached Electron zip is read into one buffer per platform, one platform at a time (about 110 MB, accepted).
   The backend's zip writer gains a chunk sink: `zipDirectory` uses a memory sink (stored, bytes identical, its route
   untouched), the packager a file sink (raw copy of an already-deflated entry with its CRC, deflate for the rest,
   unix modes, UTF-8 names, refuses past 4 GiB or 65,535 entries by name). `desktop/tar-write.ts` is a ustar writer
   (modes, the 155+100 name split, refuses longer paths by name). The Electron zip is **never unpacked on disk**: its
   entries are copied into the output archive (raw for zip → zip; inflated for zip → tar.gz), with `electron(.exe)`
   renamed.
3. **Assembly** (`desktop/assemble.ts`), per platform, from a published export folder:
   - Windows: `<Game>/<Game>.exe`, Electron's files, `resources/app/{package.json, main.cjs, app.json}`,
     `resources/app/game/…` (the export, byte for byte), `flags.txt`, `README.txt` (extract the whole zip before
     running; "Unblock" in the zip's Properties before extracting avoids SmartScreen per file; otherwise "More info →
     Run anyway").
   - Linux: §3c.
   - `package.json` names `main.cjs` and the game; `app.json` = `{ projectId, name, revision, buildId, debug,
     shellVersion }`. `default_app.asar` is left out. Plain `resources/app`, no asar, fuses unflipped (R4).
   - The game name: the project's name, filtered to `[A-Za-z0-9 _-]` (Windows-safe, ≤ 64), else the project id.
4. **Output and pruning** (`desktop/prune.ts`): `<exportRoot>/desktop/<projectId>@r<revision>-<platform>.<zip|tar.gz>`
   beside the export folders, written to a temp name and renamed; a failed build deletes its temp file. After a
   build only the newest N (§7b Q2, default 1) per project and platform are kept; the rest deleted, and each deleted
   size reported.
5. The packager checks the game folder's `outputDigest` against its `export-meta` before copying (the game bytes in
   the build are the scanned export's) and runs the **shell scan** on the shell's own files: patterns a, b and i of
   `scan.ts` (authoring and preview origins, token values) plus `http://`/`https://` literals outside one allowlist
   (Electron's release URL lives in the packager, never in the shell). The game scan is not run again and does not
   see the shell.

Sizes (Electron 45 zips are about 110 MB each, about 280 MB unpacked; 58.0 measures the pinned ones): a desktop build
is about 110 MB plus the export, per platform; the cache holds about 220 MB; with N = 1 a project holds at most
2 × (110 MB + export). `df -h /` is read before and after 58.0's download and at the close.

### 3e. Route and editor

- **Route**: `POST /api/v1/admin/projects/:id/export` takes `{ desktop?: { platforms: ('windows-x64' |
  'linux-x64')[] } }` (empty body as today); the export runs, then each platform is packaged in the same request.
  The answer adds `desktop: [{ platform, file, bytes }]` and `pruned: [{ file, bytes }]`; a packaging failure keeps
  the web export and answers `desktop_package_failed` with the platform named. `GET …/exports` lists desktop builds
  (`desktop: [{ file, platform, revision, bytes, mtimeMs }]`); `GET …/exports/desktop/:file` sends one with
  `createReadStream(file).pipe(res)` and `Content-Length` (never in memory). Admin scope as today; not on MCP (R6).
- **Editor**: File → Export game… gains **Desktop**: a checkbox per platform ("Windows", "Linux and Steam Deck"),
  unchecked the first time, then the dialog remembers the last choice (§7b Q1); after the export the dialog lists
  each build with its size and a **Download** button (the file route, saved as a file), and what was pruned.

### 3f. Pins and boundaries

- One `backend/src/desktop/electron-pin.json`: `{ version: '45.7.0', files: { <zip name>: <sha256> } }`, read by
  the packager and by `tools/check-deps.mjs`, which fails when it is malformed or the shell's declaration file names
  another version. No second literal of the version anywhere.
- No `electron` npm package: the shell's types are a small declaration file of the calls it uses, each copied from
  the pinned release's `electron.d.ts` (a release asset), with that file's version and SHA-256 named in its header
  (R5).
- `tools/check-boundaries.mjs`: `packages/desktop-shell/src/**` imports only `electron`, `node:*` and its own files;
  nothing imports the shell.

## 4. Format and protocol additions (add-only; reviewed)

| # | What | Where | Version step |
|---|---|---|---|
| X1 | `desktop: { platforms }` in the export route's body | `admin-routes.ts` body parser | none: absent = today's web export only |
| X2 | `desktop[]` and `pruned[]` in the export answer; `desktop[]` in the exports listing | route answers, editor client | none: added fields |
| X3 | `GET /api/v1/projects/:id/exports/desktop/:file` | `project-routes.ts` | new route |
| X4 | A desktop build's `resources/app/app.json` (`projectId`, `name`, `revision`, `buildId`, `debug`, `shellVersion`) and `flags.txt` (one switch per line, `#` comments) | the build | `shellVersion` 1; the shell refuses another |
| X5 | `desktopCacheRoot` backend config | `backend/src/config.ts` | none: absent = the XDG cache default |

No project, scene, content or export-folder format changes; the export zip download's bytes do not change.

## 5. Items (the contract)

Tests are unit tests in Node: real files on disk, a real backend over HTTP, small real zips made in the test (a fake
"Electron" zip of a few files with an `electron`/`electron.exe` entry; the real 110 MB zips are never used in tests);
they assert files, bytes, modes and counts, never time. Electron is never launched on this host (no display).

| Item | Builds | Proven by |
|---|---|---|
| 58.0 | **Opening.** three.js check (assess only); `df -h /` before and after; D-block reserved. Electron 45.7.0 confirmed newest stable 45; the two zips downloaded once to the cache (sizes, entry counts, zip64 or symlinks inside: none expected), their SHA-256 from `SHASUMS256.txt` into `electron-pin.json`; every switch name of §3b checked against Chromium 156 and Electron 45's docs; `electron.d.ts` of 45.7.0 read for the calls used. | the decision log and Results (sizes, hashes, switch names); no code |
| 58.1 | **The shell** (`packages/desktop-shell`): `serve.ts`, `switches.ts` (defaults, `flags.txt`, one merged `enable-features`, `hasSwitch` skip, the two `--tl-` flags), `policy.ts` (navigation, windows, permissions, the webRequest deny-list), `shell-config.ts`, `main.ts` wiring; esbuild into `dist/shell/main.cjs` at `npm run build`; the boundary rule; `serve-dir.ts`'s `handler` option for boot check test 5. | unit: `serve.ts` answers a file with its type and every header (COOP, COEP, CORP, nosniff, CSP), and the same headers on 404 and 405; refuses `..`, encoded `%2e%2e`, absolute, NUL, a symlink out of the root, POST (counts of refusals, no bytes outside served); `/` is `index.html`; `switches.ts` lists for win32 and linux, one `enable-features` list, a `flags.txt` value overriding a default, `--tl-no-default-gpu-flags` leaving none; `policy.ts` refuses navigation off-origin, new windows, `geolocation`, `https://` and `file://` requests, allows `fullscreen`/`pointerLock` and `wss://`; the bundle imports nothing but `electron` and `node:*` (read from esbuild's metafile). Boot check test 5 green through `serve.ts` (the CSP and isolation headers in Chromium) |
| 58.2 | **Archive pieces**: the zip writer's chunk sink (memory sink for `zipDirectory`, file sink, raw copy, unix modes), `desktop/tar-write.ts` through `createGzip`, `externalAttrs` and the raw-bytes accessor in `zip-read.ts`. | unit on real files: a zip written to a file then read back holds the same bytes and modes; a raw-copied entry keeps its CRC; `zipDirectory` gives today's bytes for a fixture export; a tar.gz read back by Node's `zlib` + a 30-line ustar reader in the test keeps each mode; a 101–255 character path split right, a longer one refused by name |
| 58.3 | **Cache, assembly and pruning** (`desktop/cache.ts`, `assemble.ts`, `prune.ts`): download to `.part`, pinned-hash check, rename, re-hash on use; Windows and Linux layouts, renamed binary, modes from `externalAttrs`, `package.json`, `app.json`, `flags.txt`, game copy with the `outputDigest` check, `run.sh`, `.desktop.in`, `README.txt`, the shell scan, output naming, temp file removed on failure, keep-N pruning. | unit, a local HTTP server in the test serving a small file: a right hash is cached and reused (one request for two builds); a wrong hash leaves no file and refuses `desktop_electron_checksum`; a cut download leaves only `.part`, the next run starts again. Each platform's archive lists exactly the expected tree (the fake Electron's files, `<Game>.exe` / `<game>`, `resources/app/…`, the game files with equal SHA-256 to the export); no `default_app.asar`; `run.sh` and the binary 0755, `chrome-sandbox` 0755, other modes as in the source zip; a token planted in a shell file refuses the build and leaves no temp file; an export whose files differ from its `outputDigest` is refused; three builds leave one per platform and report two pruned with their sizes |
| 58.4 | **Route**: X1–X3, X5; packaging after the export in the same request; listing and the file download. | unit over HTTP against a real backend (the cache pre-filled with a fake Electron zip and its pin overridden in the test's config): export with both platforms answers two files with sizes; the listing names them; the download sends the same bytes with `Content-Length`; a bad platform refused; a project token refused as today; an export without `desktop` answers as today (field absent) |
| 58.5 | **Editor**: the Desktop checkboxes (unchecked at first, last choice remembered), packaging state, the build list with sizes, Download, pruned list. | unit on the session model: the dialog sends the chosen platforms in the body and offers the last choice next time; the list shows the answer's builds and sizes. Look **unverified** until the owner uses it |
| 58.6 | **Docs**: manual `guides/desktop-export.md` (Windows: extract the whole zip, Unblock, SmartScreen; Linux: unpack, `run.sh`, the sandbox fallback; Steam Deck: add as a non-Steam game, "Gamepad" layout, press a button once, Game Mode, saves folder; `flags.txt`, the two `--tl-` flags and the two things to try; no claim that inspection is locked), `guides/export.md` and `getting-started/first-export.md` link it (export.md keeps "MCP has no export tool"); charter row; register row; `docs/environment.md` names the cache folder and its size. | the docs check; the build on Windows, Linux and the Deck is **unverified** until the owner runs it (§8) |

## 6. How this phase is run

One branch `phase-58` from main; merged after one `tools/gate.sh check` (lean run). New code lives in
`packages/desktop-shell` (the shell) and `backend/src/desktop/` (the packager); `admin-routes.ts` (429 lines),
`project-routes.ts` (296), `exports.ts` (131) and `zip-read.ts` (92) grow by tens of lines; MCP is not touched; no
file passes 2,000 lines and no ratchet unit grows. The Electron zips are downloaded once (58.0) into the cache, never
into the repo or a worktree; the worktree, branch and its build output are removed after the merge.

**Estimate** (agent time, unmeasured): about a day. Largest: 58.1, 58.3. Gate time: one or two checks. Disk: the
cache about 220 MB (kept, it is the build's input), one build per project and platform, test archives a few MB
(deleted by the tests).

## 7. Questions

### 7a. For the independent reviewer (format, protocol and security; its verdict is followed)

Verdict 2026-12-13: approve with changes; each ruling below is applied in §3–§6.

1. **R1 — origin and storage.** Default: one standard, secure scheme `tlgame://game` (fetch, CORS, stream, code
   cache), the profile folder per project id so storage is per game while the origin is fixed. Alternatives: `file://`
   with relaxed flags; a localhost HTTP server in the main process. **Ruling: approved**; never `bypassCSP` or
   `allowServiceWorkers`; also `app.setName(<game>)` before `ready`.
2. **R2 — headers and CSP.** Default: COOP/COEP/CORP and a strict CSP header added by the shell, the same handler
   serving the boot check. Open: `worker-src blob:`; the CSP in the web export too; SharedArrayBuffer by a feature
   switch. **Ruling: approved with a wider CSP** (blob/data for workers, images, fonts, media, connect; §3b);
   desktop-only; isolation only, no feature switch (the game falls back).
   Fix batch 5: `'unsafe-eval'` only when the build ships the Basis transcoder, reviewer's call.
3. **R3 — sandbox and Linux GPU.** Default: sandbox on, `--no-sandbox` only where namespaces are restricted;
   `enable-unsafe-webgpu` + `enable-features=Vulkan` + `ignore-gpu-blocklist`. **Ruling:** sandbox on, `--no-sandbox`
   as fallback on four named checks (§3c); `run.sh` `cd`s to its real folder and `exec`s; no AppArmor note;
   `chrome-sandbox` 0755. GPU: keep the three, `ozone-platform=x11`, no `use-angle=vulkan`, one merged
   `enable-features`, skip what the command line sets; `flags.txt` with `--tl-no-default-gpu-flags` and
   `--tl-gpu-info`.
4. **R4 — plain folder, fuses unflipped.** Default: `resources/app` as a plain folder, fuses as shipped.
   **Ruling: approved**; docs never claim devtools or inspection is locked in a non-debug build (`--inspect` works).
5. **R5 — the pin without the npm package.** Default: a version and hash table, a hand-copied declaration file.
   **Ruling:** hand-copied declaration file, no `electron` npm package; one `electron-pin.json` (`version`,
   `files: {name: sha256}`) read by the packager and check-deps; no second pin literal.
6. **R6 — export over MCP.** Default: admin scope, an MCP `tl_export` with the owner's token. **Ruling:** admin
   scope only; `tl_export` cut (§10); `export.md` keeps "MCP has no export tool".
7. **R7 — archives.** Default: own streaming zip/tar.gz code, the export download moved onto it. **Ruling:** own
   code, much smaller: no library, no zip64, tar.gz for Linux, no AppImage; reuse `zip-read.ts` (`externalAttrs`, raw
   bytes; one ~110 MB buffer per platform, one at a time); one zip writer with a chunk sink (memory for
   `zipDirectory`, bytes identical, route untouched; file for the packager); desktop downloads by `createReadStream`
   with `Content-Length`; Linux modes from `externalAttrs`; never block the event loop (§3d). The packager lives in
   `backend/src/desktop/`; the shell package holds only the shell. Also: `session.webRequest` a deny-list; `serve.ts`
   without Range, a wider type table, headers on 404/405; boot check by a `handler` option, `serve-dir.ts` not moved;
   Deck and Windows README lines (§3c, §3d); debug lines to stdout only, `crashReporter` never started.

### 7b. For the owner (what he would notice; the default stands if unanswered)

1. **Which platforms an export builds.** Default: Desktop boxes unchecked at first, the dialog remembers the last
   choice (a plain export stays as fast as today; each checked platform adds about a minute and 110 MB).
2. **How many desktop builds are kept.** Default: keep the newest 1 build per game and platform. Each is about
   110 MB plus the game and the host's disk is shared; an older build can be made again at any time from its export
   and the cached Electron. Older ones are deleted when a new one is made, and the dialog says what was deleted.
3. **Window at start.** Default: fullscreen on every platform (the Deck's Game Mode always is); F11 or Alt+Enter
   switches to a window; Esc stays with the game.
4. **Name and icon.** Default: the folder, the program and the window are named after the project; the program
   keeps Electron's icon (a game's own icon on the `.exe` needs a Windows resource editor: noted for after).
5. **Linux form and quitting.** Default: Linux and the Deck get a folder in a `.tar.gz` with `run.sh` (no AppImage
   single file); a game quits by closing the window, Alt+F4 or Steam's Exit (a script "Quit to desktop" call is
   noted for after).

## 8. Risks

- **Unverified on target.** Electron cannot be launched on this host: the window, WebGPU, fullscreen, saves and pads
  are first seen on the owner's Windows PC, Linux machine and Deck. The handler and headers are exercised in Chromium
  through the boot check; the wiring in `main.ts` is not.
- **WebGPU on Linux and the Deck.** Chromium 156's WebGPU on Linux is rolled out by GPU; the Deck's AMD APU is not
  confirmed on, and the switches may not be enough with older Mesa. If the adapter is missing the page shows its
  start error; the answer is a line in `flags.txt` (remove `Vulkan`, add `--use-angle=vulkan`; `--tl-gpu-info` shows
  why), not engine work. Chromium 156 is newer than the browsers three r187 was tested with; a WGSL or feature
  difference shows as a start error the owner reports.
- **The CSP.** A load path the CSP does not cover (a scheme or source missed) fails only in the desktop build;
  the boot check serves through the same handler, so a path the boot scene uses shows there, others when played.
- **Steam Deck Game Mode.** gamescope may size the window before fullscreen takes (the window is fullscreen at
  creation); the shortcut's layout may be "keyboard and mouse" until the owner picks "Gamepad", and the pad appears
  only after its first button press; Steam's Exit sends SIGTERM (handled, §3b). README covers all three.
- **Linux sandbox.** Ubuntu 24.04+ restricts user namespaces: the fallback runs without Chromium's sandbox, and
  `run.sh` says so (reviewer accepted, R3).
- **Windows warnings.** An unsigned `.exe` from a downloaded zip gets SmartScreen's "unrecognized app" and some
  antivirus heuristics flag fresh unsigned Electron builds; the README's "Unblock" step helps, signing needs a
  certificate (noted for after).
- **Memory while packaging.** The Electron zip is read whole (about 110 MB, one platform at a time) in the backend;
  large entries inflate through streams so the event loop is not held.
- **Disk.** About 220 MB cache plus one build per project and platform; the host is shared. Pruning bounds it; a
  failed build leaves no temp file; `df -h /` before and after 58.0 and at the close; the editor shows sizes.
- **Request length.** Packaging two platforms in the export request takes tens of seconds (the first download a few
  minutes on a slow link); the editor shows "Packaging…" and the route has no shorter timeout than the export.
- **Saves lost on a hard kill.** `localStorage` is flushed on quit, blur and hide; a power cut mid-game can still lose
  the last writes (as in a browser).
- **Electron support window.** 45 is supported until 48 ships (about six months); a newer major is an owner-approved
  pin change like three's.

## 9. Decision log

- 2026-12-13 (lead): plan drafted from the read in §2; Electron 45.7.0 (newest stable major at writing, Chromium 156);
  no macOS; no electron-builder, wine or AppImage (dependency weight, a second tool chain); Linux as tar.gz for file
  modes; the Electron zip copied entry by entry, never unpacked on disk; the player app left for after.
- 2026-12-13 (reviewer): approve-with-changes; applied: R1–R7 rulings (§7a); wider desktop-only CSP; packager moved
  to `backend/src/desktop/`, `zip-read.ts` reused, writer chunk sink (export zip bytes and route untouched);
  `electron-pin.json`; `ozone-platform=x11`, `flags.txt`; `tl_export` cut to §10; items cut to seven (old 58.2 merged
  into 58.4, now 58.0–58.6); §7b Q1/Q2 defaults changed.

- 2026-12-13 (owner): plan APPROVED; all five §7b defaults stand; build it.
- 58.0: three r187 is still the newest release (npm 2026-12-13): nothing to assess.
- 58.0: Electron 45.7.0 still the newest stable (releases.json: 45.7.0 2026-12-09, Chromium 156.0.8078.129, Node 24.23.0); pin kept.
- 58.0: pin hashes read from the release's `SHASUMS256.txt` and checked against the downloaded zips (`sha256sum -c`: OK); `electron-pin.json` holds only `version` and `files`.
- 58.0: check-deps reads the pin (exact version, one SHA-256 per platform zip, nothing else) and, from 58.1, the declaration file's version.
- 58.0: every §3b switch is in Chromium 156.0.8078.129's source: `enable-unsafe-webgpu`, `ignore-gpu-blocklist` (gpu_switches.cc), `ozone-platform` (ozone_switches.cc), `use-angle` (gl_switches.cc), `enable-features` (base_switches.h), feature `Vulkan` (gpu_finch_features.cc, off by default off Android), `no-sandbox` (sandbox/policy/switches.cc); none dropped. Electron's switch page documents only `no-sandbox` of them and says nothing on a repeated `appendSwitch`, so the one merged `enable-features` stays.
- 58.0: `electron.d.ts` 45.7.0 (SHA-256 f7116da685b696493dbb24cc00d9dc62fcd36c388b7ce04740f37a05bdf29e6f, in SHASUMS256.txt) holds every call the shell uses (protocol.registerSchemesAsPrivileged/handle, app.setName/setPath/getPath/commandLine.appendSwitch/hasSwitch/requestSingleInstanceLock, Menu.setApplicationMenu(null), will-navigate/will-redirect/will-attach-webview/before-input-event, setWindowOpenHandler, setPermissionRequestHandler with `fullscreen`/`pointerLock`, webRequest.onBeforeRequest, flushStorageData); the privileges list has `corsEnabled`, `stream`, `codeCache`.
- 58.0: neither zip holds zip64 records, symlinks or directory entries; all entries deflated; the Linux zip carries unix modes (host 3; `electron`, `chrome-sandbox`, `chrome_crashpad_handler`, three `.so` 0755), the Windows zip host 0. Both have under 4,096 entries, so `zip-read.ts`'s bound holds.
- 58.1: the bundle goes where §3a says (`packages/desktop-shell/dist/shell/main.cjs`, git-ignored with every `dist/`), built by `tools/desktop-shell.mjs` (shared by `build.mjs` and the metafile test); the build fails when the bundle leaves anything but `electron` and `node:*` external.
- 58.1: the boundary row gives the shell `electron` and `fs`, `fs/promises`, `path`, `stream`, and a `noLeaf` flag: it may not import even `@thirdlight/shared`; the package has no exports map, so nothing can import it.
- 58.1: check-deps now requires `packages/desktop-shell/src/electron.d.ts` and its header's version to equal the pin.
- 58.1: a switch the command line sets wins over both the default and `flags.txt` (logged); the two `--tl-` flags are read from `flags.txt` or the command line; another `--tl-` name is ignored with a log line.
- 58.1: `setPermissionCheckHandler` gets the same two-permission rule as the request handler (Electron's docs: both are needed).
- 58.1: a missing or bad `app.json` prints one line to stderr and exits 1 even without debug: the build is broken, not the game.
- 58.1: `serveRequest` checks the host only when given one (the shell gives `game`; the boot check serves on 127.0.0.1); test 5 also asserts `crossOriginIsolated` (the headers take in Chromium).
- 58.2: the writer is `backend/src/zip-write.ts` (`ZipWriter` over a `ZipSink`, `memoryZipSink`, `fileZipSink`); an entry is a ready payload (`storedPayload`, `deflatedPayload` on the thread pool, or raw bytes from `zipRaw` with their CRC), so writing stays synchronous and the file sink writes queued chunks asynchronously on `flush` (the packager flushes per entry).
- 58.2: an entry with a mode is written as made on unix (host 3, mode in the high 16 bits); without one it is byte for byte the old export zip (fixture zip: 71,686 bytes, its SHA-256 recorded before the change and asserted after). `zipDirectory` now refuses a 65,536th file instead of writing a wrapped count.
- 58.2: ustar holds 155 + 1 + 100 = 256 bytes, so "longer" means past what a split can hold (refused by name); entries carry an `mtime` the caller gives (default 0); a body that gives other than its size fails the write.
- 58.2: the backend's Node edges gain `fs/promises`, `stream`, `stream/promises` (own commit).
- 58.3: the packager reads the pin from `<engineRoot>/packages/backend/src/desktop/electron-pin.json` when it packages (the backend runs bundled, so the file is read where the engine is installed).
- 58.3: `app.json`'s `shellVersion` is read from the shell bundle being copied (`var SHELL_VERSION = n;`), refused when absent: no second copy of the number in the packager.
- 58.3: the export check hashes every file of the folder except the exporter's `EXPORT_FILES_OUTSIDE_DIGEST` (`meta.json`, `network.json`); a changed or extra file refuses `desktop_export_mismatch`.
- 58.3: the shell scan covers every file the packager adds (main.cjs, package.json, app.json, flags.txt, README.txt, run.sh, .desktop.in); the URL allowlist is the shell's own deny-list patterns `http://*/*`, `https://*/*`.
- 58.3: the Linux folder and program are the Windows name lower-cased with `-` for spaces (`My Game` → `my-game`).
- 58.3: a cut download leaves `.part` and answers `desktop_electron_download`; the next build overwrites it. A cached zip that fails its re-hash is deleted and refused; the next build downloads it again. One download per file at a time.
- 58.3: the tar.gz has no directory entries and mtime 0; game files 0644, a release entry without a unix mode 0644; `flags.txt` ships as comments only (removing Vulkan is `--tl-no-default-gpu-flags` plus the other three defaults, since `enable-features` lines merge).
- 58.4: `DESKTOP_PLATFORMS` and the body parser `parseAdminExportRequest` live in protocol (the wire's values, one list for the backend and the editor); `desktop.platforms` is 1–2 known names, none repeated, unknown fields refused.
- 58.4: a packaging failure answers 503 `desktop_package_failed` with `platform` and `reason` (the inner code, e.g. `desktop_electron_checksum`) beside `outputDir`, `revision`, the builds made before it and `pruned`; a Problems line is recorded. The platforms after the failing one are not tried.
- 58.4: the listing always carries `desktop` (an empty list when none); the download is project scope like the export zip download; a name that is not this project's build is 404.
- 58.4: `desktopCacheRoot` comes from `THIRDLIGHT_DESKTOP_CACHE`; `desktopElectronPin` is a test-only config seam (like `timeouts`), absent in production.
- 58.4: the project's name for the build is the registry's (`service.scan()`), else its id.
- 58.5: the desktop choice is remembered once per browser (`thirdlight.export.desktop`), not per project: the platforms are the owner's machines, not a game's.
- 58.5: the dialog also lists the desktop builds already on the server (the exports listing) with sizes and Download, read when it opens and after each export.
- 58.5: a build downloads as a blob through the bearer-token route, like the export zip (an anchor cannot carry the token); a 160 MB build is held in the tab's memory once while it saves.
- 58.5: the session test sends the deployment's page origin from a fetch wrapper (the test backend binds a random port); the backend, export, packaging and files are real.
- 58.6: the guide is `manual/guides/desktop-export.md`, linked from `export.md` (which keeps "MCP has no export tool"), `first-export.md` and the manual's contents; `THIRDLIGHT_DESKTOP_CACHE` in `deployment.md` and `environment.md`; the charter row widened with a register row; the design page unchanged (desktop builds sit on no voxel foundation of its §6); no generated reference page changed.

## Progress

| Item | State |
|---|---|
| 58.0 | done — three r187 newest, D1450–D1499, Electron 45.7.0 zips cached and pinned (SHASUMS256.txt), switches and d.ts checked, check-deps reads the pin, faf396653 |
| 58.1 | done — packages/desktop-shell (serve, switches, policy, shell-config, main), bundle + metafile check, boundary row, boot test 5 through serve.ts (5/5 green, isolated), aa3914319 |
| 58.2 | done — zip-write.ts (chunk sink, memory/file sinks, raw copy, unix modes; zipDirectory bytes unchanged), zipRaw + externalAttrs, desktop/tar-write.ts via createGzip, 3a2433bfb |
| 58.3 | done — desktop/cache.ts, assemble.ts, prune.ts, texts.ts; fake-zip tests on disk and a local server (11/11), 91b02a29d |
| 58.4 | done — export route `desktop.platforms`, answer `desktop`/`pruned`, listing `desktop`, streamed download; route tests over HTTP (4/4); real builds Windows 158.4 MB, Linux 124.0 MB, 26a29d736 |
| 58.5 | done — Desktop boxes (none first, last choice remembered), builds with sizes + Download, pruned, failure with platform/reason, server's builds listed; session tests over HTTP (6/6); look unverified, 8a8adbdf5 |
| 58.6 | done — manual guide desktop-export.md (Windows, Linux, Deck, flags.txt, saves, sizes, pruning, no macOS, not a lock), links, deployment/environment cache, charter + register rows; builds on target unverified, 9dbf72fb3 |

## Results

**58.0** (2026-12-13). `df -h /` 12 G free before and after (the cache is 0.28 GB).

| Zip (Electron 45.7.0) | Bytes | Entries | Unpacked | Largest entry | SHA-256 |
|---|---|---|---|---|---|
| `electron-v45.7.0-win32-x64.zip` | 158,514,720 | 73 | 374.9 MB | 250.8 MB (`electron.exe`) | `911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82` |
| `electron-v45.7.0-linux-x64.zip` | 124,016,222 | 72 | 287.4 MB | 235.3 MB (`electron`) | `12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d` |

Both zips are larger than §3d's estimate (110 MB): a desktop build is about 160 MB (Windows) or 125 MB (Linux, as
tar.gz about the same) plus the export, and one zip read whole is that much memory while packaging.

**58.3/58.4** (2026-12-13). One real assembly per platform from the cached 45.7.0 zips and a 6-file stand-in export
(deleted after): Windows `.zip` 158,438,050 bytes (83 entries, `<Game>.exe` present); Linux `.tar.gz` 123,964,845
bytes (84 entries, 287.4 MB unpacked; program, `run.sh`, `chrome-sandbox` 0755). A build is about the release zip's size
plus the export. `df -h /` 17 G free before and after.

## 10. Left out, noted for later

- **A reusable player app**: one installed Electron "Thirdlight Player" that opens any plain web export (a folder or
  a zip), so a desktop build need not carry Electron each time (owner 2026-12-13: later).
- **An MCP export tool** (`tl_export`): cut by the reviewer (R6); export stays an admin route the editor calls.
- AppImage (one-file Linux build) and a Flatpak; a Steam depot layout and the Steamworks SDK (achievements, overlay).
- A game's own icon and version info on the Windows `.exe` (a PE resource writer), and code signing for Windows.
- A script call to quit to the desktop (`ctx.app.quit()`, a no-op in a browser) and a desktop settings page
  (resolution, window mode) owned by the game.
- Flipping Electron's fuses and an asar with integrity checks (R4 keeps them off).
- macOS: not planned (owner 2026-12-13: Mac players use the browser).
