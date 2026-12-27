# Characters that find their way (`ctx.nav`)

A script asks for the way from one place to another and gets the corners to
walk to: through doors and gaps, up stairs and slopes, round crates, along
whatever stands in the level **now**. Nothing in a level is marked, painted
or baked for it. An object that is to walk there by itself needs no script for
that: give it a [Walker](walkers.md), and send it. Every call here: [`ctx.nav`](../reference/script-api.md#ctx-nav)
and its types [`BehaviorNav`](../reference/script-types-behavior-nav.md#script-type-behavior-nav).

Characters who use it, with their scripts to read: the packs
[Guards](../guides/guards.md) (places to hide, ways round the side) and
[Townspeople](../guides/townspeople.md).

## Ask, and read the answer some steps later

```ts
import type { BehaviorContext, NavPathAnswer } from '@thirdlight/runtime';

interface State {
  asked: number;
  way: NavPathAnswer | null;
}

export default {
  instantiate: (): State => ({ asked: 0, way: null }),
  step(s: State, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent' || ctx.nav === undefined) return;
    if (s.asked === 0) s.asked = ctx.nav.findPath([0, 0, 0], [12, 0, -8]);
    for (const way of ctx.nav.paths) if (way.path === s.asked) s.way = way;
  },
};
```

`findPath` returns the question's number at once. The answer stands in
`ctx.nav.paths` in one later step (that step only), with

- `status`: `found`; `partial` (one cannot get there: the way leads as near
  as one gets); `unreachable` (one cannot get any nearer, or does not stand
  on a floor);
- `points`: where the way turns, start to end, on the floor. Between two of
  them one walks straight;
- `length` in metres, and `reason` when something was amiss: `from` or `to`
  (no floor to stand on within 2 m of that end), `invalid` (a malformed point
  or option), `busy` (more than 512 questions waiting), `no_physics`.

A start or an end may be given anywhere from the floor up to about the
walker's middle: the floor under it is meant. An end that is inside something
is taken to be the nearest place beside it, up to 2 m away.

Two quick questions answer at once: `ctx.nav.nearest(point, within?)`, the
nearest place where one can stand, and `ctx.nav.straight(from, to)`, whether
nothing is in between. Both know only floors that were read before: the first
time somebody asks about a place they answer null and false, and a few steps
later they know. Both are nodes of [visual scripts](visual-scripts.md) too,
under Navigation; `findPath` is for code, as its answer is a list.

## Who walks

`findPath(from, to, {radius, height})` takes the walker's half width (0.15 to
1.5 m, default 0.3) and its height (0.3 to 8 m, default 1.8). It goes through
every gap twice its radius wide and through no narrower one, and under
whatever is higher than it. Steps of up to 0.3 m are walked up and down;
slopes up to the project's `max_slope_climb_deg` (Project Settings; at most
60°), or what a [block layer](gameplay.md) allows on itself.

The way keeps a hand's width more room to walls than the walker needs,
wherever there is that much, and is pulled straight. It is a few per cent
longer than the shortest one at most levels.

## Ground to keep away from

```ts
ctx.nav.findPath(me, target, { avoid: [{ at: guard, radius: 8, cost: 3 }] });
```

Up to eight rounds of ground that a way rather goes round: `cost` 3 means that
a metre through the middle counts as four, and less toward the rim. It is
still taken when there is no other way. This is how somebody comes up from
the side or from behind: ask for a way that avoids the ground the other one
looks at.

## Places to go to

```ts
import type { BehaviorContext } from '@thirdlight/runtime';

interface State {
  asked: number;
}

export default {
  instantiate: (): State => ({ asked: 0 }),
  step(s: State, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent' || ctx.nav === undefined) return;
    const me = ctx.entityId;
    const who = ctx.senses?.best(me) ?? null;
    if (s.asked === 0 && who !== null && who.seen) {
      const [x, y, z] = who.at;
      s.asked = ctx.nav.findPlaces(ctx.world.transform(me)!.position, {
        hiddenFrom: [[x, y + 0.93 * who.height, z]],
        low: 1.1,
        sees: [[x, y + 0.7 * who.height, z]],
        apart: [{ at: who.at, radius: 6 }],
      });
    }
    for (const found of ctx.nav.places) {
      if (found.search === s.asked && found.places.length > 0) ctx.walker?.go(me, found.places[0]!.at, 4);
    }
  },
};
```

