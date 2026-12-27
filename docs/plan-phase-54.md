# Plan — phase 54: networking (a connection, messages in the step, networked objects)

**Status: DONE 2026-12-11** (lean run: built 54.0–54.18, one check, merged and deployed; no closes). **APPROVED 2026-12-09** by the owner, with one change: the crowd bench is a baseline, never a decision
point (§6 q1); the other §6 defaults stand. The direction is the owner's (2026-12-08, §1). Written from a read of main `884ad223` (51b merged) and of the TOP Reborn client's requests
N1–N14 (`~/projects/top-reborn-client/docs/engine-gap.md`, rev. 1). It runs after 52 and the
rest of 53. The engine's answers to the client: `docs/requests/top-reborn-client-2026-12-08.md`.

## 1. Where this comes from

The owner is considering a browser remaster of a 2011 online RPG on Thirdlight, played against its own authoritative
server (a separate repo, in Rust). The client's fourteen requests are all generic: a connection scripts can use,
messages delivered into the fixed step, objects the engine moves from authoritative data, tools to test it.

The owner's direction (2026-12-08):

- **Network only, for now.** This phase builds a client's side of a game whose authority is a server the engine
  does not know. No engine-hosted multiplayer is built.
- **Shaped for what comes later.** Local co-op, server-hosted co-op and an exported headless server that hosts
  games and lets clients join them are what multiplayer will mean in the end. This phase lays how objects are kept
  in sync and who controls them, so that work adds to it and does not replace it.
- **Networking is a component, as in Unity.** Only an object that carries the network component has any sync data.
  A prop, a tree or a wall carries nothing and costs nothing. Authority is never a property of every object.
- **What is left out is written down** (§10), so it is not rediscovered.

The charter listed multiplayer as deferred; it is edited in this plan's commit.

## 2. What the read found (to be confirmed with file:line in 54.0)

| Fact | Where | What it means here |
|---|---|---|
| Scripts cannot reach a network: the compiled output is scanned for `WebSocket`, `fetch(` and URLs | `packages/behavior-build/src/limits.ts` (`OUTPUT_SCAN_PATTERNS`) | The scan stays. The engine owns the socket; scripts get `ctx.net` and name an endpoint by id |
| Play's page may connect only to its own origin | `packages/backend/src/static-routes.ts` (`previewCsp`) | Declared endpoints are added to `connect-src`, exactly |
| The export bundle is scanned too (`WebSocket`, URLs) and no policy ships with an export | `packages/exporter/src/scan.ts` | The transport module needs a named exception; endpoint URLs live in a deploy file, not the bundle |
| The game runs in fixed steps in a simulation worker and replays from recorded input; an asset load's answer already arrives "as the game's input at the step it came" | manual `concepts/scripts-and-the-step-model.md`, `features/scripting.md` | Network events are one more kind of recorded input: the model exists |
| The page's frame is driven by `requestAnimationFrame` | `packages/game-host/src/game-page.ts` | A hidden tab stops stepping today; the worker needs its own floor (measured first) |
| A script may own 16 other objects' transforms; a spawned object's script cannot move an object with a collider | `MAX_OWNED_TRANSFORMS`, manual `features/scripting.md` | Networked objects are moved by the engine, not by a script's transform intents: the cap is not touched |
| 64 spawns a step, about 0.1 ms each; 16,384 spawned objects alive | manual `features/scripting.md`, `packages/runtime/src/spawn.ts` | A crowd entering sight needs a queue by time budget and a pool |
| Scenes change with `ctx.scenes.load` / `unload`; an object can be Keep loaded | manual `features/scenes-and-cameras.md` | A session across maps mostly exists; the connection must not belong to a scene or a run |
| The mover and patrol components already move objects along paths | `packages/project-model/src/components.ts` | Path following is one follower shared with them, not a second |
| The UI text input has no masked mode | manual `features/ui.md` | 54.8 |
| Nothing measures a crowd of skinned characters | `docs/perf-recommendations.md` | N5's "500 characters" has no number behind it; 54.0 records a baseline |
| Whether input is kept per player is not known | `packages/input`, `packages/runtime/src/runtime-input.ts` | 54.0 reads it; local co-op (§10 M1) depends on it, this phase does not |

## 3. The design

### 3a. Two components, and nothing on anything else

- **`netObject`** gives an object a network identity: a network id inside a named space (one space a connection),
  kept by the engine in one table (id → object). Only objects that carry it are in the table. It is stored like
  any component (on a prefab or a placed object), and the canonicalizer writes it field by field.
- **`netTransform`** (needs `netObject`) lets the engine move the object from authoritative data: snapshot
  interpolation or path following, facing, ground height, the animator's speed parameters, and prediction with
  correction for the object the local player drives.

Unity's split (NetworkObject, NetworkTransform) is the model. Later sync components (an animator's state, a
script's variables) are added beside these two; an object opts into each.

### 3b. Authority

In this phase every `netObject` is under **external** authority: a server the engine does not know decides its
state, and the game's script feeds it to the engine (`ctx.net.objects`). That is the only mode built, so no
authority field is stored: a field with one value would be a placeholder. When engine-hosted multiplayer arrives
(§10 M2), authority is an add-only field on `netObject` whose absence means external; the same `netTransform`,
clock, queue, pool and tools then serve an object whose state the engine's own replication feeds.

### 3c. Transport behind one interface

`ctx.net` talks to a transport interface (open, send bytes, events, close). Three implementations in this phase:
the WebSocket one (binary messages), the **recorded** one (a replay feeds the events a run stored; no socket) and
the **mock** one (a Node script plays the server in playtests and unit tests). The link conditioner (delay,
jitter, loss of the link) wraps any of them. A loopback for a hosting player, WebRTC and WebTransport are later
implementations (§10 M6), with no change to scripts.

The socket lives in the simulation worker (default chosen: no hop through the page, and the worker is what must
keep running in a hidden tab); 54.0 confirms it against the hosts that run without a worker.

### 3d. Messages are input

A network event (open, message, close, error) is queued as it arrives and handed to scripts at the next step
boundary, in arrival order, with its arrival time. A step takes at most a budget of events and bytes; the rest
waits. A recorded run stores the events and the bytes sent, so a replay needs no server and can compare what the
client sent. **Secrets are never stored**: a send marked secret records its length only, and a masked input's
value is replaced in the recording.

### 3e. The script surface (a sketch; names are fixed in 54.2 and 54.9)

```ts
const conn = ctx.net.open('game');            // an endpoint id from project data, never a URL
conn.state;                                   // 'connecting' | 'open' | 'closing' | 'closed'
conn.send(bytes, { secret?: boolean });       // never blocks; false when the bounded buffer is full
ctx.net.events('game');                       // this step's events, in arrival order
ctx.net.time.sample('game', sent, server);    // the game's own ping/pong feeds the clock
ctx.net.serverTime('game'); ctx.net.rtt('game');
ctx.net.objects.spawn('game', batch);         // prefab, network id, properties, start state; queued by budget
ctx.net.objects.find('game', netId);          // the object id, or null
ctx.net.objects.snapshots('game', batch);     // (netId, serverTime, position, rotation) × n
ctx.net.objects.paths('game', batch);         // (netId, waypoints, speed, startTime) × n
ctx.net.objects.despawn('game', netIds);      // back to the pool
```

