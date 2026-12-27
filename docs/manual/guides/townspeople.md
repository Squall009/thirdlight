# People with a day of their own

**Goal:** people who live in your level: they work, shop, sit in the sun, talk
to each other and go home at night, greet who comes by, and run when there is
a bang. In any project, by placing things and writing a line of text for each
person; no script of your own.

See it first: make a project from the **Street starter** and press **▶ play**.
**T** lets time pass to noon, evening, night and morning, **F** sets off a
firecracker. [What else to try there](street.md).

They are the pack **Townspeople**: prefabs, five scripts and what those share,
an animator with recorded steps, a few models and sounds. All of it becomes
your project's own, to change as you like.

## In the editor

1. **Add the pack.** In the project window choose **create ▾ → Townspeople:
   people with a day of their own (ready-made)**. Type `t:prefab` into the
   search there: its nine prefabs are what you drag into the Scene view.
2. **The day.** Drag in **Day of the town**; where it lies does not matter. It
   is the clock, and it knows who is where: one in each level, and the hour
   goes on from one level to the next. In the Inspector set the **Hour it
   begins** and the **Minutes a day takes** (12; at 0 the clock stands still).
3. **Something to do.** Drag in a **Bench**, a **Meeting point** (three stand
   there and talk), and two or three **Stroll points** some metres apart. An
   object faces where its blue arrow points, and whoever sits on a bench looks
   that way too.
4. **Where they live.** Drag a **Front door** to the wall of a house, facing
   out, and give it a name of its own. Behind it people are out of the game
   until they come out again, so the house needs no room: when it is solid,
   the open doorway is dark. A real room, or a niche a metre deep, looks
   better from close by, for then the door swings inwards.
5. **Who lives there.** Drag in a **Townsperson**, as many as you like. For
   each choose the door as **Home**, and change their **Day**:

   ```text
   7 talks | walks, 12 sits | talks, 14 walks | talks | sits, 21 home
   ```

6. **▶ play.** Whoever would be at home at that hour is behind their door, the
   others are at a place. Change a day, play again.

They walk on every floor that has a collider, voxel ground too, and find their
way round what stands on it ([how](../features/walkers.md)). Where you put
people in the editor is only for you to see them: when the game begins
everybody is where their day has them.

## A day is a line of text

The hour, then what they do from then on; a comma, and the next. `7:30` is
half past seven. Of several things with `|` between them they do now one, now
another (**Something else after** about 45 seconds). The last entry goes on
until the first one of the next morning.

| Word | They |
|---|---|
| `talks` | stand together at a meeting point; one talks, the others listen, by turns |
| `sits` | sit down on a bench, and talk when somebody sits beside them |
| `walks` | stroll from one stroll point to the next |
| `shops` | pick something at a counter; who keeps it hands it over |
| `looks`, `waits` | look into a window; stand and wait |
| `sweeps`, `lights` | sweep one dirty corner after the other; light one lamp after the other |
| `plays` | play tag round a place |
| `home` | go in at their **Home**, or at any front door when they have none |
| `work` | go to the place that is their **Work**, and do what one does there |

A word is no more than the name of a kind of place. They look for one of that
kind that is near, is open and has room; to talk, to sit and to play rather
one where somebody is already. When there is none they take a walk and then
try again.

Three have a day already: **Townsperson**; **Street sweeper** and
**Lamplighter**, who carry what they need.

## A place is an object with a few fields

Bench and meeting point are the same script, **Place in a town**, with other
values. For anything else drag in a **Meeting point** and change it:

| Field | Means |
|---|---|
| **What one does here** | The word in people's days |
| **Room for**, **Metres apart** | How many at a time (up to 8), and how close |
| **In a circle** | They look at each other. Off: they stand in a row and look ahead |
| **Metres in front of it**, **They look at it** | Where they stand as seen from the object, and that they turn round to it |
| **Open from**, **Open until** | Its hours |
| **Only with somebody at** | Another place: nobody shops at a stall whose keeper is away |