`findPlaces(from, options)` looks for somewhere to go: here for cover, out of
sight of somebody's eyes for one who crouches there (1.1 m tall), from where
one sees them on getting up or after a step aside, and no nearer to them than
six metres. As with `findPath` the answer comes some steps later, once, in
`ctx.nav.places`: `places`, the nearest first, each with

- `at`, where one stands;
- `way`, about how many metres the way there is;
- `look`, where one stands to see what `sees` names: at the place, upright, or
  a step beside it (null when nothing was to be seen).

With nothing found the list is empty, and `reason` says so when nobody even
looked: `from` (no floor where one is), `invalid`, `busy`, `no_physics`.

| Option | What it asks for |
| --- | --- |
| `within` | No way there is longer (15 m; at most 50) |
| `count`, `gap` | So many places (1; at most 16), so far from each other (1.5 m) |
| `hiddenFrom` | Out of sight of all of these points, eight at most: the eyes one hides from |
| `low` | How tall one is while one hides: crouched, so that a low wall is enough (absent: standing) |
| `sees`, `eyes` | All of these points are seen from there, upright or after a step aside, by eyes this high (0.93 of the height) |
| `apart` | Not in one of these rounds, sixteen at most: where others stand or go, too near to somebody |
| `side` | Only on one side of a point: `{ of: them, toward: [their left], degrees: 90 }` is a place on their flank, behind them with a point behind them |
| `avoid` | Ground the ways there rather go round, as for `findPath` |
| `order` | `near`: the nearest first. `any`: by chance, for somebody who strolls about; each question gives others, and the same ones in every run |
| `radius`, `height` | Who goes there, as for `findPath` |

What one sees and what hides one is what [Senses](senses.md) go by: glass and
people hide nobody. Whoever hides has their head, shoulders and knees out of
sight. The rest is a wish, not a promise: by the time they are there the other
one may have walked round the corner, so ask again now and then.

## What is in the way, and what is not

What counts is what characters collide with, so an object is in the way
exactly when it has a **collider**: boxes and models with one, blocks, voxel
worlds, splines with a road or a wall, things scripts spawn. A picture without
a collider is walked through.

- A **door**, a lift or anything else that moves counts where it rests. It
  stops counting as soon as it has left its place, and counts again a quarter
  of a second after it came to rest. What keeps moving off again is looked at
  less and less often, down to every eight seconds.
- What **turns or trembles on the spot** (a fan, a camera that looks about)
  counts as the round it sweeps.
- **Loose bodies** (crates, barrels) count while they lie still.
- **People and animals** (a Character body) and player characters do not
  count: they are walked round where they are met, not planned round
  ([Walkers](walkers.md) do that by themselves).
- A **one-way** platform is a floor and blocks nobody.

## Voxel worlds have a path finder of their own

`ctx.nav` works in voxel worlds as well: it reads the colliders of the ground
that is loaded for collision, near the player, together with every prop and
house made of models that stands on it.
[`ctx.voxels.findPath`](voxel/scripting.md#paths-findpath-reach) walks over the
voxels themselves, as far as the world is loaded. It tells ground that is not
loaded yet from ground that is not there, lists every place within reach and
walks off ledges when told how deep; it knows no models, and takes every walker
to be half a metre wide. Take that one for journeys across a world, and
`ctx.nav` for everything near.

## What it costs

A game that asks nothing pays nothing. Otherwise the floors are read in
squares of 16 m, only where somebody asks, and again where something came to
stand or was taken away. All of it is done in counted pieces, about a fifth of
a millisecond a step while there is something to do and nothing when there is
not; with many questions waiting up to three times that. The first question in
a level is answered within about half a second, in a very crowded one within
two or three; later ones mostly within a few steps, and those for places
within some 15 to 30. The Profiler shows it as
**finding ways** under Scripts.

The work is counted, not timed. The same game gives the same answers in the
same steps on every machine, in the page and in the simulation worker, and in
a run that starts over.
