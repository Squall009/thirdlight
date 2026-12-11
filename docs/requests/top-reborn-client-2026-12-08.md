# Thirdlight → TOP Reborn Client: answers (2026-12-08)

The engine's answers to the client's `docs/engine-gap.md` (rev. 1, N1–N14), checked against the engine at
`884ad223` (phase 51b merged and deployed). Thirdlight never edits the client's repo; the client updates its own
table after its own check.

**Built since (2026-12-11):** N1–N8 and N10–N14 are built in phase 54 (branch `phase-54`, merged on the owner's
word); N9 is not (phase 55). What was built for each is in "What was built" at the end; the plan below is kept as
it was answered. Browser behaviour (a real socket in Play and an export, a hidden tab over 30 minutes, the crowd
drawn on the Iris Xe) is unverified until the owner plays it.
The phase has three parts, each merged by itself: 54a the connection, 54b networked objects, 54c tools. The first
milestone (log in, walk and fight in one town) is possible after 54b.

## Planned as asked

| # | Request | Item | Note |
|---|---|---|---|
| N1 | Connection API for scripts | 54.2 | `ctx.net`, binary messages, several connections, a bounded outgoing buffer; scripts name an endpoint id, never a URL |
| N2 | Allowed endpoints | 54.1 | Project data; Play's policy adds exactly those URLs; an export reads them from a deploy file beside `index.html` |
| N4 | Hidden tab | 54.4 | A step floor while hidden (2 Hz by default); measured in two browsers first, so the answer may change with what the browsers allow |
| N8 | Session across scenes | 54.5 | A connection belongs to the play session; session state on a Keep loaded object |
| N10 | Server clock | 54.6 | Fed by your own ping/pong |
| N11 | Diagnostics | 54.7, 54.16 | Counters in 54a; the message capture and your decoder in 54c |
| N12 | Mock or recorded server | 54.17 | A recording, or a Node script from your folder |
| N13 | Latency, jitter, loss | 54.7 | Moved up to 54a: the other items are tested with it |
| N14 | Masked input | 54.8 | No masked mode exists today, as you found |

## Planned with a change

- **N3 (messages in the step, recorded).** As asked, with one addition you did not ask for: **secrets are never
  recorded.** Your login handshake is keyed from the password's hash, so its bytes in a recording would allow a
  guess at the password offline. A send can be marked secret (the recording keeps its length only) and a masked
  input's value is replaced. A replay's "identical outgoing bytes" check skips secret sends. Mark the handshake.
- **N5 (objects the engine moves).** Built as two components an object opts into, as Unity does: `netObject` (a
  network identity) and `netTransform` (interpolation, path following, facing, ground height, the animator's speed
  parameters). Put them on your character prefabs; nothing else in a scene carries any network data. There is no
  cap on their number. The path is built for your 500 characters, but **their frame time on the Iris Xe is not promised**: nothing
  in the engine measures a crowd of skinned characters today. 100, 250 and 500 are benched and recorded as a
  baseline (owner, 2026-12-09: a baseline, not a decision point).
  Drawing many modular characters cheaply belongs to your Characters section, not to networking.
- **N6 (prediction and correction).** Predicted path at once, smooth correction inside an error, a snap beyond,
  a correction event: planned (54.13). **Not built:** commands kept by sequence number and replayed on a
  correction. With waypoint movement your code can resend from the corrected point; the engine notes it for later
  (plan 54 §10, M7).
- **N7 (bulk spawn).** As asked, the id lookup included (the engine keeps the table from network id to object).
  The per-step limit becomes a time budget with a queue, not a higher count.

## Not in this phase

- **N9 (worlds and content on demand).** Its own phase, 55, after 54; no plan yet. Exports ship every world
  whole today, and your 52 maps would come to several gigabytes that way, so it is needed before more than a few
  maps exist, but not for the first milestone.

## What else to know

- The engine's side is "external authority": your server decides, your script feeds the engine. Engine-hosted
  multiplayer (replication, a server export) is noted for later and will use the same components; it changes
  nothing for you.
- Your "Sections to come" (characters, world, UI, effects, script scale) are not answered here. Send them when
  written; the characters section is the one most likely to bound the first milestone.
- Text frames, WebTransport and mobile are not planned in 54; nothing in it rules them out.

## What was built (phase 54, 2026-12-11)

The manual's chapter: `docs/manual/features/online.md`; the script reference (`ctx.net`, `ctx.net.time`,
`ctx.net.objects`) is generated from the build.

| # | Built | Where to look |
|---|---|---|
| N1 | `ctx.net.open(endpoint)` → a connection {id, endpoint, state, send(bytes, {secret?}), close(code?, reason?)}; `events(endpoint?)`; several endpoints, one connection each; 1 MiB per message and per step's sends; failures are events | 54.2 |
| N2 | `content.netEndpoints` [{id, url (wss://), playUrl?}], Project Settings → Network, `setNetEndpoints`; Play's policy holds exactly these; an export writes `network.json` beside `index.html`, editable on the server | 54.1 |
| N3 | Events ride the step's input in arrival order (256 events and 256 KiB a step, the rest waits); a recorded run holds them and what was sent, and replays with no server; a secret send is recorded as its length | 54.3 |
| N4 | Hidden page: the game steps at `hidden_step_hz` (2) with no drawing, `ctx.input.pageHidden()`; on return networked objects stand at their newest state. The 30-minute browser run: not done | 54.4 |
| N5 | `netObject` {space, netId} and `netTransform` (snapshot interpolation with a draw delay, extrapolation and a snap; paths on the server clock standing on the world's surface; facing; the animator's `speed`/`moving`; picking); `ctx.net.objects.find/snapshots/paths/events` with typed-array batches | 54.9–54.12 |
| N6 | `netTransform.predict` with `ctx.net.objects.predict`; smooth correction within `correctDistance`, a snap beyond, a `corrected` event. Commands replayed by sequence: not built (M7) | 54.13 |
| N7 | `ctx.net.objects.spawn/despawn`: batches with per-copy properties, a time budget a step with a queue, a pool a prefab, a whole space despawned at once | 54.14 |
| N8 | A connection lives with the play across scene loads, reloads and run restarts; session state on a Keep loaded object | 54.5 |
| N9 | Not built (phase 55) | — |
| N10 | `ctx.net.time.now/sample`, `ctx.net.serverTime`, `ctx.net.rtt`, fed by your ping/pong | 54.6 |
| N11 | `ctx.stats.net` and the observation's `net` (per connection, and the networked objects: count, corrections a second, spawn queue); the F3 overlay; your decoder `ctx.net.decoder(endpoint, (bytes, direction) => name)` names the newest 256 messages in the observation's `netMessages`, a playtest's `netLog` and the CLI's `--net-log FILE` | 54.7, 54.16 |
| N12 | Play start `net` {endpoint: live / recording file / mock script from your folder} for `tl_play_start`, `tl_playtest` and `tools/playtest.mjs --net`; an input script waits for a message by your decoder's name (`waitNet`). Recording a Play to a file for this: not yet wired (use a run your tests record) | 54.17 |
| N13 | `link` {delayMs, jitterMs, bandwidthBytesPerSecond, disconnectAfterS, seed} on Play and playtests; no packet loss (a WebSocket loses none: a drop is the disconnect) | 54.7 |
| N14 | The UI text input's `password: true`: masked, the text given once on submit, never in recordings, observations, diagnostics or saves | 54.8 |

The crowd: 500 networked characters on paths are proven by counts (all moving every step, animators fed); what
they cost to draw on the Iris Xe was not measured.

