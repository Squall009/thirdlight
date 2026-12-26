# Climbing and parkour

A player character grabs ledges and hangs from them, moves along them and
round corners, pulls itself up, jumps up a wall to a ledge over it, climbs
walls, and passes over obstacles. You say which things of a scene it may do
that with; where exactly their edges and sides are, the game finds from
their colliders. Every field:
[Climbable and Ledge](../reference/components-gameplay.md#component-climbable),
[Player controller](../reference/components-physics.md#component-controller)
(its Climbing and walls group). The rest of the character:
[The 3D character](physics.md#the-3d-character).

To try it, make a project from the **Climbing starter** template: a yard
with all of it, and a character that shows each move by
[motion matching](../guides/motion-matching.md).
[A level to climb](../guides/climbing.md) goes through it, with sizes that
work, and builds one of your own.

## Marking what can be climbed

A mark says up to three things: **Ledges** (the edges along the top can be
grabbed), **Walls** (the sides can be climbed) and **Vault** (a character
jumps over it where it is low enough). There are three ways to set one:

- **Climbable**, a component of any object (**+ Add component** → Gameplay).
  It marks the object's own colliders and those of every object under it, so
  one mark on a parent does a whole group; an object under it with a
  Climbable of its own follows its own. On a
  [structure](voxel/structures.md) it marks the whole building. New, it
  offers its ledges and is jumped over, and its walls are not climbed. Its
  presets: *Ledges and vaulting*, *Climbing wall* and *Never*.
- **Ledge** (GameObject → Gameplay → Ledge): one edge you place by hand,
  for what has no edge of its own to find, such as a sill carved in a model,
  a pipe or a rope. It runs along the object's X for its **Length** and is
  held from the side its front (+Z) looks to. It needs no collider and moves
  with its object, also on a lift.
- **A voxel material**: tick **climbable** in the material's Inspector
  (Voxel use section) and every cell of it is marked, in the ground and in
  structures: moss that can be climbed, a stone whose edges hold.

While gizmos are drawn, the Scene view shows what marked objects offer: a
line along every edge that can be grabbed, rungs on every side that can be
climbed, and a placed ledge with its front.

**What the character takes** is up to its controller, for each of the three
(**Grab ledges**, **Climb walls**, **Vault**): *What is marked climbable*
(the default), *Anything that fits*, or *Never*. With *Anything that fits* a
level needs no marks, and an object marked with all three off is left out. A
project with no mark plays exactly as before.

## What counts as an edge and a side

- A **side** is steeper than about 53°, a **top** is at most 45° steep (a
  roof counts), and an edge runs at most 30° up or down.
- The object needs a **collider**: a box, a cylinder, a convex hull, a
  triangle mesh, voxel ground (smooth or blocky) or a structure, turned any
  way. Its look is not read. A ball has no edge.
- There has to be **room**. A move starts only when the character's capsule
  fits where it ends and on the way there. So it does not pull itself up
  under a low ceiling: it stays hanging, or jumps as usual.
- Things may **move**: on a lift, a train or a swinging platform the
  character hangs on, and is carried along. So it is on a
  [loose object](physics.md#loose-objects-crates-barrels-balls) that slides or turns: push a
  crate to a wall, climb onto it, and reach the ledge above.
- A player character is never something to hold, and neither is anybody who
  can be [pushed aside](physics.md#people-and-animals-you-bump-into).

## The moves

Everything works with the move input and the jump button. It reads the same
in both movement profiles.

| Move | What to press |
|---|---|
| **Grab a ledge** | Jump or fall toward one: hands that come near it catch it. An edge at chest height is climbed straight onto. |
| **Go along it** | Left or right, at **Speed along a ledge**. It goes round outer and inner corners with the input held, and stops where the ledge ends. |
| **Pull up** | Toward the wall again, or jump. It takes the **Pull-up time**. |
| **Let go** | Away from the wall, or the **Let go action** (none is set by default). Where the wall under the ledge can be climbed, it climbs down onto it. |
| **Leap** | Jump with left or right: to the next ledge within **Leap** (2 m). Jump where there is no room to pull up: to the next ledge above. Jump while pushing away: off the wall. |
| **Jump up a wall** | Jump in front of a wall with a ledge at most **Jump up to a ledge** (3.5 m) over its feet. |
| **Climb a wall** | Push into it for a moment, or jump onto it. Then up, down and sideways at the **Climb speed**, round corners and over its top; down to the ground it stands again; jump leaps off. |
| **Vault** | Jump in front of an obstacle at most **Vault height** (1.2 m) high. It passes over one at most **Vault depth** (1.2 m) deep and keeps its speed; on a deeper one, or with nothing to land on for 3 m behind it, it ends up standing on top. |

A push toward the wall or away from it counts when it is new, so holding
forward through a jump leaves the character hanging. A push along a ledge or
a wall keeps its direction for as long as it is held, also when the wall
bends or the camera turns.

A jump looks for the lowest thing it can do: over a fence before onto a
crate before up to a ledge. Where nothing fits, it is an ordinary jump.

**On a plane** (a side view) the character stays on it: pushing toward the
wall, or up, pulls it up and climbs; down lets go or climbs down. A move
action that is left and right only names an up and down axis as the
controller's **Climb action**, which also works in free 3D.

**Reach** (0.25 m) is how far over its head its hands hold a ledge. A small
character with its own capsule reaches as far as its own hands do.

A character that [crouches or lies down](physics.md#the-3d-character) stands
up before it takes hold of anything. The key that crouches may be the **Let
go action** too: while it holds on, that key only lets go.

A ladder or a net that is not a wall is a
[climb volume](gameplay.md#gameplay-blocks). It comes first where both are.

## In scripts

`ctx.physics.characterState(id).parkour` is what the character does with its
hands, or null:
[`{move, object, progress, along, up}`](../reference/script-types-behavior-timeline-event.md#script-type-character-parkour-state).
`move` is `grab` (to an edge it just caught), `hang`, `corner`, `climbUp`,
`jumpUp`, `leap`, `wall` or `vault`; `object` what it holds; `progress` how
far the move is (0–1); `along` and `up` its speed to its right and up. While
it is not null, `climbing` is true and `grounded` is false.

`ctx.character.letGo(id)` makes it let go (visual scripts: **Let go of
ledge**). How long hands hold is a game's own rule:

```js
// Hands hold for ten seconds, then the character falls.
step(_state, ctx) {
  if (ctx.phase !== 'intent') return;
  if (ctx.physics.characterState()?.parkour) ctx.timers.after('tired', 10);
  else ctx.timers.cancel('tired');
  if (ctx.timers.fired('tired')) ctx.character.letGo();
}
```

A mark stays as it is while the game runs. A placed ledge, or a whole
object, is switched off and on:
`ctx.entity('sill-1').set('object', { active: false })`.

## Animating it

There are two ways. In a [motion matching](../guides/motion-matching.md) state
a clip says which move it is for, and the state picks and times it by itself:
no parameters, no transitions. Or draw a state for each move. The player's
animator gets four parameters for that by itself, when its controller defines
them:

| Parameter | What it is |
|---|---|
| `parkour` (int) | The move: 0 none, 1 grab, 2 hang, 3 corner, 4 climb up, 5 jump up, 6 leap, 7 wall, 8 vault |
| `parkourProgress` (float) | How far the move is, 0–1; 1 while it only holds on |
| `parkourAlong` (float) | Speed along the ledge or the wall, in m/s: to its right, negative to its left |
| `parkourUp` (float) | Speed up, in m/s: negative down |

Transitions with `parkour` equals a number choose the state. A state that
holds on is a blend tree over `parkourAlong` (along to the left, hanging, along
to the right) or `parkourUp`. A move with an end takes its
[time from](animation.md#animator-controllers) `parkourProgress`, so that the
clip is always where the body is, however high the ledge and however long
the move.

A **climb up** and a **vault** go by where the body is, not by the clock.
Draw their clips to this measure and hands and feet stay on the edge:

- **Climb up:** 0 is hanging from the edge, 0.85 is straight over it, 1 is
  standing on top. Onto something low the clip starts further on, where the
  body is as high under the edge as it is now.
- **Vault:** one third is over the near edge, two thirds over the far one.
  The clip starts 1.2 m before the edge, as high again when a body is not
  1.8 m tall.

## What it costs

Nothing is baked or stored, so ground that is dug and things that are built
in play are right at once. A character that hangs or climbs asks for up to
17 rays a step, in the air near nothing at most about 35, and on the ground
none, except while it pushes into a wall it could climb. The time a step
takes does not grow with the level.
