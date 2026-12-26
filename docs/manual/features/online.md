# Online games with a server of their own

A game that brings its own server program: a connection scripts open by an
endpoint's id, messages that arrive as input to the fixed step, objects the
engine moves from what the server says, and tools to test all of it without
the server. The server, its protocol, its login and what every message means
are the game's: the engine carries bytes and keeps time. The script calls:
[`ctx.net`](../reference/script-types-behavior-nav.md#script-type-behavior-net),
[`ctx.net.time`](../reference/script-types-behavior-random-stream.md#script-type-behavior-net-time) and
[`ctx.net.objects`](../reference/script-types-behavior-net-objects.md#script-type-behavior-net-objects)
(generated from the build).

For friends in one game with nothing to program, with the engine's server or
one of them hosting, see [Playing together online](playing-online.md). On this
page the engine hosts nothing: every networked object's state comes from the
game's own server through its script.

## The connection

**Endpoints are project data.** Project Settings → **Network** lists the
servers scripts may open, each with an id, the `wss://` address an export
connects to and an optional Play address (a server on your own machine:
`ws://` is allowed there for localhost and private addresses only). Fields:
[Network endpoints](../reference/content-blocks-behavior-groups.md#content-netEndpoints);
MCP: `setNetEndpoints`. An address carries no credentials, query or fragment: a token goes in the game's own
messages.

Play's page may connect to exactly the declared addresses and no other. An
export writes them to `network.json` beside `index.html` (every export has the
file, an empty list when none are declared); edit that file on
the server to point a build at another server without exporting again (a
`ws://` entry there is refused).

**Servers the player chooses.** Tick **Player chooses** on an endpoint
(`address: "player"`) when players may host their own server at any address.
The script then opens it with the address the game got at run time, e.g. from
a text field: `ctx.net.open('realm', { url: typed })`. The endpoint's address
and Play address become optional and are only its default (opened with no
`url`). The engine checks a typed address and refuses it as an `error` and a
`close` (1006) whose reason names the rule: `address refused (scheme)`
(`wss://` only; in Play also `ws://` to `localhost` or `127.0.0.1`),
`(credentials)` (a user name or password), `(query)` (a query or fragment),
`(form)` (its length or characters), `(none)` (no address and no default).
A `url` on an endpoint with a fixed address is refused at the call
(`net_endpoint_fixed`), as is another `url` while the endpoint's connection is
connecting or open (`net_open_invalid`: close it first). Play's page then
allows any `wss:` address and `ws://` to `localhost` and `127.0.0.1` beside
the declared ones. A typed `ws://` LAN address does not work in Play:
declare that server as the endpoint's Play address instead (listed exactly).
`network.json` lists such endpoints under `"player"` (their default, when
they have one, under `"endpoints"`). An export sets no content policy of its
own; a host that serves it under its own policy adds `connect-src wss:` for a
game whose players type a server.

**Opening.** `ctx.net.open('game')` opens a connection to the endpoint (or
returns the open one) and never blocks; an id the project does not declare is
refused (`net_endpoint_unknown`, in the play log). `conn.state` is
`connecting`, `open`, `closing` or `closed`. One connection lives per
endpoint; it belongs to the play, not to a scene: loading, unloading and
reloading scenes and restarting the run leave it open. Keep the game's
session state (who is logged in, the character's id) on a Keep loaded object.

**Sending.** `conn.send(bytes, { secret? })` queues a binary message (a
`Uint8Array`, at most 1 MiB) that leaves when the step ends. It returns
false when the connection is not open, the step's sends to it would pass
1 MiB or the step already made 1,024 sends. Mark a password `secret: true`:
a recording then keeps its length only, never its bytes. The UI text input's
`password` mode gives the script the typed text once, on submit.

**Failures are events, never script errors**: a refused or dropped
connection, a message over the limit and a full send buffer each arrive as an
`error` and a `close` event. The engine shows nothing itself when a
connection is lost: the game decides (a message, a return to login, a
reconnect).

**A hidden tab.** While the page is hidden the game keeps stepping at the
project setting `hidden_step_hz` (2 by default), draws nothing and keeps its
connection, so keep-alives go on; `ctx.input.pageHidden()` says so. On return
networked objects stand at their newest state (no backlog played out).

## Messages in the step

An event (`open`, `message`, `close`, `error`) is queued as it arrives and
handed to scripts at the next step, in arrival order, with its arrival time:
`ctx.net.events('game')` lists the step's. A step takes at most 256 events
and 256 KiB of message bytes (a larger single message still rides); the rest
waits for the next step, so a burst never stalls a frame.

Because events are input, a recorded run holds them with the frames: its
replay needs no server and repeats the run step for step, and compares what
the game sent (by count, length and bytes; a secret by length).

**The server's clock.** Feed the game's own ping and pong to
`ctx.net.time.sample(endpoint, sent, server, received?)` (`sent` the
`ctx.net.time.now()` the ping carried, `server` the server's time in its
answer). `ctx.net.serverTime(endpoint)` is then the server's time now and
`ctx.net.rtt(endpoint)` the round trip; networked objects are timed by it.

**Counters.** `ctx.stats.net` (and a game observation's `net` section) give
each connection's state, round trip, messages and bytes each way in all and
over the last second, and the events waiting for a step.

## Networked objects

Only an object that carries the network components has any network data: a
prop, a tree or a wall costs nothing.

- [`netObject`](../reference/components-scripting.md#component-netObject)
  gives it an identity: a network id inside a space (an endpoint id, whose
  server clock times it). `ctx.net.objects.find(space, netId)` returns the
  object; a second loaded object with a taken id is refused.
- [`netTransform`](../reference/components-scripting.md#component-netTransform)
  lets the engine move it from the server. It cannot share an object with a
  controller, a mover, a patrol or gravity.

**Snapshots.** `ctx.net.objects.snapshots(space, { ids, times, positions,
rotations? | yaws? })` takes a batch as typed arrays (up to 4,096 objects).
Each object is drawn `delay` behind the server's clock between the two
snapshots around that time, carries on at its last velocity for at most
`extrapolate`, and is put across a jump longer than `snap` at once. With
`ground` it stands on the voxel world's surface under it, as a path does.

**Paths.** `ctx.net.objects.paths(space, { ids, starts, speeds, counts,
points, facings? })` gives each object waypoints, a speed and a start time on
the server's clock; with `ground` the points stand on the voxel world's
surface, so a server's flat positions follow the terrain. Waypoint and
arrival events come in `ctx.net.objects.events()`.

**Animation and picking.** The object's animators (and its children's) get
its ground speed and whether it moves, under the parameter names its
`netTransform` gives (`speed`, `moving`). A collider on it is posed where it
is drawn: rays and pointer picks find it, physics never moves it.

**The local player.** With `predict`, `ctx.net.objects.predict(space,
netId, { velocity } | { points, speed })` moves the player's object in the
step the move is given; the server's snapshots or paths correct it smoothly
within `correctDistance` over `correctTime`, and at once beyond (a
`corrected` event).

**Spawning a crowd.** `ctx.net.objects.spawn(space, { prefab, ids,
positions, yaws? | rotations?, properties? })` queues copies of a prefab whose
root has `netObject`; they come in over the steps the spawn budget pays for.
`despawn(space, ids?)` removes them (without ids: the whole space, as a map
change does); a copy with no script waits in a pool for the next spawn of its
prefab.

## Testing without a server

**Link conditions.** Play from…, `tl_play_start` and `tl_playtest` take
`link`: a delay and seeded jitter each way, a bandwidth limit and a forced
disconnect after a time, the same every run.

**Endpoint sources.** `tl_play_start`, `tl_playtest` and the command line
take `net`, where each endpoint connects for that play:

- `{ "source": "live" }`: its Play address (the default);
- `{ "source": "recording", "file": "runs/login.json", "connection"?: 1 }`:
  a recorded run in the game folder plays the server; every connection the
  game opens receives what that run's connection received, at the same times
  after it opened;
- `{ "source": "mock", "script": "net/mock-server.mjs" }`: a Node module in
  the game folder plays the server:

```js
export default {
  open(link) {},
  message(link, bytes) { if (bytes[0] === 1) link.send(Uint8Array.of(2)); },
  close(link, code, reason) {},
};
```

`link` is `{ id, send(bytes), close(code?, reason?) }`. The backend serves a
recording or a mock on this machine for as long as the play lasts. The
command line: `node tools/playtest.mjs <game folder> --input script.json
--net game=mock:net/mock-server.mjs` (or `game=recording:FILE[#N]`).

**Recording a Play.** `tl_game_control {command: "recordStart"}` restarts the
game and records every step's input frame from the new run's first step: the
actions and pointer, UI events, debug commands, the network events that
arrived and the messages sent (a secret by its length), with their steps;
nothing drawn. `{command: "recordStop"}` ends it and files it in the game
folder as `.thirdlight/recordings/<playSessionId>-<n>.json`; the answer's
`recording` is `{file, frames, bytes, fromStep, toStep, truncated?}` (at most
216,000 steps are kept). The file is `{start: {system, players?}, frames: [...]}`: the
run's start arguments the frames do not carry (`ctx.system`, the browser and
system families; Play's are `other`; who was in the game at its first step,
in a project with [player settings](players.md)) and the frames; a file that is a bare
list of frames (from before the header) still reads. The file replays as a playtest with no server:

```json
{ "recording": ".thirdlight/recordings/play-…-1.json",
  "net": { "game": { "source": "recording", "file": ".thirdlight/recordings/play-…-1.json" } } }
```

`tl_playtest`'s `recording` takes the recording's actions and pointer (every
player's, and who joined and left) as its input script, at their run steps, for as many steps as the recording
spans; the result's `recording.notReplayed` counts the UI events, debug
commands and dialogue inputs a script does not send. The `net` source plays
the server's side of the recording's first connection (a restart keeps the
game's open connections: one already open when the recording began is timed
from the recording's first step). The recording format
is also what the engine replays exactly (the same state every step, no
server); a Play does not yet start from a recording as its whole input.

**Naming messages.** `ctx.net.decoder('game', (bytes, direction) => name)`
names the game's messages for tools; a secret send is never shown to it.
The newest 256 messages both ways (time, endpoint, direction, length, the
first 16 bytes, the name) are the observation's `netMessages` section (only
when named), each playtest run's with `netLog: true`, and a file with the
command line's `--net-log FILE`.

**Waiting for a message.** An input script frame `{ "stepOffset": 30,
"waitNet": { "name": "welcome", "endpoint": "game", "maxSteps": 1200 } }`
steps on until a message the decoder names `welcome` arrives (after the run
began, or after the previous wait's message), then the frames after it go
on from there. A run reports its waits and the steps each took; none within
`maxSteps` fails the test (`playtest_net_wait`).

**On screen.** The stats overlay (F3) adds a line a connection (state,
round trip, messages and bytes a second each way, events waiting) and one
for the networked objects (how many, corrections a second, the spawn queue).

## What is not built

A Play cannot yet start from a recording as its whole input (UI events and
debug commands included, step for step); worlds and content loaded on demand are the next phase's.
