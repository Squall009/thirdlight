# Desktop export

**Goal:** your game as a program players unpack and run on Windows, Linux
or the Steam Deck, with no browser and no web server. Read
[Export](export.md) first: a desktop build is that web export, unchanged,
inside a copy of Electron (a Chromium build that runs one window).

The game does not know it runs on a desktop: it is the same export,
scanned the same way, and plays as it does in a browser. One thing it can do
only here: [host a game](#hosting-a-game) for others. There is no macOS build:
Mac players use the web export in their browser.

## Make a build

1. **File → Export game…**. Under **Desktop**, tick **Windows**, **Linux
   and Steam Deck**, or both. Both are unticked the first time; the dialog
   remembers your last choice in this browser.
2. Press **Export now**. The web export is made first, then one build per
   ticked platform (about a minute each; the first build of a platform
   also downloads Electron once to the server's cache).
3. The dialog lists each build with its size and a **Download** button,
   and names the older builds it deleted. The builds already on the
   server are listed below with their own **Download** buttons.

If a platform cannot be built, the dialog says which and why (for
example `desktop_electron_checksum`: the cached Electron did not match its
pin and was deleted; the next export downloads it again). The web export
and the builds made before it are kept, and Problems gets a line.

Through the API (the owner's token; MCP has no export tool):
`POST /api/v1/admin/projects/<id>/export` with
`{"desktop": {"platforms": ["windows-x64", "linux-x64"]}}` answers the web
export plus `desktop: [{platform, file, bytes}]` and `pruned: [{file,
bytes}]`, or 503 `desktop_package_failed` naming the `platform` and the
`reason`. (`"server"` beside `"desktop"` asks for
[dedicated servers](dedicated-server.md) in the same way.)
`GET /api/v1/projects/<id>/exports` lists the builds under
`desktop`; `GET …/exports/desktop/<file>` downloads one.

## Sizes and what is kept

A build is Electron plus your export: about **160 MB** on Windows (a
`.zip`) and about **125 MB** on Linux (a `.tar.gz`), plus the game's own
files. The server keeps only the **newest build per game and platform**:
making a new one deletes the older one, and the dialog says what was
deleted and how big it was. An older revision can be built again at any
time by exporting it again.

The server keeps the Electron downloads in its cache folder
(`THIRDLIGHT_DESKTOP_CACHE`, default `~/.cache/thirdlight/electron/`;
about 280 MB for both platforms; [deployment](../../deployment.md)).

## Windows

1. Before extracting, right-click the downloaded zip, choose
   **Properties**, tick **Unblock** and press OK: Windows then does not
   warn about each file.
2. Extract the **whole** zip (**Extract All…**). The program does not run
   from inside the zip.
3. Run `<Game>.exe` in the extracted folder (the game's name without its
   spaces). The program is not signed: if SmartScreen says "Windows protected
   your PC", choose **More info**, then **Run anyway**. Some antivirus tools
   also flag fresh unsigned builds.

## Linux

1. Unpack: `tar -xzf <file>.tar.gz`, or your file manager's **Extract
   here**. The folder is the game's name in lower case with `-` for
   spaces.
2. Start `run.sh` in that folder (double-click, or `./run.sh`). It keeps
   Chromium's sandbox on. Where the system restricts user namespaces (for
   example Ubuntu 24.04 and later through AppArmor), it starts the game
   without the sandbox and prints why.
3. For a menu entry, fill in `<game>.desktop.in`: replace each `@DIR@`
   with the folder's full path and save it as
   `~/.local/share/applications/<game>.desktop`.

## Steam Deck

The Deck takes the Linux build.

1. In **Desktop Mode**, copy the `.tar.gz` to the Deck and unpack it
   (Dolphin: right-click, **Extract here**).
2. In Steam choose **Games → Add a Non-Steam Game to My Library…**, press
   **Browse…**, pick `run.sh` in the game's folder (set the file type to
   **All files** to see it) and add it.
3. In the shortcut's **Properties → Controller**, pick the layout
   **Gamepad**.
4. Go back to **Game Mode** and start the game from the library. Press
   any button once after it starts: a browser sees a pad only after its
   first input.

Steam's **Exit game** quits the game properly: its saves are written
first. The on-screen keyboard is Steam's.

## A DualSense

A desktop build uses a DualSense (or DualSense Edge) directly, by cable or
Bluetooth, without asking anybody: its triggers push back, its touchpad is
read, and it rumbles on Windows too, when the game
[uses any of that](../features/input.md#past-the-buttons).

- **In Steam, switch Steam Input off for the game**: right-click it in the
  library, **Properties → Controller**, and under **Override for** the game
  choose **Disable Steam Input**. With Steam Input on, Steam hands the
  gamepad to the game as an Xbox one. The game then leaves the DualSense
  itself to Steam, as it would get every press twice: rumble works, the
  triggers and the touchpad do not.
- **On Linux without Steam** the system has to let programs open the
  gamepad: [the line for it](../features/input.md#which-gamepad-does-what).

## Playing a build

- **Window**: the game starts fullscreen the first time, and later as it was
  left. **F11** or **Alt+Enter** switches between fullscreen and a window, and
  so does *Full screen* in the [graphics menu](../features/graphics-settings.md)
  or a button of your own, with a gamepad too. **Esc** belongs to the game.
  Closing the window (or Alt+F4) quits. Starting the game a second time
  brings the running one to the front.
- **Quitting**: a desktop build outside Play exposes `ctx.app.canQuit ===
  true`, lets a UI button run the `quit` engine action, and lets scripts
  call `ctx.app.quit()`. On a quit request the current step finishes (and no
  later step runs), its save requests are handed to the save service, the
  host waits up to 1.5 s for pending saves to commit (any save held for its
  picture goes without one; slot writes use strict IndexedDB durability),
  and then calls `window.close()`, which runs `window-all-closed` →
  `app.quit()` → `before-quit` storage flush and exits 0. In a browser
  export and in Play, `ctx.app.canQuit` is `false`, `ctx.app.quit()` returns
  `{ ok: false, code: 'cannot_quit' }`, and the `quit` UI action logs one
  line and counts `app.quitRefused` without closing the page.
- **A game that dies**: when the page's process ends (a crash, or no memory
  left) the program starts the game again, once, from its start with its
  saves. When it dies again within a minute the program says so in a message
  and quits. A graphics process that ends takes only the picture, which comes
  back: [when the game cannot go on](../features/play-tools.md#when-the-game-cannot-go-on).
  Chromium would go on in a lesser graphics mode after three such crashes
  within minutes, where WebGPU may show nothing; the program keeps it from
  that. Only when the graphics process ends three times within the first
  minute (a mode that does not work on this machine) does the program start
  again, once, and leave the mode to Chromium (`--tl-gpu-fallback`).
- **Saves** live in a folder per game, the same for every revision of it:
  `%APPDATA%\Thirdlight\<project id>` on Windows and
  `~/.config/Thirdlight/<project id>` on Linux and the Deck. Deleting it
  starts the game afresh. As in a browser, the saves are the game's
  `thirdlight:<project id>` storage; two games never share one.
- **Debug**: with **Debug console in export** on (Project Settings →
  Gameplay → Engine), **F12** opens Chromium's developer tools and the
  build prints its own lines to the terminal; without it F12 does nothing.
  This is not a lock: a build's files are a plain folder, and Chromium's
  `--inspect` and similar switches still work for anyone who runs it.
- **Memory**: the build tells the game the machine's system memory and its
  graphics card's (two rounded numbers, nothing else about the machine), so
  its texture budgets grow on a machine with more
  ([budgets follow the machine](../concepts/streaming-and-budgets.md)).
  Windows and the drivers of AMD and NVIDIA on Linux say what the card has;
  where they do not, the game goes by the card's name, and a player's
  texture memory setting may raise it.
- **Network**: nothing loads from the internet. The game's own `wss://`
  sockets ([networking](../features/online.md)) and the servers a player joins
  work; every other web address is refused.

## Hosting a game

In a game that is [played online](../features/playing-online.md), **Play online
→ Host a game** starts a server beside the game: a program without a window,
which ends with the game or when the player presses **Stop the game**. The
game joins it, and others on the network find it in their list.

- **The first time** Windows asks whether the program may be reached over the
  network. Without a yes only this machine can join. On Linux a firewall that is
  on has to let the port through (TCP and UDP 27750, or the project's).
- **Over the internet** the router has to pass that TCP port on to this machine;
  friends then type the address the router has. For a game that is always there,
  use [a dedicated server](dedicated-server.md).
- **Its saves** are in the game's user-data folder under `server-saves`, apart from the
  player's own.
- A slow machine does both at once, the game and the server: whoever has the
  fastest one hosts.

## `flags.txt`

Beside the program on both platforms. One Chromium switch per line
(`--switch` or `--switch=value`); lines starting with `#` are ignored. A
line naming a switch the game sets by default replaces that default. The
file ships with comments only.

What the program starts its script engine with is one of them, `--js-flags`:
that places in the code read with several kinds of things stay fast, and, on
a machine with 24 GB of memory or more, room for what every picture lets go
(some hundred megabytes, for fewer and shorter clean-ups). A line
`--js-flags=...` of your own is added behind it, and what you name there
counts.

These switches belong to the game itself:

- `--tl-gpu-info` opens Chromium's GPU report (`chrome://gpu`) instead of
  the game: it says why WebGPU does or does not start.
- `--tl-no-default-gpu-flags` starts without the GPU switches the game
  adds on Linux.
- `--tl-gpu-fallback` lets Chromium go on in a lesser graphics mode when its
  graphics process crashed three times within minutes (the program adds it
  itself where that happens at the start).
- `--tl-small-shader-store` keeps little of what the shaders were compiled to
  ([The first start and later ones](#the-first-start-and-later-ones)). The
  program adds it itself where its graphics process does not start the usual way.
- `--tl-capture=60` writes a profile capture every 60 seconds
  ([Taking a capture](#taking-a-capture)).
- `--tl-cpu-profile` (with `--tl-capture` only) writes a CPU profile of
  the game's page beside the first capture (pass `--tl-cpu-profile=repeat`
  to profile every capture window).
- `--tl-trace=20` records one browser trace window (10 to 30 seconds),
  30 seconds after the game loaded.
- `--tl-page=<name>=<value>` passes a page flag for a comparison:
  `occlusion=off`, `frameRateCap=30|60|120|none`, `poseSkip=off`, `springs=off`,
  `lateCopies=same`, `rowMerge=off`, `staticShift=off`, `shadowView=off`,
  `turns=off`.
  Several in one switch with commas
  (`--tl-page=occlusion=off,frameRateCap=60`), or one line each in
  `flags.txt`. Any other name or value is ignored.

Each of them also works on the command line (and so in Steam's launch
options); the command line wins over the file.

## The first start and later ones

A game's shaders are compiled for the graphics card it runs on, most of them
behind the loading screen. What they were compiled to is kept in the game's
user-data folder (`DawnWebGPUCache`, up to 128 MB), so every later start finds
it there: a large town showed its first picture after 8 seconds then, 12 the
first time. A new version of the game compiles what it changed, a new graphics
driver everything. Deleting the folder costs one longer start and nothing else.

Chromium itself keeps 6 MB, less than a quarter of what such a town needs. The program
gives it more by naming itself in the command that starts Chromium's graphics
process, which takes no name with a space in it. Renamed to one (or on a system
where that command starts nothing), the game runs as before and compiles most
of its shaders at every start.

## All shaders in the start menu

A game can have every shader it has compiled before its first menu, so that
a match meets none it has to wait for. Three things make that up:

1. **The game asks for it**, in a script of its start scene:

   ```ts
   if (first) ctx.app.compileShaders();
   const { done, total, ready } = ctx.stats!.shaders;
   if (!ready) return; // a screen that says `${done} of ${total}`
   ```

   It compiles what the quality level drawn needs, on the browser's own
   threads, and again by itself when the player chooses another level. `total`
   is known as soon as the list is read and does not grow. In the editor's Play
   there is no list, and it is ready at once.
2. **The export has the list of them**, `shaders.bin` beside `index.html`. The
   editor's server keeps it by itself: once a project was left alone for a
   minute it looks at what is new, in the background, and puts the list into the
   project's folder, from where the exports take it. The first list of a game,
   and the first one after an engine update, takes some minutes, and after a new
   material or model about a minute for each quality level. An export made before the
   last changes are in says so (`export_shader_list_behind`).

   The same tool makes it by hand, where no editor is running, from a finished
   export on any machine (no graphics card is needed):

   ```sh
   node tools/shader-list.mjs EXPORT --keep PROJECT
   ```

   `EXPORT` is the exported folder, or `resources/app/game` of an unpacked
   desktop build. The tool goes through every material, model, prefab and effect
   the export has, puts one of each kind into a room of its own in each way the
   engine draws such a thing (alone or with others alike, with marks or without,
   near and far, at each quality level), and writes down the shaders the engine
   makes of them. No level is played. `--keep` puts the list into the project's
   folder too, from where the next exports take it.
3. **The player's machine remembers the rest.** A shader that comes up in play
   and is not on the list is kept in the browser's storage and compiled in the
   start menu from the next start on.

The list belongs to one build of the engine, as another writes some shaders
differently. An export still ships an older list, which has most of them, and
says so (`export_shader_list_stale`): run the tool again to have all. Run it
again too when the game has new materials, models or effects: the list says what
it has the shaders of, so only what is new is shown, in about a minute, and
with nothing new the tool is done in a second. Another kind of lamp, sky, fog,
water or block world changes every shader, and all of it is shown again. `--anew`
makes the list afresh, without the shaders of what the game no longer has.

Played on a large screen that nothing is drawn on, a game also tells how sharp
each of its textures is needed: `node tools/shader-list.mjs EXPORT --play
PLAY.mjs --keep PROJECT` writes `textures.json` next to the list. The exports
ship it, and the page reads those textures in the menu and behind loading
screens, as far as the texture budget has room, instead of when the player gets
there. Without the file each machine finds out as the game is played, and has
them early from its next start on.

What no file of the game says, the tool cannot know: a material or a look that
a script puts together while the game runs. Make it a material, a prefab or an
environment preset of the project, and the list has it. To check a game, let the
tool play it: `--play PLAY.mjs --check` writes nothing and names every shader a
match needs that the list lacks. `PLAY.mjs` is the game's own file and says what
to press (the head of `tools/shader-list.mjs` has the form).

A small scene with
one of everything (every model, material, effect and weapon), loaded behind the
same first screen, makes sure of what a match shows only by chance; it also does the
page's own work for each material, which no list can.

## Taking a capture

A capture is the [frame profiler](../features/profiler.md)'s file: what
every thread of the game did, frame by frame, and each long frame with
its spans. A build writes one a minute, with no key pressed, when it is
started with `--tl-capture=60` (any whole number of seconds, at least
10):

- **Steam (the Deck, or Linux and Windows):** right-click the game in
  the library, **Properties…**, and on the first page
  (**General**, or **Shortcut** for a non-Steam game) put
  `--tl-capture=60` in **Launch Options**. Start the game and play;
  remove the text to stop.
- **Without Steam:** add the line `--tl-capture=60` to `flags.txt` beside
  the program, or start it with that switch (`./run.sh --tl-capture=60`).

The files are `thirdlight-profile-<date and time>.json` in the game's
user-data folder, under `captures`:

- Linux and the Deck: `~/.config/Thirdlight/<project id>/captures/`
  (on the Deck, in **Desktop Mode**: Dolphin, the home folder, show hidden
  files with Ctrl+H, then `.config`).
- Windows: `%APPDATA%\Thirdlight\<project id>\captures\` (type it into
  the Explorer address bar).

The game keeps the newest 30 and deletes older ones, so a game left
running does not fill the disk.

With `--tl-cpu-profile` beside it, the first capture gets a CPU profile of the
game's page over that window, `thirdlight-cpu-<the capture's date and
time>.cpuprofile` (sampled every millisecond; it costs the frame a little,
so a capture taken with it is not compared with one taken without). After the
first capture the shell detaches the profiler so restarting it does not stall a
busy page; pass `--tl-cpu-profile=repeat` to profile every capture window. Open it
in Chrome's DevTools (**Performance**, **Load profile**). The game attaches
Chromium's debugger to its own page for it, with nothing but the profiler;
opening DevTools (F12 in a debug build) ends it. With `--tl-trace=<seconds>`
the folder gets one `thirdlight-trace-<date and time>.json` a run (the
compositor's, the GPU process's (including Dawn) and frame scheduling's events.
The file can contain binary trace data despite its suffix. Open it in
Perfetto or `chrome://tracing`). The newest 30 of each kind are kept. Open a file in the editor's **Profiler**
tab (**Open capture…**) or hand it over as it is. The first file holds the
game's start. Writing a file takes a moment of the page: its frame is
marked in the next file. Nothing is sent anywhere; without the switch the
game saves no capture and any other download asks where to save, as
before.

On Linux and the Deck the game starts WebGPU on Vulkan with
`--enable-unsafe-webgpu --ignore-gpu-blocklist --enable-features=Vulkan
--ozone-platform=x11`. On Windows it adds none of these (WebGPU runs on
D3D12 by default). On both it adds `--disable-gpu-process-crash-limit`,
unless `--tl-gpu-fallback` is set. When the game says WebGPU did not start,
try one at a time:

1. **Without Vulkan**: the lines `--tl-no-default-gpu-flags`,
   `--enable-unsafe-webgpu`, `--ignore-gpu-blocklist` and
   `--ozone-platform=x11`.
2. **Add** `--use-angle=vulkan`.

## Pitfalls

- **Each build is one revision.** Edit, export again with the boxes
  ticked, and hand out the new file.
- **The first build of a platform downloads Electron** (120–160 MB) to
  the server; later builds use the cached copy, checked against its pin
  each time.
- **Not tried on this server**: the window, WebGPU, fullscreen, saves and
  pads are first seen on a real Windows PC, Linux machine or Deck. Report
  what you see.
- **A game's icon**: the program keeps Electron's icon for now.

Related: [export](export.md), [saves](saves.md), [input](input.md).
