# Plan: climbing and parkour

**Status: BUILT and merged 2026-12-26** (pull requests 40 and 48; owner 2026-12-26: "a climbing/parkour system … ways to
mark ledges and other props in the scene as climbable … the controller to accurately react to them. Jump and grab a ledge
that is in front. Able to jump up a wall to grab a ledge above. Scale along walls, climbing, jumping over objects in the
scene."). How it is used: `manual/features/climbing.md`; a level made for it: `manual/guides/climbing.md`.

**Generic only.** The engine learns what may be held and the moves a body makes there. Stamina, a grip that breaks, a tool
that is needed, points and what a fall costs are a game's scripts, over the state and the calls of §5.

## 1. What was there

- One kinematic player controller in two profiles, free or on a plane, in the page and the worker alike. It pulls
  itself up onto a chest-high ledge it is pushed against (`ledgeClimb`, off by default), climbs in a box placed for it
  (`climbVolume`: a ladder, a net), slides down and jumps off walls.
- Nothing hangs, moves along an edge, climbs a wall without a box in front of it, or passes over an obstacle.
- The capsule's clearance test asked every collider of the world (a contact test each), so one ledge climb cost more
  the larger the level was.

## 2. What may be held: marks

A mark says up to three things: its **edges** can be grabbed, its **faces** can be climbed, it can be **vaulted**. It is
set in three places, all read by one rule (`climb-marks.ts`):

| Where | What it marks |
|---|---|
| `climbable` on an object | its own colliders and those of its children (a nearer mark wins); a structure's whole grid |
| `ledge` on an object | one line placed by hand, with its length and its way out of the wall: a sill in a mesh, a pipe, a rope, where the collider has no edge to find |
| `voxel.climb` on a voxel material | the cells of that material, in the ground and in structures |

The controller says for each of the three what it takes: **off**, **marked** (the default) or **any** geometry with a
fitting edge or face. An object marked with nothing is left out under "any" too. A game without a mark plays as before
and pays nothing: no probe is made.

The Scene view draws the edges that can be grabbed and the faces that can be climbed on marked objects.

## 3. How a hold is found: probes, not baked data

An edge is found where it is needed, by rays against the colliders the character meets anyway (`climb-probe.ts`): a face
within reach, the top just inside it, the exact edge where the two meet. So it is right for boxes, hulls, meshes,
cylinders and voxel cells, turned or sloped, for a world that is dug, and for things that move. Nothing is baked, stored,
streamed or invalidated. A side is 53° or steeper, a top at most 45° (the sides of a smooth voxel mound two cells high
are 54°), an edge runs at most 30° up or down.

Measured (4-core cloud machine, 120 steps a second, one character): hanging 13 rays a step at most, climbing a wall 17,
0.05–0.07 ms a step, the same with 2,000 blocks round it; in the air near nothing 34 rays, 0.03 ms; on the ground none
until jump is pressed, 2 while it pushes into a wall.

A move is only started when it can be finished: the capsule has room where it ends and on the way there
(physics port `room3d.ts`: the clearance test and a capsule cast, both through the broad phase). A bent way is cast in
stretches as straight as the way itself: a chord across a bend would touch the edge it goes round.

## 4. The moves

Each is planned when it starts, a position a step, and carried along by what is held (a lift, a train), so a recorded
run plays the same in the page, the worker and an export.

| Move | When |
|---|---|
| Grab and hang | in the air, a ledge at arm's reach in front, moving or pushing toward it |
| Along the ledge | sideways input; round outer and inner corners; stops where the hands would hold nothing |
| Up | a new push toward the wall, or jump: onto the top, when it has room there |
| Down | a new push away, or the let-go action |
| Leap | jump while pushing sideways or away, or up where there is no standing: to the next ledge in reach, or off the wall |
| Jump up a wall | jump at the foot of a wall with a ledge over it, up to `ledgeJump` |
| Climb a wall | pushing into a marked face: up, down and sideways over it, round corners, over its top, off at its foot |
| Vault | jump at an obstacle up to `vaultHeight`: over it when it is at most `vaultDepth` deep and there is room behind, else onto it. A jump pressed too early still passes over one too thin to stand on, which it meets in the air |

They sit in one class, `CharacterParkour` (`character-parkour.ts`), that both controller profiles ask once a step, before
swimming, climb volumes and their own motion: it answers with the step's move or with nothing. While the character swims
or holds a climb volume it takes hold of nothing.

A held push keeps the meaning it had when it was given, however the wall and the view turn under it: held to the right,
a character goes all the way round a tower. A push toward the wall or away from it counts when it is new, so a run and
jump at a ledge ends hanging from it.

## 5. What scripts and animation read

`characterState().parkour`: what it does, the object it holds or passes, how far a planned move is, and its way along the
wall. `ctx.character.letGo()` ends a hold. The player's animators are fed the same (`docs/manual/features/animation.md`),
and a state may take its time from a parameter, so a clip ends exactly when the move does.

How much of a climb up or a vault is done goes by where the body is over the edge, not by the steps: 0.85 of a climb up
is straight over it, a third and two thirds of a vault are over the near and the far edge. One clip then keeps its hands
on the edge at every height, depth and speed. The other moves count their steps.

Foundations used (`architecture/voxel-engine.md` §6): the physics port and its broad phase, the fixed step, the animator.
No new clock, window, budget or worker.

## 6. Progress

| Part | What | State |
|---|---|---|
| C1, C2 | Marks (object, ledge, voxel material) through model, commands, tools and editor; grab, hang, along, corners, up, down, leap; jump up a wall, climb walls, vault | merged 2026-12-26 (pull request 40): 66 tests of the moves in the page and the worker, on blocks, moving things, voxel ground and a turned building |
| C3 | Animator feeds, a state timed by a parameter, climbing clips for the starter character | merged 2026-12-26 (pull request 48): four parameters the engine sets (`parkour…`), an animator state's `timeParameter`, 14 clips made by a script that puts hands and feet on the edge or the wall |
| C4 | A playable course as a project template, its tests and pictures, the manual | merged 2026-12-26 (pull request 48): `templates/starter-climb`, played from its start to its end by a test in the page and the worker; every move looked at in the game from behind and from the side; `manual/guides/climbing.md` |
