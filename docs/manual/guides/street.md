# A street full of people

**Goal:** a place where a player can run into people, animals and things and
each of them reacts: who looks out steps aside, who does not staggers and
minds it, a guard stands firm, crates fall and barrels roll; and everybody's
steps are those of recorded people.

What can be bumped into, how weight decides who moves whom and every setting:
[People and animals you bump into](../features/physics.md#people-and-animals-you-bump-into)
and [Loose objects](../features/physics.md#loose-objects-crates-barrels-balls).
This page puts them together.

See it first: make a project from the **Street starter** template and press
**▶ play**. Walk with W A S D, look with the mouse, **Left Shift** runs, **E**
shoves whoever is in front of you, **B** lets the barrels at the far end go
and brings them back, **R** starts again. The screen says what you last ran
into and how fast.

## What to try

| Where | What to do | What it shows |
|---|---|---|
| Wall of crates, ahead on your left | Run through it | Crates that stack, fall and knock into who stands behind them |
| Down the middle of the road | Walk; then run | Walking you only move people aside; running they stagger and you stumble. They go on their way, round you and round each other |
| Somebody in a group | Shove them | They stagger back, some say what they think of it, and all are back in their place a few seconds later |
| Somebody in yellow | Run at them | They make room before you are there |
| The cow | Run into it, shove it | 600 kg hardly move |
| The guard in black, at the far gate | The same | Does not give way at all |
| The hens, right after the road opens into the square | Walk through them | They step aside in time |
| The ramp at the far end | Let the barrels go, from its foot or from the road | They roll through the crowd, and into you |

## Who is who

All people are one model with one animator. What each does when they are
walked into is their **Character body**, and the colour of their suit says it:

| | Set in the Character body | And besides |
|---|---|---|
| Red, on their way | | A **Patrol** along waypoints with *Loop*, and **Face movement** |
| Yellow, looks out | **Steps aside** 0.5 s | |
| Green, purple, brown | **After** 2.7 s for those who mind | Their animator's **Parameters**: `stands` says whether they talk (1), listen (2) or wait (3), `cross` who minds |
| Orange, a child | **Weight** 30 kg | The object's scale is 0.68, and their recorded steps are as much shorter |
| Black, the guard | **Gives way** off | |

Everybody has **Impact speed** 2.5 m/s and an **Impact sound**: slower than
that a touch is no bump, so walking through a crowd makes no noise and nobody
staggers. The animals are presets of the Character body (**Cow**, **Dog**,
**Chicken**) with an animator each.

## Make your own

1. **Somebody.** GameObject → Gameplay → **Bystander**, or give a model a
   Character body (**+ Add component** → Physics), pick a preset and press
   **Fit to model**. The Scene view draws the outline that is bumped into.
2. **What they do.** Standing about needs nothing more. For somebody on their
   way add a **Patrol** (*Waypoints*; the points are offsets from where they
   stand) and **Face movement** (*Face velocity*), as fast as the clips walk:
   1.65 m/s, or a fifth less. For many in one lane set
   *Loop* and give all of them the same points and speed, each its own start.
   Lanes a metre apart keep those who come out of the way of those who go.
   With a [Walker](../features/walkers.md) beside the patrol they find the way
   between the points by themselves, and round each other.
3. **How they show it.** Give them the animator below and tick **Random
   start**, so that a crowd does not breathe in step.
4. **Things.** Anything with a collider and a **Physics body** can be knocked
   about. Stand crates in a row a hair apart (2 cm) and exactly on each
   other. What should lie still at the edge of something until it is touched
   gets **Start asleep**, as the barrels over the ramp have it.
5. **Sound.** An **Impact sound** on each, and the speed from which it is
   heard.
6. **Kerbs and steps.** Pushed, they go up and down them, and so does a
   Walker. A patrol alone keeps the height of its waypoints: give it a way on
   one level.

## The animator

The starter's **Passer-by** has two states. Who goes somewhere or is thrown
off balance is matched, who stands about plays a clip of what they do there:

| State | Plays | Comes from | When |
|---|---|---|---|
| Stands about, the first | a blend tree over `stands`, with one clip at each number: talks, listens, waits, stands | On foot | `stands` above 0 and `speed` below 0.06, no sooner than 5 s after they set off or were touched |
| On foot | [motion matching](motion-matching.md) over 72 clips: 46 of people who walk, run, go sideways and stop, 25 of people who are pushed, a fall | Stands about | `stands` is 0, or `speed` above 0.12 |
| | | Any State | `bumped` |

A layer over the upper body, **Complaint**, lets those who mind say so. On
`bumped` it waits 0.9 s, until they have caught themselves, and then plays the
complaint once if `cross` is on and they stand by then; the legs under it go
on as they are.

`speed` and `bumped` arrive by themselves
([Animations](../features/physics.md#people-and-animals-you-bump-into));
`stands` and `cross` are parameters of this animator with a value on each
object.

**Nobody says how they stagger.** The matching state picks a recording that
goes as far and as fast as they are thrown, from the side the bump comes
from, and then the steps back. It has to stay for all of that: in *On foot*
until they are back in their place, which is what the 5 s are for. How long
they stand before they go back is **After** in the Character body: longer
than the stagger and the complaint for those who complain.

**Why not match everybody.** Near the player a matched person takes about
0.04 ms of each simulation step, many times what one who plays a clip takes
([both, near and far](../features/animation.md#far-from-the-players)). Of the
street's 70 people about 25 are matched at a time.

**With your own character** the starter's clips fit when its skeleton has the
same bone names (`Movement.glb` and `Pushes.glb`, which are recorded, and
`Street.glb`: set **clips for rig of** to your model, see
[animation-only files](../features/animation.md#animator-controllers)). The
five in `Street.glb` are made by a script,
`templates/starter-street/tools/build-clips.mts`. The recordings are from
three sets under CC BY licences (the template's `provenance.json`): a game
that keeps them keeps the credit in the corner of the screen, or gives it in
its own credits.

### With a state for each stagger

Clips made on the spot do it too, one for each of four directions. The people
in the **Motion starter** have that beside their matching state (press **M**
there), as a layer over the whole body that plays nothing until it is asked:

| State | Plays | Comes from | When |
|---|---|---|---|
| Stagger back | one clip, once | Any State | `bumped`, `bumpZ` below −0.7 |
| Stagger forward | one clip, once | Any State | `bumped`, `bumpZ` above 0.7 |
| Stagger right, Stagger left | one clip, once | Any State | `bumped`, `bumpX` above 0; `bumped` alone |

`bumpX` and `bumpZ` arrive by themselves too. Transitions are checked in
order, so the left one needs no condition of its own. The game moves the
object, so a foot that stands goes back past the body in the clip as fast as
the body is thrown, and the clip is as long as they need to come to a stop, a
second.

## The shove

Only the player needs a script, **Street**, with fields for the shove and the
barrels. Whoever may be shoved has the tag `movable`; a push is an impulse,
and their weight does the rest:

```ts
for (const id of ctx.tags.query(ctx.tags.mask('movable'))) {
  // … those within reach, in front …
  const push = Math.min(strength, (ctx.body.get(id)?.weight ?? 0) * topSpeed);
  const up = ctx.animator(id) === null ? 0.15 * push : 0;
  ctx.body.push(id, [ahead[0] * push, up, ahead[1] * push]);
}
```

300 kg·m/s send an adult off at 4 m/s and a cow at half a metre a second.
Without the second limit a hen of 2.5 kg would leave at 120. Things go up a
little, so that they do not scrape along the ground; people and animals (all
of them have an animator, no thing has) stay on it. What is pushed with
`ctx.body` always feels it, whatever its **Impact speed**.

The barrels are let go with `ctx.body.setVelocity` (a speed and the spin that
goes with it, so that they roll and do not slide) and put back with
`ctx.body.place`. Starting again loads the scene anew
(`ctx.scenes.reload`), which puts back everything that is not **Keep
loaded**.

## Pitfalls

- **They stagger at every touch.** Raise **Impact speed**: the trigger
  `bumped` comes with every bump at least that fast. **Balance** is another
  measure: how hard a bump must be to throw them back.
- **They walk back in the middle of the stagger.** **After** is shorter than
  they need to catch themselves.
- **They glide the last bit into their place.** The matching state is left
  while they still walk: give the transition out of it a later **exit time**.
- **They stand in each other.** Two who overlap when the game starts stay so
  until they have come apart. Place them at least twice their radius apart.
- **Somebody on patrol waits.** Another one stands in their lane, or they were
  pushed more than 1.5 m off it: the patrol waits for them. With a
  [Walker](../features/walkers.md) beside the patrol they go round whoever
  stands there, and on from where they were pushed to.
- **They float over the road or wade in the pavement.** Waypoints keep their
  height. A [Walker](../features/walkers.md) follows the floor, up and down
  kerbs; without one put the waypoints on one level, or use an *Edge to edge*
  patrol with a **Gravity** component.
- **Something big hides the player.** A follow camera looks past people,
  animals and loose objects, so that it stays calm in a crowd. Set **Follow
  camera** on the big one's collider to *Stops in front*.

Related: [the animator](animator.md), [scripts](scripts.md),
[audio](audio.md), [Physics](../features/physics.md).
