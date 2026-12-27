# Characters that notice others (`senses`)

Give an object **Senses** and it notices who is there, as a person does: it
sees whoever comes into its view and is not behind anything, hears a shot
round the corner, and remembers for a while where it saw somebody last. A
guard, a dog, a shopkeeper, a camera on a wall. It takes a moment to be sure,
longer far off and in the corner of its eye, so somebody who dashes past an
opening may get away with it.

It notices, and that is all. What it does about it is up to your script, which
reads who was noticed, lost and heard, and sends it somewhere
([Walkers](walkers.md)). Ready-made ones who fight, or run away:
[Guards](../guides/guards.md), [Townspeople](../guides/townspeople.md).

Every call: [`ctx.senses`](../reference/script-api.md#ctx-senses) and its types
[`BehaviorSenses`](../reference/script-types-behavior-nav.md#script-type-behavior-senses).

## Put one into the level

**GameObject → Gameplay → Person who notices others** (it has a character body
and walks too), or **+ Add component → Senses** on what stands there already.
The presets (Person, On the lookout, Lost in thought, Wild animal, Camera) fill
in everything below.

- **Sees as far as** (25 m) and **Sees as wide as** (130°). The Scene view
  draws both, with handles to pull. It looks to where the object faces, or the
  model on it that turns to where it goes.
- **Notices after** (0.6 s): how long somebody halfway to the end of its sight
  has to be in view until it is sure of them.
- **Feels as near as** (1.2 m): this near it notices anybody at once, whichever
  way it looks, unless a wall is between them. Nobody stands right behind a
  guard for long.
- **Eyes**: where they are. Empty, as high as those of its
  [character body](physics.md#people-and-animals-you-bump-into); an object
  without one (a camera, a lamp) looks from its origin.
- **Hears** (1): a [noise](#noises) reaches it from so many times as far as it
  carries. A dog's ears take 2.5, 0 is deaf.
- **Remembers for** (20 s): how long it knows where somebody was after it saw
  or heard them last.
- **Looks out for players** (on), and **And for these tags**: the objects with
  one of these tags of the project too: other people, a wolf, a ball that rolls
  by.

## A guard who comes and looks

```ts
import type { BehaviorContext, HeardEventRecord, NoticeEventRecord } from '@thirdlight/runtime';

export default {
  onNotice(_s: unknown, e: NoticeEventRecord, ctx: BehaviorContext): void {
    if (e.type === 'noticed') ctx.walker?.stop(e.entity);
    if (e.type === 'lost') ctx.walker?.go(e.entity, e.at, 3.5);
    if (e.type === 'forgotten') ctx.patrol?.setActive(e.entity, true);
  },
  onHear(_s: unknown, e: HeardEventRecord, ctx: BehaviorContext): void {
    if (ctx.senses?.best(e.entity)?.seen !== true) ctx.walker?.go(e.entity, e.at, 2, 1);
  },
  step(_s: unknown, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent') return;
    const who = ctx.senses?.best(ctx.entityId) ?? null;
    ctx.walker?.face(ctx.entityId, who !== null && who.seen ? who.at : undefined);
  },
};
```

On an object with Senses, a [Walker](walkers.md) and a patrol: it stops and
turns to whoever it notices, runs to where they were when they are out of
sight, looks after a noise, and goes back to its round when it has forgotten
all about it.

`onNotice` and `onHear` are [callbacks](scripting.md#callbacks-on-a-script) of the
script on the object, above it, or that names it in an object property. They run
in the step after:

| `type` | When | What it says |
| --- | --- | --- |
| `noticed` | It is sure that it sees somebody | `other`: whom; `at`: where their feet are |
| `lost` | They have been out of sight for half a second | `at`: where they were then |
| `forgotten` | It has not seen or heard them for as long as it remembers | `at`: where they were last |
| `heard` | A noise reached it | `other`: who made it (or empty), `at`: where, `name`: what it was |

The half second is as long as one knows where somebody is who passes behind a
post or steps round a corner: `lost` names the place they went to, not the one
they left. `ctx.events` lists the same events, and they can play a
[sound](gameplay.md#scene-transitions-impulses-facing-camera-tracking-looks-and-event-sounds).

## Ask what it knows

`ctx.senses.best(id)` is whom it has on its mind most: the nearest of those it
sees, else whom it saw or heard last (null: nobody). `of(id, other)` is what it
knows of one other, `all(id)` of everybody. Each answers

- `other`, and `seen`: whether it sees them now;
- `sure`, from 0 to 1. At 1 it has noticed them. Less is a glimpse, or
  something it only heard: enough to turn that way, or to go and see;
- `at`: where their feet are, now or as far as it knows. `point`: what shows of
  them, the head of somebody behind a low wall. Aim there;
- `velocity` when it saw them last, `height`, and `share`: how much of them
  shows, from 0 to 1;
- `since`: how long ago it saw or heard them last (0: it sees them), and `by`:
  `sight`, `hearing` or `told`.

[Visual scripts](visual-scripts.md) have **On notice** and **On hear** under
Events, and the same calls under Senses: **Whom somebody has noticed**, **What somebody knows of another**, **Make a noise**, **Tell of
somebody**, **Forget somebody**, **Look at a point**, **Be as tall as**, **Be
easy to notice**.

## What it sees, and how soon

It looks at six points of a body, from the head to the knees: a player's as
their capsule is now, standing or crouched, a person's or an animal's as their
character body, any other object's as its collider. One that shows is enough.
How long it takes to be sure of them depends on three things, here for the
default settings:

| | 3 m away | 12 m away | 25 m away |
| --- | --- | --- | --- |
| Straight ahead, in full view | 0.15 s | 0.6 s | 2 s |
| Straight ahead, only the head shows | 0.35 s | 1.4 s | 5 s |
| At the edge of its view, in full view | 0.3 s | 1.1 s | 4 s |

A glimpse that was too short fades again. Whom it has noticed before, it is sure
of again at once, for as long as it remembers them.

**What hides somebody** is what holds a character: walls, crates, terrain,
blocks, voxels. Three things do not:

- a collider whose **Eyes** say **See through it**
  ([physics](physics.md#one-3d-backend-planes)): a pane of glass, a fence, a net;
- voxels that let light through (glass, water), and a voxel world's cells that
  nothing draws;
- people and animals (a crowd hides nobody), and what either of the two carries
  or sits in.

An object without a collider hides nobody either, whatever it looks like. For a
bush one can walk into, a script says how hard somebody is to see who stands in
it (`visible`, below).

**Somebody is hard to see.** A script says so, of any object:

- `ctx.senses.crouch(id, height)`: it is so tall just now, so a low wall is
  enough, and if it looks out itself it looks from lower down. Without a height
  it is as tall as its body again. A player's height is known by itself.
- `ctx.senses.visible(id, ease)`: it is noticed `ease` times as quickly. 0.3 in
  the dark or in the bushes, 3 with a torch in the hand, 0: nobody sees it.

**It turns its head.** `ctx.senses.look(id, point)` has it look at a point, up
to 75° to either side of where it faces, until it is told to look elsewhere;
without a point it looks ahead again. Its model does not turn its head by
itself: an animator's [look-at](animation.md) does.

## Noises

```ts
ctx.senses?.noise(muzzle, 60, 'shot', ctx.entityId);
```

A script makes them: a point, how many metres it carries, what it was and who
made it. Whoever has Senses and is near enough hears of it (`heard`). Behind
something solid it carries half as far. Footsteps carry 4 m, a run 10, a shout
25, a shot 60 or more.

Who heard somebody it looks out for knows where they were, though it is not
sure (`sure` 0.5). The next noise of the same name by the same one within a
quarter of a second counts as the first, so a burst of fire is one event.

## One tells the others

```ts
onNotice(_s: unknown, e: NoticeEventRecord, ctx: BehaviorContext): void {
  if (e.type === 'noticed') for (const mate of MATES) ctx.senses?.tell(mate, e.other);
},
```

`tell(id, other, at?, sure?)` has somebody know of somebody else: where they are
now, or at the point you name. There is no event: whoever tells also says what
they are to do. They notice them at once when they come to see them.
`forget(id, other?)` has them forget one, or everybody.

## Where to hide, and where to go

[`ctx.nav.findPlaces`](navigation.md#places-to-go-to) finds the spot behind the
nearest wall from which one still gets to see the other, one at their side, or
just some place to stroll to.

## Several players, saves, starting over

- With [several players](players.md) it looks out for each of them. `other` is
  the id of the one it means. [Online](playing-online.md) the server does the
  noticing, and everybody sees the same guard.
- A save's *objects' state* keeps whom everybody knows of, how sure they are,
  where that was and how long ago, and who was crouched or hard to see. Loaded,
  they are still after you.
- A run that starts over repeats itself: the same steps, the same guards, in the
  page and in the simulation worker. A recording plays back the same.
- Somebody who is switched off or left the game is not seen; whoever knew of
  them knows it until they forget.

## What it costs

Each looks about ten times a second, not all in the same step, and four times
less often when no player is near
([how near](physics.md#far-from-the-players) is a project setting). Who looks where casts one or two rays; all of them
together no more than 4,000 a second. Where this was measured (one core of a
small server) a hundred guards who look out for one player took a tenth of a
millisecond of a step; a hundred people who all look out for each other, 0.3.
The more there are the less often each has a turn, and no step does more than
its share. The Profiler shows **noticing** under Scripts.
