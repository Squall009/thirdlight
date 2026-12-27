# Characters that walk by themselves (`walker`)

Give an object a **Walker** and it goes where it is sent: a shopkeeper to the
counter, a guard to where the noise came from, a dog after the player. It
finds the way round walls, through doors and up stairs, keeps out of other
people's way, turns to where it goes and slows down for corners. A script
sends it, or a patrol on the same object. Nothing in the level is marked or
baked for it.

Every call: [`ctx.walker`](../reference/script-api.md#ctx-walker) and its types
[`BehaviorWalker`](../reference/script-types-behavior-nav.md#script-type-behavior-walker).
The ways themselves, for scripts that move their objects on their own, are
[`ctx.nav`](navigation.md). Whom it should run from or after, and where there is
cover, [Senses](senses.md) and [places to go to](navigation.md#places-to-go-to)
tell. Those who use all of it, ready to be put into a level, are two packs:
[people with a day of their own](../guides/townspeople.md) and
[guards who fight from cover](../guides/guards.md).

## Put one into the level

**GameObject → Gameplay → Person who walks**, or **+ Add component → Walker**
on what stands there already.

- **Speed** (1.4 m/s) is how fast it walks unless whoever sends it says
  otherwise. People walk at 1.4, jog at 3 and run at 5.
- **Acceleration** (5 m/s²): how quickly it is at its pace, stops, and changes
  direction. The higher, the closer it keeps to a corner at a run.
- **Turn speed** (360 °/s): how fast it turns to where it goes, or to what it
  is told to look at. A heavy animal takes 70.
- **Goes round others** (on). Off, it walks straight on, whoever is before it.

Its [character body](physics.md#people-and-animals-you-bump-into) says how wide
and tall it is, and so which gaps it fits through; without one it is taken for
an adult and nobody bumps into it. Something long (a cow, a horse) turns in a
round as wide as half its length, and needs that much room at a corner.

## Send it, and hear when it is there

```ts
import type { BehaviorContext, WalkEventRecord } from '@thirdlight/runtime';

const POINTS = [[6, 0, 2], [6, 0, -8], [-3, 0, 0]] as const;

export default {
  instantiate: () => ({ next: 0 }),
  onEnable(s: { next: number }, ctx: BehaviorContext): void {
    ctx.walker?.go(ctx.entityId, POINTS[s.next]!);
  },
  onWalk(s: { next: number }, e: WalkEventRecord, ctx: BehaviorContext): void {
    if (e.type !== 'arrived') return;
    s.next = (s.next + 1) % POINTS.length;
    ctx.walker?.go(e.entity, POINTS[s.next]!);
  },
};
```

`go(entity, to, speed?, within?)` is said once; the walker does the rest. `to`
is a point of the world, on the floor or up to two metres over it, so the
position of another character will do. `within` (0.1 m) is how near is near
enough. In the step after it got there `onWalk` runs with `arrived`, in the
script on the walker or above it, and in scripts that name it in an object
property ([callbacks](scripting.md#callbacks-on-a-script); `ctx.events` lists it
too). The
same events can play a [sound](gameplay.md#scene-transitions-impulses-facing-camera-tracking-looks-and-event-sounds).

- **Follow somebody**: call `go` every step with where they are now, and with
  how close to come: `ctx.walker.go(dog, player.position, 3, 1.2)`. It keeps to
  its way as long as that leads about there, walks along at their pace once it
  has caught up, and has arrived when they stand.
- **Send it elsewhere on the way**: just call `go` again. It walks on while it
  looks for the new way.
- **Stop**: `stop(entity)`.
- **Look at something**: `face(entity, point)`, walking or standing, until it is
  told to face something else; every step for something that moves. `face(entity)`
  without a point: where it goes, again. This is how somebody backs away from
  the player, or walks past and looks.
- **Ask**: `get(entity)` answers `{ status, speed, left, to }`. `status` is
  `idle`, `walking`, `arrived` or `blocked`; `left` the metres still to go along
  its way (null while that is being looked for).

All of them are nodes of [visual scripts](visual-scripts.md) too, under Walker:
**Walk to**, **Stop walking**, **Face a point**, **Walker state**, and **On walk**
under Events.

## A patrol that finds its way

A **Patrol** by waypoints on the same object sends the walker from point to
point. The lines between them may lead through walls now: it goes round. It
takes the height of the floor, whatever the waypoints say, waits at each as the
patrol says, and goes back to its round after a push.

`ctx.walker.go` takes it off its patrol, and
`ctx.patrol.setActive(entity, true)` gives it back, from where it is. A guard
does his round, goes and looks at a noise, and takes up his round again.

## What it does on the way

- **Walls, crates, furniture**: round them, a hand's width off where there is
  room. Steps of up to 0.3 m are walked up and down, slopes up to the
  project's steepest.
- **A door shuts before it, a crate falls in its way**: it looks for another
  way at once. When there is none it goes as near as it gets, waits, tries
  again after one second, then two, four, and then every eight.
- **Somebody comes toward it**: both go a little to the right in good time. The
  player is expected to do nothing, so it makes all the room.
- **People stand about**: it goes round the whole group when there is no room
  between them.
- **A door too narrow for two**: whoever comes first goes first, and those who
  go the same way with them. The others wait beside the door, not in it. After
  four seconds it is their turn.
- **Somebody stands where it wants to be**: it stops as near as it gets, and
  that counts as arrived. Twenty who are sent to one spot stand round it.
- **It gets nowhere**: after a second it minds others less and less, so a
  crowd comes loose again.
- **It is bumped into or thrown**: it staggers, and walks on from where that
  left it. In the air it does not walk.
- **It is on a deck or a lift that moves** (an object below it in the
  Hierarchy): it goes along with it. A deck is no known floor while it moves,
  so on it a walker goes straight to where it is sent.
- **A [timeline](timelines.md) moves it**: the timeline has it until it is over.

## When it does not get there

`onWalk` with `blocked` says so, once; `get` keeps saying it. It stands as near
as one gets and tries again by itself, so a script need not do anything. A
point no floor is under, up to two metres down, is no place to go to.

It walks, and that is all: it does not jump, climb or swim, and does not open
doors. A script does, when it comes to one. It does not step over an edge
either; send it to somewhere it can walk to.

## Ground it keeps away from

`avoid(entity, rounds)` names up to eight rounds of ground a walker rather goes
round, as for [`ctx.nav`](navigation.md#ground-to-keep-away-from), from its next
way on; an empty list takes them back. A guard who comes from the side avoids
the ground the player looks at.

## Its model

The object itself turns to where it goes. If the model below it has **Face
movement** ([gameplay](gameplay.md#scene-transitions-impulses-facing-camera-tracking-looks-and-event-sounds)),
the model turns and the object stays as it is. [Animators](animation.md) on it
and below it get `speed` from its character body, so a controller that blends
from standing to walking to running needs no script. One with
[motion matching](../guides/motion-matching.md) on it knows where it is about to
go, and steps into its turns.

## Saves, copies, starting over

A save's *objects' state* keeps where a walker stood, the way it faced and
where a script had sent it; loaded, it is on its way again. One who had gone
nowhere stands where it was put. Copies that a script spawns walk like the
original. A run that starts over repeats itself: the same steps, the same
crowd, in the page and in the simulation worker.

## What it goes with

It walks on what is solid (everything with a collider, terrain, voxels), so it
needs a level with 3D physics to have walls; without a physics world it walks
straight on. It cannot be a player, a mover, a loose object, something a socket
holds or a [networked object](online.md). With a collider of its own it needs a
character body as well.

## What it costs

One who stands costs nothing. A hundred who all walk at once took half a
millisecond of a step where this was measured (one core of a small server),
three hundred 1.6. Each looks round ten times a second, not all in the same
step, and the ways are found a counted piece a step
([what that costs](navigation.md#what-it-costs)), so sending fifty at once makes
no hitch. The Profiler shows **walking** under Characters.