The protocol, its cipher, login, what a message means and every screen are the game's code.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs. Unit
tests run a real WebSocket server in Node, real workers and real files; no browser test is added.

### 54a — the connection

| Item | Builds | Proven by |
|---|---|---|
| 54.0 | **Opening.** three.js check (assess only); `df`; the slow list once. §2 confirmed with file:line (the worker's input path and what a recording stores, per-player input, the mover's follower, spawn cost, the export scan and policy). **Two measurements**: a hidden tab in Edge and Chrome for 30 minutes (worker timers, socket receive, the step); a **crowd bench** of 100, 250 and 500 skinned characters at low on the floor GPU at the cap, recorded as a baseline (it decides nothing). The test server chosen (a pinned dev dependency or a small one on Node's own modules). | the survey and both measurements in §9 |
| 54.1 | **Endpoints as project data** (N2). An endpoint: id, `wss://` URL, an optional Play URL; commands and the Project Settings card. Play's policy adds exactly the declared URLs; an export writes them to a deploy file beside `index.html` that can be changed without exporting again; `ws://` only for localhost and private addresses in Play, never in an export. The export scan's exception for the transport module, in its own commit. | unit over HTTP: the policy header holds the declared URLs and no other; an export's deploy file changed by hand is the one read; an undeclared id is refused with a diagnostic |
| 54.2 | **The transport and `ctx.net`** (N1). The interface, the WebSocket implementation in the worker, several connections, a bounded outgoing buffer that reports overflow, errors and closes as events (never a script error). | unit, real worker and server: a 2-byte frame every 10 s counted by the server, 16 KiB messages both ways, a clean close seen as an event, an overflow reported |
| 54.3 | **Events as recorded input** (N3). Arrival order and time, the per-step budget with carry-over, events and sent bytes in a recorded run, the recorded transport for replays, secret sends stored as a length. | unit: a recorded session replayed with no server gives equal object positions and equal sent bytes (counts and digests); a burst of 2,000 messages spread over steps within the budget; no secret byte in the recording file |
| 54.4 | **A hidden tab** (N4). From 54.0's measurement: the worker keeps stepping at a floor while hidden (a project setting, 2 Hz by default), drawing stops, visibility is an input event, and on return networked objects stand at their latest state (no backlog played out). | unit: steps and keep-alives counted over a hidden span on a driven clock; the return applies the latest state once. The 30-minute browser run is 54.0's, by hand: **unverified by a test** |
| 54.5 | **A session across scenes and runs** (N8). A connection belongs to the play session, not to a scene or a run; events that arrive during a load are queued for after it; a scene reload does not close it; the game's session state lives on a Keep loaded object (a store is added only if that proves not enough). | unit: a scene swap between two voxel worlds with a server sending throughout: no event lost, the order kept, the connection open |
| 54.6 | **The clock** (N10). The game's ping/pong samples feed a smoothed server-time estimate and round-trip time a connection. | unit on a simulated link with 150 ms of jitter: the estimate within 20 ms of the server's clock (a ratio of samples, not wall time) |
| 54.7 | **The link conditioner and counters** (N13, part of N11). Delay, jitter, a bandwidth limit and a forced disconnect as Play and playtest settings, seeded; state, round trip, messages and bytes a second each way and queue depth in `tl_game_observe` (a `net` section) and `ctx.stats`. | unit: a seeded conditioner delivers the same order and delays twice; the counters equal the server's counts |
| 54.8 | **A masked text input** (N14). A `password` mode on the UI text input: masked, the value given to the script once on submit, absent from recordings, `tl_game_observe`, diagnostics and saves. | unit: the value searched for in each of those outputs and not found; a replay of a login passes against the recorded transport |
| 54a close | Review by a fresh agent, fixes, one check, the acceptance page. No phase run (nothing drawn changes); merged on the owner's word. | as every close |

### 54b — networked objects

| Item | Builds | Proven by |
|---|---|---|
| 54.9 | **`netObject`.** The component, its canonicalizer, commands and Inspector card; the engine's table (space, network id → object); `find`. | unit: a scene of 10,000 props without the component makes no table rows and no per-object network data (counts); a duplicate id in a space is refused |
| 54.10 | **`netTransform`: snapshot interpolation** (N5). A buffer per object of (server time, position, rotation), a draw delay, bounded extrapolation, a snap past a distance; batch input from typed arrays; moved by the engine in the transform phase. | unit: positions against a known track under jitter (error bounds), extrapolation stops at its bound, a jump past the limit snaps |
| 54.11 | **Path following** (N5). Waypoints, speed and a start time on 54.6's clock; ground height from the world's surface read, so a server's flat position stands on the terrain; facing along travel or a set angle; progress and arrival events. One follower shared with the mover and patrol. | unit on a real voxel world: an object on a path stands on the surface at each sample; arrival at the server's time; the redefinition check finds one follower |
| 54.12 | **Animator feed and picking** (N5). The object's animator gets speed and moving parameters (their names are component fields); a collider on a `netTransform` object answers pointer picks and queries while physics never moves it. | unit: the parameters against the path's speed; a ray picks a moving networked object |
| 54.13 | **Prediction and correction** (N6). `predict` on the object the local player drives: it follows the predicted path at once; an authoritative position corrects it smoothly inside an error and time, and snaps beyond; a correction event. | unit on a 200 ms link: movement in the step of the command; a block partway pulls back inside the set time; key movement ends within 25 cm of the server |
| 54.14 | **Bulk spawn, despawn and the pool** (N7). Batches with per-copy properties, a per-step time budget from the budget table with a queue, a pool a prefab, a whole space despawned at once. | unit: 400 spawns queued and all alive within the step count the budget gives; a map change returns the object count to its start (no leak) |
| 54.15 | **The crowd.** 500 networked characters on paths in one scene (the client's number), at low on the floor GPU at the cap, recorded beside 54.0's baseline; pictures of the crowd opened. The time is recorded, not gating. | the recorded frame, GPU and main-thread times at 100, 250 and 500; the pictures' read; **motion unverified** until the owner looks |
| 54b close | Review, fixes, the phase run, the read, the acceptance page; merged on the owner's word. | as every close |

### 54c — tools

| Item | Builds | Proven by |
|---|---|---|
| 54.16 | **Diagnostics** (N11). A Play overlay and the `net` section: networked objects, corrections a second, the spawn queue; a ring of the last N messages (time, direction, length, first bytes; a secret one its length only) saved as a file; a decoder the game registers names a message. | unit over MCP: 300 networked objects reported; the last 200 messages fetched with decoded names |
| 54.17 | **Playtests against a recorded or mock server** (N12). `tl_playtest`, `tl_play_start` and the CLI take an endpoint's source: live, a recording, or a mock server script from the game's folder; an input script can wait for a network event by its decoded name. | unit: one playtest passes against a recording with no server, and against the mock |
| 54.18 | **The manual.** A chapter for online games (the connection, messages in the step, networked objects, testing without a server) and the `ctx.net` reference; the answers file updated. | the docs check; the reference generated from the build |
| 54c close | Review, fixes, one check, the acceptance page; merged on the owner's word. | as every close |

## 5. How this phase is run

Three sub-phases, each closed, accepted and merged by itself: a game can log in and talk after 54a, show and move
a town after 54b, and test in CI after 54c. Foundations named first, none rebuilt: the simulation worker and its
recorded input (events), the spawn path (the pool and queue), the mover's follower (paths), the world's surface
read (ground height), the budget table and profiler (design page §6 row 7: the event and spawn budgets), the
content closure and the export scan (endpoints), `tl_game_observe` and `ctx.stats` (counters). No new input path,
no second recording, no second follower.

**Estimate** (agent time, unmeasured): 125–195 h. 54a 45–70, 54b 55–85, 54c 25–40. Largest single items: 54.3,
54.10–54.11 and 54.14. Gate time: about eight checks a sub-phase and one phase run, at 54b's close.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **The crowd's size.** Answered 2026-12-09: the bench on the local Iris Xe is a baseline only, not a decision
   point. The networked-object path is built for the client's 500; what the floor GPU makes of them is recorded
   with its cause, and drawing many characters cheaply is the characters phase's work (§10).
2. **A hidden tab.** Default: the game keeps stepping at 2 Hz with no drawing, and sound plays as it does today,
   so a player hears being attacked.
3. **A lost connection.** Default: the engine shows nothing itself; the game gets the event and decides (a
   message, a return to login, a reconnect).
4. **Recordings of a login.** Default: a recorded run never holds a password or a secret send; its replay shows
   the login passing against the recorded server.
5. **The order.** Default: 54 after 52 and the rest of 53; worlds loaded on demand (N9) is phase 55 after it.

## 7. Decision log

- 2026-12-08 (owner): network only for now; shaped for local co-op, server-hosted co-op and a headless server
  export later; networking is a component an object opts into, never a property of every object; what is left
  out is written down (§10). Register rows of the same date.
- 2026-12-08 (default chosen, owner to confirm): two components (`netObject`, `netTransform`); no stored
  authority field while external is the only mode; the socket in the simulation worker; the engine keeps the
  network id table (the client asked for it, and later replication needs it); secrets stored as a length.
- 2026-12-08 (default chosen): N6's "commands kept by sequence number and replayed on a correction" is not built:
  with path movement the game resends from the corrected point. It is M7 in §10.
- 2026-12-08 (default chosen): N9 is not in 54; it changes how exports are packaged and is its own phase (55).

- 2026-12-09 (owner): plan approved. The crowd bench is a baseline, not a hard decision point ("the local Iris Xe
  kinda sucks"); q2–q5's defaults stand. Register row of the same date.

- 2026-12-10 (lead default): the tests' WebSocket server is `ws` 8.21.3, already a pinned dependency (Node 22
  has a client only). The 30-minute hidden-tab run is a hand run, recorded as not run; the crowd bench waits for 54.15.
- 2026-12-10 (lead default): the runtime holds no socket. `ctx.net` requests leave after the step and events come
  back on a later frame (the asset handles' model); the thread that holds the runtime services them with one
  `NetHost`: the worker by default, the page in single mode, Node in tests.

- 2026-12-10 (lead default): endpoints are `content.netEndpoints` [{ id, url, playUrl? }], set whole by
  `setNetEndpoints`; addresses carry no credentials, query or fragment (a token goes in the game's own messages).
  The ids and addresses reach the page from where it runs (Play: the page config the backend writes with the
  policy; an export: `network.json`), not through the content manifest, so a deploy-time edit needs no rebuild.
- 2026-12-10 (lead default): a worker runs under its own script's policy, so Play asks for the worker script with
  `?content=<id>` when the play has endpoints and that response carries the play's `connect-src` (the worker
  script stays cached for plays without endpoints).
- 2026-12-10 (lead default): `ctx.net` keeps one live connection per endpoint; the bounded outgoing buffer is
  1 MiB per connection a step (runtime: `send` returns false) and 1 MiB unsent on the socket (host: an `error`
  event "overflow", the message not sent); a message is at most 1 MiB both ways (a bigger received one closes
  the link with 1009); 256 events ride on one frame, the rest wait (54.3 adds the byte budget).

- 2026-12-10 (lead default): the step's event budget is 256 events and 256 KiB of message bytes (the first waiting
  event always rides, so a 1 MiB message is never stuck), and a step makes at most 1,024 sends. They are counts,
  the same at every tier and in a replay, so they are not rows of the frame budget table (milliseconds by tier);
  they are defined once in runtime `net.ts` beside the other riding queues' caps.
- 2026-12-10 (lead default): the recording is the input source's: `ActionSource.record(frame)` gets, at the end
  of every sampled step, the frame as applied (every riding entry, network events included) and the step's sends
  as `ActionFrame.netSent` ({c, n, d} or a secret's {c, n, s: true}); `recordingText` / `parseRecordingText` write
  it as JSON with bytes as hex. No second log. A replay (`recorded` source) takes no live event, and the worker and
  the test harness give its `NetHost` the recorded transport (no socket; sends counted). Capturing a worker play's
  recording for tools is 54.17's (playtests against a recording).
- 2026-12-10 (lead default): a hidden page runs frames at `hidden_step_hz` (project setting, Engine group, 1–30,
  default 2); each hidden frame's catch-up bound is its own interval (`hiddenCatchUpSeconds`: 1 / hz, at least the
  drawn 0.1 s, at most 1 s), so game time and game-timed keep-alives keep pace with real time while hidden (lead
  call, replacing the first build's 0.1 s bound, which ran a 2 Hz game at a fifth of real time and would get a
  player dropped); a timer firing late drops only its lateness. On return the first drawn frame takes the usual
  0.1 s bound, so the hidden span is never played out in a burst. The worker drives itself on its own timer and clock (set to the page's at the
  change) and posts nothing to draw; single-thread mode's own frame loop does the same with a page timer, and the
  host skips `renderFrame` while the document is hidden. The change is input: `input.hidden` in the frame's input
  status (sent once each way), read as `ctx.input.pageHidden()` (graph node "Page hidden").
- 2026-12-10 (lead default): "networked objects stand at their latest state on return" has no object to apply to
  until `netTransform` (54.10): its snapshot buffer then jumps to the newest snapshot after a hidden span instead
  of interpolating through it. 54.4 builds the step side only (no catch-up burst).
- 2026-12-10 (lead default): a session needs nothing new in the runtime: `ctx.net`'s connections and their waiting
  events belong to the runtime instance, which lives for the play; scene loads, unloads and reloads and a run
  restart never touch them, and a step that samples no input (a settle step) leaves the waiting events for the next
  sampled one. A new run's script calling `open` gets the live connection. The game's session state lives on a
  Keep loaded object; no session store is added (the test shows the Keep loaded object enough).
- 2026-12-10 (lead default): the clock's local time is the network clock events are stamped with; a sampled step
  reads it from its frame (`ActionFrame.netTime`, added once a connection was opened, a replay's frame carries its
  own), so `ctx.net.time.now()` (the ping's stamp), `sample(endpoint, sent, server, received?)` (received: the
  endpoint's newest message this step), `serverTime` and `rtt` rebuild the same at every step of a replay. The
  estimate: mean offset of the quicker half of the last 48 samples (`NET_CLOCK_SAMPLES`), round trip their
  median; no slewing (a game that needs a monotonic server time holds the larger of its last two reads).
- 2026-12-10 (lead default): the link conditioner wraps the play's transport (socket or a test's) in the game host:
  delay and seeded jitter each way with order kept (a lane's arrivals never go backwards, one timer hands over
  what is due), a bandwidth limit each way, a forced disconnect as a lost connection (1006, what was on the way
  lost); no packet loss (a WebSocket loses none; a drop is the disconnect). The seed's stream is per link in open
  order. It is a test setting, never project data: `link` on the Play start options (tl_play_start, the editor's
  Play from… as JSON, tl_playtest for every run), checked by `netLinkConditionsOf` (project-model, limits subpath).
- 2026-12-10 (lead default): the counters are the simulation's, not the socket's: a message in when a step
  delivers it, out when a step sends it (a secret by its length), per second of game time, so they replay the
  same; `ctx.stats.net` (joined to the page's stats where scripts read them) and the observation's `net` section
  (read from the runtime diagnostics' `net`, so no new runtime member). Queue depth is the events waiting for a
  step; the conditioner's in-flight messages are not counted.
- 2026-12-10 (lead default): a password input is `password: true` on the UI input widget (masked, `autocomplete
  current-password`, binds no value: the model refuses one, the field empties on submit). Its submit is queued
  with the text (`secret: true`); the runtime keeps the text beside its UI queue and the frame carries the length
  (`secret: n`, no value), so a recording never holds it; scripts read `{ value: text, secret: true }` in that step
  only. A replay, which never had the text, reads as many `*` (same length, so a secret send's recorded length
  matches); a script that keeps the password in its state diverges in a replay, as documented. An event action
  with its own value is not secret.
- 2026-12-11 (lead default): `netObject` is { space, netId }: a space is named as an endpoint id is (the space of an
  endpoint is timed by that endpoint's server clock; any other name has no clock), a network id an unsigned 32-bit
  integer (what a server's typed arrays carry). Both components join the gameplay blocks' registry (one validator and
  canonicalizer, prefabs and commands with it). The table lives in `ctx.net` (`NetObjects`, runtime `net-objects.ts`),
  filled as objects attach and emptied as they leave; a second object with a taken id is refused (`net_id_taken`,
  kept out of the table, not promoted when the first leaves). `netTransform` excludes controller, mover, patrol and
  gravity, and needs `netObject` (a scene error, `component_missing`).
- 2026-12-11 (lead default): `ctx.net.objects.snapshots(space, { ids (n), times (n, server ms), positions (3n),
  rotations? (4n quaternions) | yaws? (n, radians about +Y, 0 = +Z) })`, typed arrays (any array of numbers taken),
  at most 4,096 objects a batch (`NET_OBJECT_BATCH_MAX`); returns how many were taken. A buffer of 32 snapshots an
  object (`NET_SNAPSHOT_SLOTS`, kept in time order, made on its first snapshot); drawn `delay` behind the space's
  server time, lerp and slerp between the two around it, past the newest the last two's velocity for at most
  `extrapolate`, then it stands. Two snapshots more than `snap` apart: it stands at the first until the second's time
  (never slid across). No clock (a space that is no endpoint, or before the first sample): it stands at the newest.
  The newest batch of either kind (snapshots or a path) replaces the other. 54.4's rule: on the step the page is
  shown again each snapshot object keeps only its newest snapshot and stands at the newest it knows until one
  reaches its draw time (a late backlog is never played out).
- 2026-12-11 (lead default): `ctx.net.objects.paths(space, { ids (n), starts (n, server ms at the first point),
  speeds (n, m/s), counts (n, 1–64 points each), points (3 × the counts' sum, x y z in turn), facings? (n yaws; NaN:
  along travel) })`; the distance along is speed × (server time − start), walked by the one follower (runtime
  `path-follower.ts`: movers, patrols and these; its new `seekPath` stands a clock-timed path at a distance, over
  again from the start if the clock moved back; 64 points is what one advance crosses). With `ground` the height is
  the world's surface read (`ctx.voxels.surfaceAt`'s, first world), read again only in a new half-metre column, from
  the last ground first, else outward from the point's height in 4 m steps up to 64 m (`NET_GROUND_REACH_M`: one read
  finds a surface within 2 m); none found: the point's own height. Events `ctx.net.objects.events(space?)`: a
  `waypoint` (index) for each inner point and `arrived` (the last index) in the step whose server time first reaches
  it, read by the next step's scripts as the primitives' events are.
- 2026-12-11 (lead default): the animator feed is two `netTransform` fields, `speedParam` (float, ground m/s) and `movingParam` (bool, above 0.05 m/s, `NET_MOVING_SPEED`), absent "speed"/"moving" as a player character's, "" none; set each step on the object's animators and its children's; along a server path the path's own speed (corners not cut), else the drawn ground displacement (a snap reads 0).
- 2026-12-11 (lead default): a collider on a `netTransform` object is made kinematic by the collider system's existing rule (an object moved by something other than physics), posed from its drawn transform: rays and `pickAt` find it, physics never moves it. `pickAt` shares the ray cast the test proves; a pointer pick in a browser is unverified.
- 2026-12-11 (lead default): prediction is `netTransform.predict` + `correctDistance` (2 m) + `correctTime` (0.2 s); `ctx.net.objects.predict(space, netId, { velocity } | { points, speed }, facing?)`. The predicted object stands on the server time its moves are applied at (server clock + rtt/2, end of the step): each step's position is kept at that time (128 kept, `NET_PREDICT_HISTORY`), a snapshot is compared with the kept position at its time (the prediction and the later kept ones move by the error, the drawn offset shrinks linearly over correctTime; past correctDistance it snaps); a server path replaces the prediction, read at that time, its difference corrected so. A walk is the shared follower's `advancePath`. A `corrected` event (`error`, `snapped`) for corrections of 1 cm or more (`NET_CORRECTION_EVENT_M`).
- 2026-12-11 (lead default): `ctx.net.objects.spawn(space, { prefab, ids, positions, yaws? | rotations?, properties? })` queues copies of a prefab whose root has `netObject` (the copy's root takes the space and id); the queue spends the arbiter's new `netSpawn` slice (2 ms, sim) at `SPAWN_COST_MS` (0.1 ms, the spawn comment's measure, now one constant) a spawned object, counted, not timed, so replays release alike; at least one a step; through the spawn path (`SpawnRequests.netCopy` + the entity set's add). A copy turns about any axis (the side view's rotate-about-Z rule is not applied).
- 2026-12-11 (lead default): `despawn(space, ids?)`: rows leave at once, the copies at the next boundary; a copy with no script parks in a pool of its space and prefab (switched off through `EntityAccess.switchNow`, as `object.active`), reused by the next spawn of that prefab there (placed, switched on, new row, animators restarted, charged as a spawn); a copy with a script is destroyed (its script's state cannot be restarted). No ids: the space's copies, pools and queue go (a map change). Copies belong to no scene and to no save.
- 2026-12-11 (lead default): the crowd bench (500 networked skinned characters drawn at low, at the cap) is not run: no bench harness draws networked characters, and building one is more than the owner's one quick run allows; 54.15 is proven by counts (`net-crowd.test.ts`) and the bench is recorded as not run in §9.
- 2026-12-11 (lead default): diagnostics: the runtime keeps a ring of the newest 256 messages both ways (`NET_MESSAGE_LOG_SIZE`, runtime `net-log.ts`): seq, the step's local time, endpoint, direction, length, the first 16 bytes as hex, and the name `ctx.net.decoder(endpoint, (bytes, direction) => name | null)` gave as it entered (a secret send: length only, never decoded). Read by the observation's `netMessages` section (only when named) and saved to a file by the playtest CLI; the `net` section gains `objects` {count, moving, correctionsPerSecond, spawnQueued, pooled}; the stats overlay (F3) adds a line a connection and one for the objects. The overlay has no save button (a browser download, unverified): the file is the CLI's.
- 2026-12-11 (lead default): playtests' endpoint sources are a Play start option `net` {endpointId: {source: live} | {source: recording, file, connection?} | {source: mock, script}} (project-model `netSourcesOf`, field by field; files relative inside the game folder), taken by tl_play_start, tl_playtest and the CLI (`--net ID=live|recording:FILE[#N]|mock:FILE`). The backend (`NetSourceHost`) serves each on 127.0.0.1 (a free port) for the play's life and gives Play that `ws://` address, so nothing in the page, worker or runtime changes. A recording replays the chosen connection's received messages and close at their times after it opened, to every connection; a mock is a Node module (`export default {open?, message?, close?}`, link {id, send, close}) run on a worker thread of the backend, ended with the play. An input frame `{stepOffset, waitNet: {name, endpoint?, maxSteps? (1200)}}` steps on, neutral, 12 steps at a time until an incoming message the game's decoder names so arrives after the run began or the previous wait's message; runs report `waits`; `netLog` adds each run's `netMessages` (the CLI's `--net-log FILE`). The playtest file of a live recording from Play is not wired (roadmap noted line).
- 2026-12-11 (lead default): every export writes `network.json` (no endpoints: `{"endpoints": {}}`) rather than the page reading it only when endpoints are declared: the manifest names no endpoints, and carrying a flag through it is more than one always-present 20-byte file; the page always reads it, so a missing file is a deploy mistake said on the console (the gate's export check had counted the failed read as an error).

## 8. Progress

| Item | State |
|---|---|
| 54.0 | done 2026-12-10 — survey in §9: three current, `ws` reused, the socket where the simulation runs; hand run and bench not run |
| 54.1 | done 2026-12-10 — `content.netEndpoints` + `setNetEndpoints`, Network card, Play policy exact (page and worker script), export `network.json` (cb7ee787); the transport's scan exception (927e46c4) |
| 54.2 | done 2026-12-10 — `ctx.net` (open, connection, events; connection state, send, close), events as frame input, `NetHost` + socket transport where the simulation runs (cb7ee787) |
| 54.3 | done 2026-12-10 — byte budget with carry-over, `ActionSource.record` + `ActionFrame.netSent` (secret by length), recording text, recorded transport for replays (c4d9cb3a) |
| 54.4 | done 2026-12-10 — `hidden_step_hz` (2), worker and page frame loop step on a timer while hidden, no drawing, `ctx.input.pageHidden()`; no catch-up burst on return; browser run unverified (78b1cbb2) |
| 54.5 | done 2026-12-10 — proven as built: connections live with the play across scene swaps (two voxel worlds), a reload and a run restart; nothing lost or reordered (67ff6cfa) |
| 54.6 | done 2026-12-10 — `ctx.net.time.now/sample`, `ctx.net.serverTime/rtt` per endpoint, `ActionFrame.netTime`; 100 % of reports within 20 ms on a 150 ms-jitter link, replay identical (9fcabd9b) |
| 54.7 | done 2026-12-10 — seeded link conditioner (delay, jitter, bandwidth, forced disconnect) as Play/playtest `link`; counters in `ctx.stats.net` and observe `net`, equal to a real server's counts (9ff37892) |
| 54.8 | done 2026-12-10 — `password: true` UI input: masked, text once in its submit (`secret: true`), frames keep its length; absent from recording, observation, diagnostics, save; login replay passes (d1cd3dda) |
| 54a close | not held (lean run, owner 2026-12-10): one `gate.sh check` green 2026-12-11 (416222e2) before the merge |
| 54.9 | done 2026-12-11 — `netObject` + `netTransform` components (blocks registry, commands, Inspector cards), the table in `ctx.net.objects` (`find`); 10,000 props: no row, no state; a duplicate id refused (512baa88) |
| 54.10 | done 2026-12-11 — `ctx.net.objects.snapshots` (typed batch), buffer, draw delay, bounded extrapolation, snap; moved in the transform phase; a track within 3.1 mm under jitter; back from hidden it holds at the newest (fb0736c0) |
| 54.11 | done 2026-12-11 — `ctx.net.objects.paths` (typed batch) on the server clock, ground from the world's surface read, facing along travel or set, waypoint and arrival events; one follower (mover, patrol, net) owned by the redefinition check (ea806055) |
| 54.12 | done 2026-12-11 — `netTransform.speedParam`/`movingParam` fed to its animators (and children's) from its motion; its collider a kinematic body posed where drawn: rays hit it, physics never moves it (16fd9c56) |
| 54.13 | done 2026-12-11 — `netTransform.predict`, `correctDistance`, `correctTime`; `ctx.net.objects.predict` (velocity or walk); snapshots compared at their time, server paths replace it; smooth within, snap beyond; `corrected` event; 200 ms link test (16fd9c56) |
| 54.14 | done 2026-12-11 — `ctx.net.objects.spawn` (queued, the arbiter's `netSpawn` slice at `SPAWN_COST_MS` a spawned object), `despawn` (pool a space and prefab for script-less copies; whole space at once); 400 in 20 steps, count back to start (f2a9fbf3) |
| 54.15 | done 2026-12-11 — 500 networked characters on paths proven by counts: spawned within the budget, all 500 moving at every step with their animators fed; the GPU bench not run (§9) (1aabe899) |
| 54b close | not held (lean run, owner 2026-12-10): one `gate.sh check` green 2026-12-11 (416222e2) before the merge |
| 54.16 | done 2026-12-11 — `ctx.net.decoder`, a ring of the newest 256 messages (observe `netMessages`), `net.objects` (count, corrections/s, spawn queue) in observe and the F3 overlay (55cdddf1) |
| 54.17 | done 2026-12-11 — Play start `net` sources (live, a recording, a mock script) served by the backend on localhost; tl_play_start, tl_playtest, CLI `--net`; input waits `waitNet` by decoded name; `netLog`; Play's own recording for tools not wired (roadmap) (121be168) |
| 54.18 | done 2026-12-11 — manual chapter `features/online.md` (connection, messages in the step, networked objects, testing without a server), `ctx.net` reference generated; answers file, charter updated; 7 stale reference links fixed (fac668a0) |
| 54c close | not held (lean run, owner 2026-12-10): one `gate.sh check` green 2026-12-11 (416222e2) before the merge |

## 9. Results

### 54.17 — playtests against a recorded or mock server (2026-12-11)

- `tests/integration/net/net-playtest-sources.test.ts`: the runner (`runPlaytest`) over a stand-in of the play routes
  that starts the backend's `NetSourceHost` and a real runtime (single thread, Node's WebSocket client), a game folder
  on disk. Against a recording file and against a mock script, no game server: the play's start carried the source;
  the input script's `waitNet` saw the `welcome` by the game's decoded name after some steps; the game logged
  "welcomed" and three ticks; the run's message log read out:hello, in:welcome, in:tick ×3. Refusals: an undeclared
  endpoint, a missing file, a mock that does not load (`field_value`). `play-start.test.ts` (the option field by
  field, 10 bad shapes), `playtest.test.ts` (`splitWaits`). A real Play in a browser with a source, and the CLI against
  a running backend: **unverified** (no browser test).

### 54.16 — diagnostics (2026-12-11)

- `tests/integration/net/net-diagnostics.test.ts`, real `ws` server, page and real worker: 300 networked objects
  reported as `{count 300, moving 300, correctionsPerSecond 0, spawnQueued 0, pooled 0}`; of 277 messages (250 in,
  27 out) the last 200 fetched in seq order, each named by the game's decoder (`in:move`, `in:chat`, `out:ack`), with
  its length and first bytes; the secret login was `{length 15, head '', secret: true}` with no name (the decoder
  never saw it). `frame-stats.test.ts`: the overlay's connection and objects lines. The observation over MCP and the
  overlay in a browser: **unverified** (no browser test; the page reads the same access calls the test does).

### 54.15 — the crowd (2026-12-11)

- `tests/integration/net/net-crowd.test.ts`, a real runtime: 500 copies of a character prefab (`netObject`,
  `netTransform`, a model, a locomotion animator) spawned by one batch, all in the table after the budget's 25 steps;
  one typed `paths` batch gave each a 3 m walk at 1.5 m/s on the server's clock. On every one of 200+ whole steps of
  the walk all 500 moved, each on its own line at the path's distance (1e-6 m), and all 500 animators read
  `moving` at speed 1.5; at the end all 500 stood on their last points, `moving` false.
- **The bench is not run**: frame, GPU and main-thread times of 100, 250 and 500 drawn characters at low on this
  host's Iris Xe (a shared box) are **not measured** (no harness draws networked characters; §7). The crowd's motion
  and its cost on screen are **unverified** until the owner looks.

### 54.14 — bulk spawn, despawn and the pool (2026-12-11)

- `tests/integration/net/net-spawns.test.ts`, a real runtime: the budget gives 20 copies a step (2 ms / 0.1 ms), so 400
  take 20 steps; after k boundaries exactly min(400, 20k) were alive and in the table, all 400 at the 20th, each at its
  start position and yaw. 100 despawned left `find` in the same step and were pooled (switched off) at the boundary;
  100 new ids took exactly those objects (no spawn id handed out), placed and switched on. Scripted copies took their
  own `hp` (5, 6, the prefab's 1) and one despawned was destroyed. A whole-space despawn with 10 pooled and 50 just
  queued returned the object count to its start and left 0 rows, queued, pooled and spawned; a second crowd and a
  second map change did the same. The copies drawn in a browser: **unverified**.

### 54.13 — prediction and correction (2026-12-11)

- `tests/integration/net/net-predict.test.ts`, a real runtime on a simulated 200 ms link (100 ms each way, the clock's
  samples saying so: rtt 200), a server written in the test applying the client's moves when they reach it and
  answering with 20 Hz snapshots and paths. Keys held a second at 4 m/s: moved a step's worth (3.33 cm) in the step
  of the command; the snapshots never disagreed by 1 cm (no correction event); let go, it ended 4e-12 m from the
  server's end (the simulated link has no jitter, so this is the method's agreement, not a noisy link's). A click,
  answered by the server's path, a door shutting on it 1 s in: when the stop arrived the object had walked 0.83 m on;
  one correction event (0.83 m, not snapped), pulled back in 24 steps (0.2 s) moving at most 3.5 cm a step, then
  exactly at the stop. A 30 m teleport snapshot snapped at once (event `snapped`). Felt in a browser: **unverified**.

### 54.12 — animator feed and picking (2026-12-11)

- `tests/integration/net/net-anim-pick.test.ts`, a real runtime with the Rapier backend: a walker on a server path at
  3 m/s fed its animator and its model child's `speed` = 3 (to 1e-9) and `moving` = true on each of 700+ whole steps of
  the walk, 0 / false on the 100+ after it arrived; an object whose transform names "" kept its animator's defaults.
  A script's ray down through where the last step left the walker hit it on every one of 500+ steps, the place it left
  was empty, and its height stayed the path's (gravity never moved it); with the collider rule's new line removed the
  rays miss. Pointer picks share the ray cast; one in a browser is **unverified**.

### 54.11 — path following (2026-12-11)

- `tests/integration/net/net-paths.test.ts`, a real runtime on a real voxel world (rolling ground 0.5–5 m high along
  the path, region files on disk built for the test, streamed by `worker_threads` workers), the server's clock
  987,654.5 ms ahead: a flat path (y 0) round three corners at 3 m/s, given as typed arrays. On all 2,579 steps
  compared the walker's height equals the surface read under it, it faces along its stretch; its two waypoint
  events and its arrival came in the step whose server time first reached each (all 8.3 ms, one step, or less
  after), once, in order, and the script read the same four a step later; it ended on the last point, on the ground.
  A second object (set yaw 1 rad, ground off) kept the path's height and that yaw. The redefinition check finds no
  definition of the follower outside `path-follower.ts`; the mover, patrol and climb tests pass unchanged. Motion
  seen in a browser: **unverified**.

### 54.10 — snapshot interpolation (2026-12-11)

- `tests/integration/net/net-transform.test.ts`, a real runtime, the server's clock 4,321,987.25 ms ahead (the
  estimate fed by the script's samples): a curve (10 m sine across, 3 m/s along) at 20 snapshots a second, each
  arriving 40 ms plus a seeded 0–60 ms late, fed as `Uint32Array`/`Float64Array`/`Float32Array` batches, drawn 0.2 s
  behind: over 2,977 steps the worst distance from the track at the draw time 3.1 mm, the yaw's 6e-8 rad. Silent
  after 2 m/s: 30 steps extrapolated at that speed, then 199 standing exactly 0.5 m (0.25 s) on. A 50 m jump (snap
  5 m) never drawn between its ends; a 3 m step slid across. Two seconds hidden, then the backlog 5 snapshots a step:
  for the 7 steps until one reached the draw time the object stood at the newest snapshot known, never moving back,
  then drawn 0.1 s behind again. Motion seen in a browser: **unverified** (no picture in this item).

### 54.9 — `netObject` (2026-12-11)

- `tests/integration/net/net-objects.test.ts`, a real runtime: a scene of 10,000 props without the component has 0
  table rows and 0 objects with network state while the script's `find` runs every step; with three networked objects
  among them, two take rows, the third (a taken id in its space) is refused once (`net_id_taken`) and has none, the
  same id in another space is its own row; a spawned copy takes its row and gives it back when destroyed.
  `packages/commands/src/net-components.test.ts`: stored canonical in field order, bad values refused, a transform
  without an identity refused (`component_missing`), undo/redo. The Inspector cards come from the descriptors (the
  Inspector field test edits each field over HTTP); the cards drawn in a browser are **unverified**.

### 54.8 — a masked text input (2026-12-10)

- `tests/integration/net/password-login.test.ts`, real `ws` server, page and real worker: the password submitted
  at frame 40, sent secret, the server answered OK (got it twice: once a mode); the script saw one secret submit.
  The password (text and hex) is in neither the recording file, the game observation, the runtime diagnostics
  nor the save; the recording's submit is `{…, secret: 28}` and its secret send length 28. Replayed with the
  server gone (page and worker): every step's digest equal, the sends equal (the secret by length).
  `ui-layer.test.ts`: type password, the secret submit, the field emptied. A real browser's masked field and
  its autofill are **unverified** (no browser test).

### 54.7 — the link conditioner and counters (2026-12-10)

- `packages/game-host/src/net-link.test.ts` (driven clock, a stand-in link, 300 messages of 16 B–4 KiB each way at
  delay 40, jitter 60 ms, 256 KiB/s): seed 7 twice gives the same 600 arrival times and order, seed 8 others; each
  way in order, none sooner than the delay; a drop at 0.5 s closes 1006, nothing arrives after, later sends refused.
- `tests/integration/net/net-counters.test.ts`, real `ws` server over the conditioner (15 ms, 10 ms jitter,
  512 KiB/s), page and real worker: 200 messages each way plus a report a second; the observation's in/out
  messages and bytes equal the server's, queued 0, last second 1 out (the report), 0 in; every `ctx.stats.net`
  report's sent count equals the server's received count at that moment. The editor's Play from… field and a
  real browser Play with `link` are **unverified** (no browser test).

### 54.6 — the clock (2026-12-10)

- `tests/integration/net/net-clock.test.ts`, the production game host on a driven clock, a simulated link (each
  leg 20 ms plus a seeded share of 150 ms), the server's clock 4,321,987.25 ms ahead: 90 s, four pings a second;
  310 of 310 reports once the window was full within 20 ms of the server's clock (16 samples kept, best quarter:
  87 %; the window was widened to 48, best half). Replayed from its recording with no link: every step's digest
  (the estimate included) and every report sent equal the live run's.

### 54.5 — a session across scenes and runs (2026-12-10)

- `tests/integration/net/session-scenes.test.ts`: a real runtime, two scenes each with its own voxel world (region
  files on disk, streamed by worker threads), the client on a Keep loaded object, a real `ws` server sending a
  numbered message every 3 ms. A → B (B read 30 frames late, as a slow disk), B reloaded, the run restarted, B → A:
  270 messages sent over 274 frames, all 270 received once and in order, one socket, one `open`, no close; the
  worlds opened a, b, b, a. Nothing in the runtime needed changing for it.

### 54.4 — a hidden page (2026-12-10)

- `tests/integration/net/hidden-page.test.ts`, the worker core with its clock and timer driven by hand: 60 s
  hidden at 2 Hz, 120 timer frames and 7,200 ± 1 steps (each frame catches up its 0.5 s), none dropped, no page
  frame; the game's one-a-second keep-alives went on at the real-time rate (59–61 over the minute, one per 120
  steps run); the script saw hidden and shown once each as input; on return (the page 2 s past the last hidden
  frame) the first page frame ran at most 12 steps, not a burst. `packages/runtime/src/hidden-floor.test.ts`:
  the page's own loop (single-thread) moves to the timer and back. A real browser's hidden tab (Edge, Chrome, 30
  minutes; worker timer throttling, the socket) is **unverified** (a hand run).

### 54.3 — events as recorded input (2026-12-10)

- `tests/integration/net/recorded-session.test.ts`, real `ws` server: a live session of 956 steps (the server
  talking every 15 ms and answering each message: about 7,600 events and as many sends) recorded, written to a
  file and read back; replayed with the server closed, on the page's thread and in a real worker, every step's
  digest equals the live run's; the page replay's sends equal the live ones (count, bytes, SHA-256 of the bytes)
  and the object's position is equal. The secret login (24 bytes) is in the file as its length only (neither its
  text nor its hex). A burst of 2,000 × 2 KiB rode in order, each once, at most 128 a step (the byte budget).

### 54.1–54.2 — endpoints and the connection (2026-12-10)

- Proven over HTTP on a real backend (`tests/integration/net/endpoints-http.test.ts`): the play shell's
  `connect-src` is exactly `'self' blob:` plus the two declared Play addresses; the worker script asked with the
  play's content id carries the same list, without it the plain policy; the export writes `network.json` with
  the export addresses only (no address in the manifest, page or scripts); a hand-edited copy is the one read, a
  `ws://` entry in it refused. Bad addresses and duplicate ids are refused; undo/redo restore the list.
- Proven with a real `ws` server, in the page and in a real worker (`tests/integration/net/connection.test.ts`,
  both modes): an undeclared id refused with `net_endpoint_unknown`; 16 KiB out and echoed back (byte sums
  equal); 6 keep-alives of 2 bytes counted by the server over 60 s of game time; 17 × 64 KiB in one step: 16
  queued, the 17th refused (the server got 16); the server's close (4000, "bye") seen as an event, state closed.
- The export's scripts hold the socket constructor once each (`globalThis.WebSocket`, the transport) and nowhere
  else (`js/main.js`, `js/sim-worker.js`). A real browser's socket in Play and in an export: **unverified**
  (no browser test by rule; the owner's first online session shows it).

### 54.0 — the opening (2026-12-10)

- **three.js**: pinned 0.187.0; `npm view three version` = 0.187.0, the latest release. Nothing to assess against
  `docs/three-upgrade-checklist.md`; no update.
- **Disk**: `df -h /` 22 GB free of 95 GB (77 %). **Slow list**: 34 lines in `tests/slow-unit-files.json`, not run.
- **Test server**: Node v22.22.1 has a global WebSocket *client* but no server. `ws` 8.21.3 is already a pinned
  dependency (`packages/backend/package.json`, pin in `tools/check-deps.mjs:40`) and tests already import it
  (`tests/integration/voxel-world/*.test.ts`); the network tests use it. No new dependency.
- **Measurements**: the 30-minute hidden tab in Edge and Chrome is a hand run: **not run, unverified**. 54.4
  builds on the browsers' documented behaviour (no `requestAnimationFrame` in a hidden tab; worker timers keep
  running, throttled to about once a second in some cases). The crowd bench is not run here (54.15 records it).

| Fact (§2) | Confirmed at | Note |
|---|---|---|
| Scripts' output scanned for `WebSocket`, `fetch(`, URLs | `packages/behavior-build/src/limits.ts:102-113` | stays |
| Play's policy: `connect-src 'self' blob:` | `packages/backend/src/static-routes.ts:60-76` (`previewCsp`), used for the shell at `preview-routes.ts:280,341` | the play's endpoints are added per play set |
| Export scan | `packages/exporter/src/export-content-scan.ts:175` (j counts `WebSocket`), `:260-289` (`assertRelativeClosure`: page, manifest, scene, content files); `export-m3.ts:369-376` (scripts and maps: only a, b, c, e, g, i are checked) | j was never checked in the scripts: 54.1 adds it, with the transport module's one named exception |
| Input path of the worker | `game-host/src/tick-input.ts` (the page's sample per tick), `runtime/src/runtime-input.ts:111-136` (host entries ride on the next sampled frame, `rideOnFrame`, a per-frame number with carry-over) | net events are one more riding entry (`ActionFrame.net`) |
| What a recording stores | `runtime/src/actions.ts:43-110` (`ActionFrame`: actions, pointer, commands, saves, input status, UI, dialogue, asset answers), `:559` (`createRecordedActionSource`) | events recorded with the frame (54.3 adds sent bytes) |
| Asset answers as input (the model followed) | `runtime/src/asset-handles.ts` (requests out after the step, answers in on a frame) | `ctx.net` is built the same way |
| Frame driven by `requestAnimationFrame` | `runtime/src/frame-loop.ts:50,68`, `game-host/src/sim-remote.ts:251,741` | hidden tab stops stepping (54.4) |
| Owned transforms 16 | `project-model/src/content-limits.ts:92` | untouched |
| 64 spawns a step, 16,384 alive | `runtime/src/spawn.ts:15,21` | 54.14 |
| Path follower of movers and patrols | `runtime/src/primitives.ts:60-144` (`pathLengths`, `advancePath`, `pathPosition`) | 54.11 shares it |
| Input per player | `runtime/src/actions.ts:43` (one `ActionFrame` a step, no player field), one `ActionSource` per runtime | **not per player**: M1 needs it |

**Where the socket lives.** Three hosts run the simulation: the worker (default; `game-host/src/sim-worker.ts`,
the same in Play and the export), the page itself (`single`, `game-host/src/threading.ts`; a browser without
workers or `?threads=off`; composed by `host.ts` with the same `composeGameRuntime`), and Node (unit tests drive
the runtime directly, or the worker core in `worker_threads`, `tests/integration/m22-worker/node-worker.ts`). The
runtime never touches a socket: `ctx.net` queues requests (open, send, close) that leave after the step, as asset
loads do, and the events come back as entries of a later frame. Whichever thread holds the runtime services the
requests with one `NetHost` (game-host) over a transport factory: in the worker and in single mode it is the
WebSocket transport (the global constructor of that thread), in Node the same code over Node's global client.
So the socket sits in the worker by default and in the page only where the simulation does.

## 10. Left out, noted for later

None of this is planned or sized. Each line says what it is and what in 54 it builds on.

**Engine-hosted multiplayer (the owner's end state):**

- **M1 Local co-op.** Several players on one simulation: input devices assigned to players, input kept per
  player, several controllers, a shared or split-screen camera. It needs no networking and can run before or
  after the rest. First question: is input per player today (54.0 reads it). Taken up 2026-12-26: players, their
  devices, joining and leaving, a split screen with a camera, a HUD and menus of each player's own, and one that joins
  and splits as they meet and part are built (`manual/features/players.md`), on slots that online players use too.
- **M2 to M6 online co-op** were taken up 2026-12-26 and built for co-op in `docs/plan-online-coop.md` (replication, a
  headless server export, hosting, joining mid-game, reconnecting; one game a server process, web sockets only). Not
  in it: interest (M3), more transports (M6), M7 and M8's checks on what a client sends. The lines below are the
  first notes.
- **M2 Replication.** Authority as an add-only field on `netObject` (host, or an owning player; absent =
  external), the engine sending and applying state itself: transforms, an animator's state, a script's chosen
  variables (new sync components an object opts into), spawns and despawns, ownership moving between players,
  messages between the same script on two machines. It feeds the `netTransform`, clock, queue and pool of 54.
- **M3 Interest.** Which client is sent which object (by distance, by cell), so a large world does not send
  everything to everyone.
- **M4 A headless server export.** The simulation run in Node with no renderer: physics, voxel collision,
  content read from disk. First item: whether the runtime runs in Node unchanged (it imports no editor or page
  code by rule; never tried).
- **M5 Hosted games.** One server process holding several games, a list of them, clients joining and leaving
  mid-game (a join is a snapshot, on the save path), reconnecting to a game.
- **M6 Transports.** A loopback for a player who hosts, WebRTC data channels, WebTransport (unreliable and
  unordered delivery), text frames. Each is one more implementation of 54.2's interface.
- **M7 Reconciliation.** Commands kept by sequence number and replayed after a correction, for direct-control
  movement under host authority; lag compensation for hits.
- **M8 A server's defences.** Tokens, rate limits, checks on what a client sends. Only once the engine hosts.

**For the online RPG client:**

- **Phase 55, worlds and content on demand** (N9): a world and the assets only it uses fetched on first entry,
  kept in the browser's storage by version, load progress, background preload, character parts on first use.
  Exports ship every world whole today.
- **The client's sections not yet written** (its note's "Sections to come"), each a later request batch:
  modular skinned characters and drawing crowds of them; windowed UI (drag and drop, scrolling lists, name plates
  and numbers over the world); worlds generated from imported heights and a walkable mask, weather and time of
  day set by the game; effects triggered by id on bones; script size limits (16 files of 64 KiB a script today).

**Not wanted:** mobile (owner, 2026-10-28; the client's note asks only that nothing rule it out, and nothing here
does).
