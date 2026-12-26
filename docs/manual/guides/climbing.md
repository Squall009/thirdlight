# A level to climb

**Goal:** a place a character climbs through (fences to jump over, edges to
hang from, a wall to climb) and a character that shows each move and goes
from one to the next as a body does.

What the moves are, how things are marked and every setting:
[Climbing and parkour](../features/climbing.md). This page builds a level
with them.

See it first: make a project from the **Climbing starter** template and
press **▶ play**. Walk with W A S D, look with the mouse, **Space** jumps,
**Left Shift** runs, **C** lets go. The colours say what a thing is for:
orange edges are held, green is climbed, yellow is jumped over.

## The way through the starter's yard

| Station | What to do | What it shows |
|---|---|---|
| Fence, low wall | Run at them, jump just before | A vault: over without stopping |
| Terrace, 2.6 m | Stand at its wall, jump; then forward | Up the wall to the edge, and up onto it |
| Gap to the landing | Run, jump off the edge; then forward | Too far for the feet: the hands catch the far edge |
| Tower | Jump at it; right, round two corners; **C** over the balcony | Along a ledge over a drop |
| Climbing wall | Push into it for a moment, then up | A wall, and over its top onto the roof |
| Two ledges on the high wall | From the roof run and jump across; right to the end; jump with right held; jump | Leaps from ledge to ledge, to the side and up |
| Lift, at the far end of the top | Ride it down; jump at its edge as it comes up again | Hanging from a thing that moves |
| Crate and lookout | Push the crate to the wall, jump onto it, jump at the wall | A ledge too high to reach from the floor |

## Sizes that work

For the character as it comes: 1.8 m tall, running at 4 m/s, every setting
of the controller left alone.

| To be | Make it |
|---|---|
| Jumped over | At most 1.2 m high and 1.2 m deep, with ground behind it at most 3 m lower |
| Climbed onto at once, with a jump at it | Up to 1.9 m high |
| Jumped up to and hung from | 1.9 to 3.5 m over the ground before it |
| Crossed on its feet | A gap of up to 3 m |
| Crossed with its hands | A gap of up to 4 m, or 3.5 m to an edge 1.3 m higher |
| Leapt to from another ledge | At most 2 m away, to the side or above |
| Held and never stood on | A ledge along a wall, 0.2 m deep |

The gaps are for a jump from the very edge; give a player half a metre less.
A character of another size or speed: change the **Climbing and walls**
settings of its [controller](../reference/components-physics.md#component-controller)
first, then measure with it in Play. The starter's is slower, since it walks
and runs as fast as the people whose steps it takes (1.65 and 3.6 m/s, with
jumps of 6 m/s): the gap in its yard is 2.6 m, and only its hands get over it.

## In the editor

1. Block the level out with boxes, models or
   [voxels](../features/voxel/index.md). What is held or climbed needs a
   collider, and hands go to the collider's edge, not to the look's: a model
   with a rounded rim wants a box a little inside it.
2. Mark it: select the object → **+ Add component** → Gameplay →
   **Climbable**. One on a parent does the whole group. *Ledges and
   vaulting* is what it starts with; *Climbing wall* is for a wall to climb.
   Untick **Vault** on what nobody should jump over, such as a platform.
3. Show the player what holds. The yard has an orange strip along each edge:
   a box under the block with no collider, there only to be seen.
4. Look at the Scene view: with gizmos on, every edge that holds has a line
   and every climbed side has rungs. A missing line is an edge the character
   will not find either.
5. Set the controller's **Let go action** (the yard has an action `letGo` on
   the C key and a gamepad's B), or leave it: pushing away from the wall
   lets go too.
6. Play it: **play here** in the toolbar puts the character on what is in
   the middle of the Scene view.

## The character's animations

The starter's animator, **Climber**, is one state, and that is all: a
[motion matching](motion-matching.md#jumps-climbs-and-pushes) one, which goes
from each move to the next from the pose the body is in. It has no
transitions and no parameters. What it shows is in its list of clips, each
**used for** something:

| Used for | The starter's clips |
|---|---|
| On foot | 46 recorded ones: walks, runs, starts, stops, turns, sidesteps and jumps (`Movement.glb`) |
| Grab an edge; Hang, move along | the catch; hanging, along to the left and the right, how the body swings to rest |
| Round a corner | outer and inner corners to both sides, along an edge and on a wall |
| Climb up; Jump up to a hold; Leap to the next hold | one; one; up, to the left and to the right |
| Climb a wall | holding on, and eight ways to go |
| Vault; In the air | one; a long fall |

The 30 for the hands are in `Climbing.glb`, made by a script,
`templates/starter-climb/tools/moves.mts`: hands and feet are put on the edge
or the wall frame by frame and the limbs bent to reach. The recordings are
from two sets under CC BY licences (the template's `provenance.json`): a game
that keeps them keeps the credit in the corner of the screen, or gives it in
its own credits.

**With your own character:** its skeleton needs the same bone names for these
clips to fit (set **clips for rig of** to your model on both files, see
[animation-only files](../features/animation.md#animator-controllers)).
Otherwise make your own to
[the measures a matched move goes by](motion-matching.md#jumps-climbs-and-pushes).

### With a state for each move

An ordinary animator shows the moves too, with clips made on the spot and
fewer of them. The **Motion starter** has one beside its matching state (press
**M** there): on foot, in the air, and a state for each move. Every
transition starts at **Any State** and asks for a value of `parkour`; a corner
(3) has none, so that the hands go on round it.

| State | Plays | When |
|---|---|---|
| On foot, In the air | a blend tree over `speed`; one clip | `parkour` is 0, by `grounded` |
| Hang | a blend tree over `parkourAlong`: left at −1, hanging at 0, right at 1 | 1 or 2 |
| Pull up, Jump up, Vault | one clip whose **Time** is `parkourProgress` | 4, 5, 8 |
| Leap | a blend tree over `parkourAlong` (left, up, right) whose **Time** is `parkourProgress` | 6 |
| Wall | a blend tree over `parkourUp`: down at −2, still at 0, up at 2 | 7 |
| Wall sideways | a blend tree over `parkourAlong`: left at −2, still at 0, right at 2 | 7, while it goes sideways only |

A tree's numbers are the speeds its clips were drawn at, in m/s, given as
each clip's speed as well: hands then stay on their holds when the character
is set faster or slower. Its 14 clips are in `Usual.glb`; draw your own to
[the measure a climb up and a vault go by](../features/climbing.md#animating-it).

## Pitfalls

- **It climbs up where it should hang.** An edge less than 1.5 m over the
  feet when it is caught is climbed onto at once. Raise it, or make the
  ledge too narrow to stand on.
- **It does not take hold.** Look for the line in the Scene view. With no
  line: no collider, no mark, a top steeper than 45°. With one: no room.
  The body hangs under the edge, a third of a metre from the wall, so a
  second shelf, a lamp or a pipe with a collider in that space keeps it off.
- **It ends up on top of what it should pass over.** That is deeper than
  1.2 m, the ground behind it is more than 3 m lower, or something stands
  where the character comes down, about 0.7 m behind it.
- **It holds on to things you meant as background.** The controller takes
  *Anything that fits*: set it to *What is marked climbable*, or mark the
  background with the preset *Never*.
- **It catches an edge it was meant to drop past.** Untick **Ledges** on that
  object; one inside a marked group gets a Climbable of its own for it.

Related: [Climbing and parkour](../features/climbing.md),
[the animator](animator.md), [motion matching](motion-matching.md),
[cameras](cameras.md).