A few that work, all with *In a circle* off:

| | Stands | Values |
|---|---|---|
| Behind a counter | behind it, facing the customers | `works`, room for 1 |
| Before a counter | at its front, facing out | `shops`, room for 2, 0.9 m apart, 0.45 m in front, looks at it, only with somebody at *Behind the counter* |
| A shop window | on the wall, facing out | `looks`, room for 2, 0.95 m in front, looks at it, open 7 to 21 |
| A bus stop | where one waits, facing the road | `waits`, room for 3 |
| A dirty corner | on the ground | `sweeps`, room for 1 |

The keeper is a Townsperson with the first one as **Work** and the day
`7 work, 19 home`. When something stands where they should, or there is no
floor, the Console says so: *Nobody gets to spot 2 of …*.

**Doors** swing open to who knocks, one at a time, and stay open while
somebody stands in the way. In **House** name the model whose windows glow
while somebody is home and it is dark (its material needs a glow map). To use
a door of your own put its script, **Front door**, on an empty object in the
doorway and name the **Leaf**, which turns about its own origin, and an object
with a collider that **Keeps others out**.

**Lamps** burn from 21 o'clock (**Goes on by itself at**), or from 18 when
somebody whose day has `lights` in it comes by, and go out at 6.

## The light of the day

The clock moves the light only when you tell it how each hour looks. In the
[Environment window](environment.md) set up a night, choose **capture current
as preset** and name it `night`; do the same for `dawn` and `dusk`; then put
the scene back to a clear day. In **Looks** of the *Day of the town* write
which one is when:

```text
4:45 night, 6:15 dawn, 8:15 day, 16 day, 18:45 dusk, 20 dusk, 21:15 night
```

`day` is the scene as it is. Between two hours one goes over into the other,
so a look that should last has two: from 8:15 to 16 it is day. The Street
starter's three are there to copy.

**To let time pass**, add an action to the project ([Input](input.md)) and
name it in **Action that lets time pass**. It gets dark for a moment, and it
is the next of the hours in **To these hours**, with everybody where they are
by then.

## How they are with others

- **They greet** a player who comes by, though not everybody does and nobody
  all the time. A player who stops in front of them is told what they are
  doing. (**Greets** off: they keep to themselves.)
- **They mind being run into**: they stagger, say so, and look at whoever it
  was. The third time within a minute they call the guard, and keep out of
  that player's way for a while.
- **A guard** is a Townsperson with **Helps** on, a post (a place with
  `guards` or `waits`) as **Work**, and **Gives way** off in the Character
  body. A guard comes when somebody within 45 m calls, stands before whoever
  it was, pushes them back when they go on, and returns to the post.
