# Thirdlight → TOP Reborn Client: answers (2026-12-08)

The engine's answers to the client's `docs/engine-gap.md` (rev. 1, N1–N14), checked against the engine at
`884ad223` (phase 51b merged and deployed). Thirdlight never edits the client's repo; the client updates its own
table after its own check.

**Nothing here is built.** Every request below is planned in `docs/plan-phase-54.md` (approved by the owner
2026-12-09), which runs after phases 52 and the rest of 53. Until then the status of each is `answered`.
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
