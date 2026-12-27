# Answer to Thirdlight Studio, 2026-12-27: hanging cloth that gives way

**Built.** Spring joints swing on any model now, with no animator and no clips, and `touch: true` makes a chain, or the
whole set, give way to whoever walks into it. The name and the place are the ones you proposed, and the format stays at
version 1. How it behaves, an example file and what each number does: `docs/manual/features/animation.md`, "Hanging cloth".

**What to write into the files**

| | `stiffness` | `damping` | `gravity` | `air` | `radius` | ring |
|---|---|---|---|---|---|---|
| curtain, banner, flag | [0.25, 0.1] | 4.5 | 9.8 | 1.5 | a little over the depth of its pleats (0.035 for 2.5 cm) | one, `closed: false` |
| plastic strip door | [0.6, 0.4] | 3 | 9.8 | 1 | 0.02 | none |

- These replace the request's illustrative numbers. With those the cloth stood out like a board behind whoever had gone
  through, and took nearly nine seconds to hang still; with these it falls like fabric and takes about five.
- For your two settings: *weight* is `air` (more: lighter cloth, a breeze lifts it further), *looseness* is `stiffness`
  (0.8 stands out, 0.1 hangs limp). Leave `gravity` at 9.8 and `damping` at 4 to 5: with 2 a curtain swings for seven
  seconds, with 7 it creeps back in eight.
- Joints from the rail down, about 0.33 m each (6 for a door curtain of 2 m). Strips 0.12 to 0.25 m apart, each vertex
  weighted to the two strips it lies between. The rail is a mesh without joints.
- One curtain, one file: all chains of a file sleep and wake together.

**For whoever places them.** A scene has a light breeze unless it says otherwise, indoors too, and cloth in the wind never
sleeps: a wind zone with `strength` 0 and `gust` 0 over the house makes the air still.

**Beside what was asked.** Hands and feet push the cloth too, not only the body's capsule, or they came through it; a crate
or a cart pushes with its real corners; two people who pass each other in a sheet do not wring it round.

**WebGL 2.** The cloth swings and gives way there too, taking the bodies from the objects as you asked. But the engine
shows no model with bones on WebGL 2, characters neither, and did not before this: only `?skinBatching=off` shows them.

**Not in it.** Somebody who crouches is as tall for the cloth as when they stand. Copies of an instance set do not swing.
Two people pressed against each other can show through the cloth between them for a frame or a few. Everything was tried
in a browser with software graphics; no real graphics card yet.