- **They run from danger**: from noises with the names in **Fears** (`bang`,
  `shot` and `scream`), when they are nearer than **Runs from within**. They
  run home, or to where one cannot see it from, tell those who see them run,
  and come back once it has been quiet. Your script makes the noise:

  ```ts
  ctx.senses?.noise(ctx.world.worldTransform(ctx.entityId).position, 40, 'bang', ctx.entityId);
  ```

  Any weapon that already makes one ([noises](../features/senses.md#noises))
  works at once, the [shooter's](first-person-shooter.md) too.
- **What rolls at them** they step out of the way of, most of them, when they
  hear it: a script makes a noise for it with its id, as the street does for
  its barrels.
- What else hurts or pushes somebody tells them so with a message:
  `ctx.messages.send('town-hurts', whoDidIt, person)`.

What they say stands over their heads while a player is within 13 m. The lines
are a text file of the library **Town**: open `lines.json` in it and write
your own, in your language.

## The clock in your own scripts

```ts
import type { BehaviorContext } from '@thirdlight/runtime';

import { hourOf } from '@lib/town';

export default {
  step(_: unknown, ctx: BehaviorContext): void {
    const hour = hourOf(ctx); // 13.5 is half past one; null before the day begins
    ctx.entity(ctx.entityId)?.set('object', { visible: hour !== null && hour >= 9 && hour < 17 });
  },
};
```

The hour is the game counter `town_hour`, the day `town_day`: visual scripts
and the screen read them as they are, and a saved game keeps them. A script
that starts the level again calls `startsOver(ctx)` from the same library
first, so that the day begins again too.

## Something new to do

Say they should dance. Nothing in the scripts has to know:

1. A clip *Dance* made for the character's skeleton, in a file with
   **clips for rig of** set to *Person*
   ([animation-only files](../features/animation.md#animator-controllers)).
2. In the animator **Townsperson**, a state named `Dances` that plays it, and
   from it a transition to **On foot** when `speed` is greater than 0.12.
3. A meeting point with `dances`, and the word in somebody's day.

For something one has to get into and out of, as one sits down and gets up,
add states `Dances in` and `Dances out` that do not loop: the first goes on to
`Dances` when it is over, the second to **Stands**. What they say about it to
a player who stops in front of them goes into `lines.json` under *about*,
`dances`.

**Other people.** A colour: a material of your own for `mat_Character` in the
person's materials. A child: **Scale** 0.68, and **Weight** 30 in the
Character body. Another character: change the **Model**; the movements fit
when its bones have the same names (set **clips for rig of** to it in the
pack's three files with movements).

## Through the API

```sh
P=http://127.0.0.1:8501/api/v1/projects/my-game
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}' $P/packs/townspeople
```

(or `tl_content_upload` with `addPack: "townspeople"`). Then place copies with
[`instantiatePrefab`](../reference/ops-detail-a-r.md#op-instantiatePrefab), a
name and values of its own for each; the prefabs are `town-day`,
`town-person`, `town-sweeper`, `town-lamplighter`, `town-meeting`,
`town-stroll`, `town-bench`, `town-lamp` and `town-door`:

```json
{"op": "instantiatePrefab", "args": {
  "prefabId": "town-person", "sceneId": "scene-main", "name": "Baker",
  "transform": {"position": [3, 0.91, -2]},
  "overrides": [
    {"key": "day", "value": "5 work, 13 home, 16 walks | talks, 20 home"},
    {"key": "home", "value": "DOOR_ID"},
    {"key": "work", "value": "PLACE_ID"}
  ]}}
```

A person's origin is their middle, 0.91 m over the ground; everything else
stands on its own. Use the editor for where things stand, which is judged by
eye, and the API for many people at once.

## What it costs

People within 24 m of a player think ten times a second, those further away
twice, and those behind a door not at all. Only those on their feet are
expensive: their steps are [matched](motion-matching.md), about 0.04 ms of each
simulation step near a player, while those who stand or sit play a clip. The
whole street with its 58 people took 3.9 ms of a step when it was measured on
one core of a server, 1.6 times as much as when its people only patrolled and
stood about. On a slow machine take people away first.

## Pitfalls

- **Nobody moves.** There is no **Day of the town**, or no floor with a
  collider under them.
- **Somebody only walks about.** Every place of the kind their day names is
  taken, closed, or nobody gets to it (the Console says which). Add another.
- **They squeeze through those who talk.** A meeting point in the middle of a
  narrow way leaves no room to go round it: keep 1.3 m free beside it.
- **Nobody goes home.** The door faces into the house, where nobody gets to it
  (the Console says so): turn it round.
- **They live in the wrong house.** Without a **Home** they go to the nearest
  door.
- **It is night while you talk to somebody.** The clock runs as long as the
  game does; it stands while the game is [paused](game-flow.md).
- **The credit.** The steps are recordings under CC BY licences, and the Day
  shows the credit in a corner of the screen. A game that gives it in its own
  credits takes the line out of the UI document **Town**.

Related: [a street full of people](street.md), [walkers](../features/walkers.md),
[senses](../features/senses.md), [dialogue](dialogue.md).
