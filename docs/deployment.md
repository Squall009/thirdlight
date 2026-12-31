# Deployment

Thirdlight runs as plain Node processes inside the owner's Proxmox LXC. No
containers, no reverse proxy required. Everything below is what the
repository actually does today; the commands are the ones the tests run.

This page is about running the server: requirements, starting it, the
service, a reverse proxy, the owner token, the MCP connection, backup and
restore, upgrading and verification. Building games with it — the editor,
projects, scenes, scripts, every feature — is in the
[manual](manual/index.md).

## Requirements

- Node 22.15 or later in 22 (`engines.node` `^22.15.0`: zstd in `node:zlib` arrived in 22.15; the LXC has v22.22.1), git.
- This shell exports `NODE_ENV=production`, which makes npm skip dev
  dependencies. Install with:

```sh
NODE_ENV=development npm ci --include=dev
```

Importing FBX needs Blender on the server: `THIRDLIGHT_BLENDER` (default
`blender` on `PATH`; this LXC has Blender 5.2.2 in `/usr/local/bin`, which the
systemd unit's default `PATH` includes). How assets are stored, imported and
streamed: [Assets](manual/features/assets.md).

Desktop builds (the export dialog's **Desktop** boxes) download Electron's
release zips once into `THIRDLIGHT_DESKTOP_CACHE` (default
`$XDG_CACHE_HOME/thirdlight/electron`, else `~/.cache/thirdlight/electron`;
about 280 MB, never the repo or `/tmp`), checked against the engine's
`electron-pin.json`; the builds go to the export root's `desktop/`, the newest
per game and platform kept. The server needs outbound HTTPS to GitHub's
releases for the first build of each platform. How players run them:
[Desktop export](manual/guides/desktop-export.md). The dialog's **Dedicated
server** boxes do the same with Node's releases from nodejs.org (the folder
`node/` in there when the variable is set, else `thirdlight/node` in the cache
folder; 30 to 60 MB a platform, checked against `node-pin.json`). They are for
whoever runs a game's server, on any machine:
[A dedicated server](manual/guides/dedicated-server.md).

**Baking.** "Bake lighting" runs in the editor page on its WebGPU renderer
(an agent's `tl_bake_lighting` asks the connected editor, else the headless
one): the server needs no bake host. What a bake does:
[Lighting](manual/features/lighting.md#baked-lighting).

## Start

```sh
npm start                      # = node tools/start.mjs
```

On the first run this builds `dist/` if needed (the editor, the Play bundles,
and `dist/export-engine/`, the engine sources frozen at build time that every
export bundles from, so an export never reads the source tree and always
matches what Play serves), creates the data root
`~/thirdlight` (projects under `projects/`, exports under `exports/`,
backups under `backups/`), writes the owner token to
`~/thirdlight/owner-token` (mode 0600) and starts the backend on ports 8501
(editor + API) and 8502 (play preview). It prints:

```
Thirdlight is running.
  editor:   http://127.0.0.1:8501/#token=<token>
  projects: /home/dadmin/thirdlight/projects
  backups:  /home/dadmin/thirdlight/backups
  token:    /home/dadmin/thirdlight/owner-token
  MCP:      THIRDLIGHT_AUTHORING_ORIGIN=... THIRDLIGHT_MCP_TOKEN=<the token> node .../mcp.mjs ...
```

Open the printed URL. On a terminal it carries the token
(`#token=...`); when the output is not a terminal (systemd, a log file) the
token is left out and the page asks for it once. The browser stores the token in localStorage; after
that `http://127.0.0.1:8501/` is enough. Ctrl+C stops the backend cleanly
(projects are released for the next start).

Options: `--data-root DIR`, `--port N`, `--preview-port N`, `--build`
(rebuild `dist/` first), `--host HOST`, `--backups DIR` or `off`
([Backup and restore](#backup-and-restore)).

**Reaching it from another machine.** The backend allows only exact
origins and the play preview embeds the editor origin, so the browser must
use the origin the backend was started with. Start with the name or address
the browser will use:

```sh
node tools/start.mjs --host 192.168.1.20
# open http://192.168.1.20:8501/#token=<token>
```

This binds 0.0.0.0. There is no TLS and one shared owner token: keep it on a
trusted LAN.

## Run it as a service (systemd)

`deploy/thirdlight.service` runs the start script as `dadmin` at boot,
restarting on failure. It is installed on this LXC (`Pi-CT`, 10.0.10.223):

```sh
sudo cp deploy/thirdlight.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now thirdlight
systemctl status thirdlight            # state
journalctl -u thirdlight -n 50         # the printed editor URL (without the token)
sudo systemctl restart thirdlight      # after a rebuild
```

Why it stopped is in the journal: the backend logs the signal it closes on
(`SIGTERM received; closing`, `closed (SIGTERM)`) and an uncaught error's
kind (`fatal uncaughtException: TypeError: …`); the start script logs how the
backend ended (`the backend was killed by SIGKILL; exiting 137`). A backend
killed by a signal the start script did not forward (an out-of-memory kill, a
crash, a V8 heap out of memory) makes it exit 128 + the signal's number, so
`Restart=on-failure` restarts it; a stop it forwarded exits 0.

Edit `--host` in the unit if the address browsers use changes. The editor
is then at `http://10.0.10.223:8501/` (token from
`~/thirdlight/owner-token`). The journal never gets the token. Builds
before 2026-09-23 printed it there; if yours did, rotate the token (see
below).

## What the browser keeps

The editor's scripts, workers, icons and decoders come from an address that
names their build (`/editor-build/<digest>/…`), so the browser keeps them and
a reload brings only the page and the project's data. A rebuild gives them a
new address: reload the page after it, there is no cache to clear. Play's
scripts are kept the same way (`/play-build/<digest>/…`).

Scripts, JSON and WebAssembly go out compressed: brotli where the browser
takes it (over https and on localhost), else gzip. A proxy in front needs no
compression of its own.

## Behind a reverse proxy

The backend accepts only the exact origins it was started with, and the
play preview is isolated from the editor by origin, so a proxy needs **two
hostnames**: one forwarded to the editor port (8501, WebSocket upgrades
included) and one to the preview port (8502). Tell the start script the
public origins the browser will use:

```sh
node tools/start.mjs --origin https://editor.example --preview-origin https://play.example
```

A single proxied hostname cannot work: the editor's requests arrive with
the proxy's origin and are refused with `bad_origin`, and the preview
iframe must load from a different origin than the editor.

## The owner token

There is exactly one token. It is the `Authorization: Bearer` credential
for the editor, the MCP server and the admin routes.

**No token on your own network.** `--trusted-networks 10.0.0.0/16,127.0.0.1`
(env `THIRDLIGHT_TRUSTED_NETWORKS`) lets requests from those IPv4 ranges in
without a token, and the editor served to them never asks for one — useful
with throwaway browser profiles. Behind a reverse proxy add
`--trusted-proxies <proxy IP>` (`THIRDLIGHT_TRUSTED_PROXIES`): for requests
from the proxy only the client address it forwards in `X-Forwarded-For`
counts (the rightmost one that is not a listed proxy); a proxied request
without that header needs the token. Everything else still needs the token,
and the Origin allowlist still refuses other sites and Play-preview code.
Only for a single-user install that is not reachable from the internet —
anyone on a trusted network is treated as the owner. This LXC's unit trusts
`10.0.0.0/16` and itself, with the proxy `10.0.30.201`. Rotate it by deleting
`~/thirdlight/owner-token` and restarting (browsers then ask for the new
one; the picker has "Forget the access token in this browser").

## MCP (coding harness)

The MCP server is `dist/mcp-adapter/mcp.mjs` over stdio. Register it once,
for every project, in Claude Code's user scope:

```sh
claude mcp add --scope user thirdlight -- sh -c 'THIRDLIGHT_MCP_TOKEN=$(cat ~/thirdlight/owner-token) THIRDLIGHT_AUTHORING_ORIGIN=http://127.0.0.1:8501 exec node /home/dadmin/projects/thirdlight/dist/mcp-adapter/mcp.mjs'
```

Without `THIRDLIGHT_PROJECT_ID` the server works on the folder project the
harness runs in: on the first tool call it asks the backend which registered
project holds the nearest `thirdlight.json` at or above its working folder
(so a session in `~/projects/my-game/src` works on `my-game`). This needs the
harness and the backend on the same filesystem. Outside any project folder,
or in a folder the backend does not know, the tools return an error saying
what to do. Setting `THIRDLIGHT_PROJECT_ID=<id>` pins the server to one
project instead (needed for projects in the data root).

Optional: `THIRDLIGHT_MCP_CLIENT_ID` (recorded as the command origin),
`THIRDLIGHT_MCP_TIMEOUT_MS`. The tools are listed by the server
(`tl_docs`, `tl_inspect`, `tl_command`, `tl_script_publish`,
`tl_diagnostics`, `tl_sessions`, `tl_play_start`/`tl_play_stop`,
`tl_input_exercise`, `tl_game_control`, `tl_game_observe`, `tl_screenshot`,
`tl_content_upload`, `tl_content_job`, `tl_content_query`,
`tl_instance_buffer`, `tl_playtest`, `tl_bake_lighting`, `tl_studio`). What the play tools do:
[Play tools](manual/features/play-tools.md).

**The manual over MCP.** The server's instructions send an agent to
`tl_docs` first; the tool descriptions are short and point into it.
`tl_docs` answers from the manual the backend read when it started: the copy
`npm run build` puts in `dist/docs/` (this manual, the generated reference and
this page), or, when dist/ has none, the checkout's `docs/`. After pulling a
newer engine, rebuild and restart the service so the manual matches the code
it runs; `tl_inspect target="engine"` shows `manual.dir` and the build.
`GET /api/v1/docs?topic=…|query=…&part=n` answers the same with any token.

**The skill.** A folder project created by `tools/project.mjs create` or the
picker gets the engine's Claude Code skill in `.claude/skills/thirdlight/`
(`tools/project.mjs skill <folder>` for an existing one). Opening the project,
in the editor or with an agent, replaces an older engine's copy; one that was
edited or is missing is left alone and reported (`check` reports it too). Setting up a game folder for an agent, step by step:
[Working with an AI agent](manual/getting-started/agents.md).

### The headless editor

Play tools use the owner's editor browser when it is connected to the
project. When none is, `tl_play_start` makes the backend open the editor
itself in a headless Chromium (`playwright-core`, installed with the engine;
the browser is Playwright's own download, `npx playwright install chromium`)
on the authoring origin with the owner token; screenshots, input and
observations then go through it. It closes after 5 idle minutes
(`THIRDLIGHT_HEADLESS_IDLE_SECONDS`), and when the owner's browser connects
it gives the project up at once. `THIRDLIGHT_HEADLESS=off` switches it off
(play tools then return `session_unavailable` without a browser). Hosts
without Chromium's system libraries (this LXC) set `THIRDLIGHT_BROWSER_LIBS`
to an extracted library tree (see `deploy/thirdlight.service`); the backend
compiles two no-op libavahi stubs into `<dataRoot>/.browser-stubs` with gcc.
WebGL runs on SwiftShader there, so the headless play is slower than a
desktop GPU.

### The games' lists of shaders

The same Chromium keeps each open game's list of shaders (`shaders.bin` in the
game's folder) up to date: once a project was left alone for a minute
(`THIRDLIGHT_SHADER_LISTS_IDLE_SECONDS`) and is not being played, the backend
makes a draft of its export under `<dataRoot>/.shader-lists` (links to the
project's files, not copies; it goes when done) and runs
`tools/shader-list.mjs` on it at the lowest priority (with the Chromium
`THIRDLIGHT_BROWSER` names, else Playwright's own). Its log says what came of
it. While a voxel world's far field is still being built it waits for that:
it looks again after two minutes, then four, up to about an hour. `THIRDLIGHT_SHADER_LISTS=off` switches it off, and so does
`THIRDLIGHT_HEADLESS=off`. See
[the desktop export guide](manual/guides/desktop-export.md).

## Thirdlight Studio (optional)

With the address of a Thirdlight Studio, the editor adds what is saved there to
a game, shows which of a game's assets are out of date, brings them up to date,
and changes their settings ([manual](manual/features/studio.md)). The server needs nothing else for it,
and nothing in a game depends on it.

- The address is set in the editor (**File → Thirdlight Studio…**, with the
  owner token) and kept in the data root (`.thirdlight-studio.json`), or by
  `THIRDLIGHT_STUDIO_URL=http://<host>:<port>` in the server's environment,
  which wins.
- This server asks Studio, not the browser: Studio must be reachable from here
  and let this machine's address in (`STUDIO_ALLOWED_CIDRS` there). Its files
  come over the same connection.
- New files on their way into a project, and the ones they replaced, are kept
  in the project's `.thirdlight/held/` for a day, for undo.

## Backup and restore

The server backs its projects up by itself: from two minutes after its start on, once an hour, every project that
changed since its last backup, while it is in use. A backup is the project as it was at one moment, never half of a
change. The project list says when each project was backed up last, and its **backups** button makes a copy of the
project from any of them ([Projects](manual/features/projects.md#backups)).

- **Where**: `<data root>/backups/auto/<project id>/<UTC time>/`, one folder a backup, with the project's files as
  they are in the project and `backup-manifest.json` (each file's SHA-256, written last). That is the data root's own
  disk: it helps against a damaged or deleted project, not against a broken disk. `--backups DIR` (of
  `tools/start.mjs`) puts them on another disk or a mounted share; `--backups off` makes none.
- **What stays**: all of the last day, then the last of each day for two weeks, then the last of each week for eight
  weeks. The older ones go as new ones are made, so a project nobody works on keeps what it has.
- **The room they take**: a file that did not change since the backup before is the same file on the disk (a hard
  link), so a backup takes the room of what changed. The first one of a project is a whole copy, and on a disk that
  makes no hard links (exFAT, some network shares) every one is.
- **A full disk**: 5 GB, or a tenth of a small disk, stay free. A backup that needs more is not made, and the project
  list and the project's Problems say so until one is made again.
- **Left out**: `cache/`, which the server makes again when a copy is opened, and `node_modules`; and the process
  state in `.thirdlight/`.
- **How often**: `THIRDLIGHT_BACKUP_EVERY_MINUTES` in the server's environment (60).

Each folder is a whole backup by itself, also where it shares files with others: delete any of them, or all of a
project's under `auto/`, and the rest stay whole. To copy the backups elsewhere, `rsync -aH` keeps the shared files
shared.

**By hand**, also while the server runs:

```sh
node tools/backup.mjs create my-game            # -> ~/thirdlight/backups/my-game-<UTC stamp>/
node tools/backup.mjs list
node tools/backup.mjs verify ~/thirdlight/backups/my-game-20260922T120000Z
node tools/backup.mjs restore ~/thirdlight/backups/my-game-20260922T120000Z            # same id; refuses if it exists
node tools/backup.mjs restore ~/thirdlight/backups/auto/my-game/20260922T120000Z --as my-game-2 --name "My game, 22 September"
```

`create` copies the project whole, its cache too, and such a backup is never removed by itself. `verify` reads every
file again. `restore` verifies first and never writes over anything. `--data-root` and `--out` name other places. Both
layouts are handled: a project of several files (`content.json` + `scenes/*.json`) and an older one
(`scenes/main.json`).

**Projects in a game's own folder** ([Projects](manual/features/projects.md#projects-in-a-games-own-folder)).
A backup of one is the **whole game folder**: the marker, `thirdlight/`, the assets, art sources and `.git` —
everything except Thirdlight's process state (`thirdlight/.thirdlight/`). Nothing outside the game folder belongs to
the project (a symbolic link in it is kept as a link), and the backups may not lie inside it. The project list puts a
copy beside the game folder and lists it. By hand it goes back into a new or empty folder, which you then register:

```sh
node tools/backup.mjs restore ~/thirdlight/backups/my-game-20260922T120000Z --folder ~/projects/my-game-restored [--as my-game-2]
node tools/project.mjs register ~/projects/my-game-restored
```

## Upgrade

```sh
node tools/backup.mjs create <each project>       # one that stays, from before the upgrade
git pull
NODE_ENV=development npm ci --include=dev
npm start -- --build
node tools/project.mjs check ~/projects/<game>    # per folder project; --repin once verified
node tools/project.mjs skill ~/projects/<game>    # install its agent skill, or replace an edited copy (--force)
```

Projects in an older layout are upgraded the first time they are opened
(see [Projects](manual/features/projects.md#projects) and the
[migration notes](manual/features/migration.md)).

Deprecated engine features keep working and write one Problems line per Play
naming their replacement; move a game off them before they are removed. The
latest: the shell's scene list as a way to change levels (the `nextScene` UI
action, `ctx.shell`); a game loads its levels with `ctx.scenes.load` /
`unload` and picks the look with `ctx.scenes.setActive` (see
[moving along the shell's scene list](manual/features/migration.md#moving-along-the-shells-scene-list-deprecated)).

## Going back to a release

A release is one version of the engine that was built and tested as a whole: a tag in git (`v0.1.0`) with a page
under [Releases](https://github.com/Squall009/thirdlight/releases). main goes on from there. To run a release again,
stop the server, then:

```sh
git fetch --tags
git switch --detach v0.1.0
NODE_ENV=development npm ci --include=dev
npm start -- --build
```

The way to the newest version again is `git switch main`, `git pull` and the last two of these lines. A server that
runs as a service is stopped and started with `systemctl`, and built with `npm run build` in between.

**What becomes of the projects.** Going back changes nothing in them, and an exported game runs on: it holds the
engine it was made with. In the older version:

- **A project opens as it is**, with everything done to it since, as long as it holds only what that version knows.
- **One that holds something newer does not open**: a component, a setting, a field or a choice of one that the older
  version does not have, a newer file format, or a recent command of a new kind (each project file keeps its last
  128). The project list says **needs a newer version** and names the first such thing; the files stay as they are.
  The engine refuses what it does not know instead of leaving it out, because its next save would lose it.
- **A voxel world in a newer format is left alone**: the project opens without its ground.

There are two ways on with a project that does not open. With the newer version again, it opens as it was. Or from
before the update: **backups** beside it in the project list, then **Make a copy** of the last one from before; what
was done since is in the original only. This is what the backup at the top of [Upgrade](#upgrade) is for: of the hourly
ones, one a day stays after the first day. A game in a git repository of its own goes back with git as well.

## Verification

```sh
tools/gate.sh check                         # every green commit: build, lint (cached), the fast unit set, the boot check; under 5 min
tools/gate.sh check --failed                # after a real fix: build, lint and only what failed in the last check
tools/gate.sh start phase; tools/gate.sh wait   # a phase's close: everything, the picture set, the performance report
tools/gate.sh start pictures; tools/gate.sh wait   # the picture set alone, for an agent's read (docs/pictures.md)
npm test                                    # every unit test (vitest; TL_UNIT_SET=fast leaves out tests/slow-unit-files.json's)
npm run build && npx playwright test tests/e2e/boot.e2e.ts   # the boot check alone: real backend + Chromium
node tools/perf/run.mjs                     # the performance harness (long; see manual/features/performance.md)
```

The boot check (`tests/e2e/boot.e2e.ts`, five tests, one backend) is the only
browser test; `npm run test:e2e` runs it too. The browser tests it replaced are
in `archive/tests-e2e/` (historical, not run); what each checked and which
unit test checks it now is in `docs/inventory-47t-ledger.md`. On a host with a
usable GPU it draws on the product's renderer (`auto` → WebGPU); without one
on SwiftShader with its WebGPU adapter. WebGL 2 is not checked (owner,
2026-11-25; the old parity specs are in `archive/webgl2-parity/`).

The boot check needs Playwright's Chromium (`npx playwright install
chromium`); on this LXC they use the library tree described in
`tests/e2e/browser-env.mjs`.

GitHub runs the checks too, on its own machines: on every pull request and on
every push to main (`.github/workflows/checks.yml`: the build with the source
checks, lint, every unit test with the slow list, the boot check). They have
no graphics card, so pictures and frame rates stay with this host's
`tools/gate.sh phase`. `.github/workflows/security.yml` asks once a week, and
on a pull request that changes the lockfile, whether a package has a known
security problem (`npm audit`). `.github/workflows/long-play.yml` plays a test
game for ten laps every night after a change and is red when its memory creeps
up, and plays it at Low, Medium and High and is red when a frame asks more of
the graphics card than it did
([Performance](manual/features/performance.md)). GitHub starts a schedule hours
late when it is busy, or not at all, so a night has two: the second plays only
when the first did not. A red run stands on the
repository's Actions page; the two on a schedule also open an issue with what
they found (one open issue for each check), which reaches everyone who watches
the repository. GitHub stops schedules in a public repository after 60 days
without a commit. The files name the Node version they run on
(`node-version`).
