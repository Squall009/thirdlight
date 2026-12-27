# Enemies and allies who fight from cover

**Goal:** guards in your level who walk their rounds, look up at a noise, and
fight as a group once they have found the player: from behind whatever stands
there, by turns, and round your side when you stay put. And somebody who goes
along with the player and fights beside them. In any project, by placing them;
no script of your own, no marks for cover, no routes.

See it first: make a project from the **Shooter starter**, press **▶ play**
and press **N** three times. That is [its last
part](first-person-shooter.md), the depot with four of them.

They are the pack **Guards**: four prefabs, two scripts and what those share,
an animator with the movements, models and sounds. All of it becomes your
project's own, to change as you like.

## In the editor

From the **3D starter**, or in any project with a character:

1. **Add the pack.** In the project window choose **create ▾ → Guards: enemies
   and allies who fight from cover (ready-made)**. Type `t:prefab` into the
   search there: its prefabs are what you drag into the Scene view.
2. **Your player can be hurt.** Select **Player**, choose **+ Add component →
   Health** and set its **Maximum** to 100: a new Health has 3, and a bullet
   takes 7.
3. **Your player can shoot.** Drag **Gun for the player** in next to them. In
   the game it is in their hand. For the arms to hold it, choose the
   **Controller** *Somebody with a rifle* in the Player's **Animator**. (A
   game with weapons of its own leaves out this step:
   [below](#weapons-of-your-own).)
4. **Things to hide behind.** Whatever has a collider will do: 1.2 m high to
   kneel behind, from 1.8 m to stand behind, wider than a person, with room
   to step out beside it. The guards find them by themselves, the player's
   side of them too.
5. **Guards.** Drag in **Guard**, two or three of them, some 15 m from the
   player. Each looks where its blue arrow points. For one that walks a
   round choose **+ Add component → Patrol**, set its **Mode** to *Waypoints*
   and drag the points of its path in the Scene view (the small grey ones add
   a point).
6. **A friend.** Drag in **Ally** near the player.
7. **▶ play.** The left mouse button (right trigger) fires at what the
   pointer is on, **R** (X) reloads.

They walk on every floor that has a collider, voxel ground too. Nobody
notices anybody in the first second, so that the player sees where they are.

## What they do

| A guard | Until |
|---|---|
| walks its round or stands at its post (green visor) | it hears a step or glimpses somebody |
| turns there and goes to look (amber) | it is sure, or finds nobody |
| is startled for a moment and calls out (red); the others know within a second | |
| fires where it stands while it looks for cover, then runs there | it is behind it |
| hides, on one knee where the cover is low; reloads | it is its turn: two of a group are out at a time |
| comes up or a step aside, fires a burst or two, and goes back; after two or three times it takes another place | you stay where you are for five seconds |
| goes round your side, one of the group at a time | it has you before it |
| comes to look for you when nobody has seen you for five seconds, two at a time | it finds you, or gives up and goes back |

A near miss makes them duck for longer, a hit makes them stagger, and one with
little health left falls back once. Who comes within two metres is struck. One
that knows of nobody goes down with a single strike from behind. When whom
they were after is down they return to their places.

They see ahead of them, 34 m far, and less of you when you crouch behind
something. They hear a walking player from 6 m, a running one from 18 m, a
crouching one from 1.5 m and a shot from 45 m; through a wall half as far.

**An ally** goes where the player goes: with whoever is nearest at the start,
at their pace, on one knee when they crouch. It fights where the player is,
lets a fight be when they have gone on, and gets up again 12 seconds after it
went down. Its visor is blue.

**Behind it** are three things of the engine: its
[Senses](../features/senses.md) say whom it knows of,
[the level itself](../features/navigation.md) says which places are hidden
from them and how to get there, and its [Walker](../features/walkers.md)
brings it there. The script **Guard** decides with that: `mind.ts` has a
function for each line of the table above, which says what comes next, and
`body.ts` does it. To change how they fight, start there.

## The fields of a guard

Select one (or open the prefab: then it is for all of them).

| Field | Means |
|---|---|
| **Group** | Those of one group help each other and take turns. Give those in another room another name |
| **Wakes** | The signal it is switched on by, such as a trigger's. Empty: it is on from the start |
| **Goes with a player**, **As near as**, **Leaves a fight** | It is an ally: how near it stays, and how far away the player is when it lets a fight be |
| **Up again** | Seconds after which it gets up again; 0: it stays down |
| **Gone after** | Seconds after which it is gone; 0: it goes on lying there |
| **Fight** | How many **Fire at once**, the **Distance** they like, whether one **Flanks**, how fast they **Run**, how long one **Hides**, what a **Strike** takes |
| **Fire** | **Damage** and **Spread** of a bullet, rounds in a **Burst**, the **Pause** after it, the magazine |

How far one sees and how soon it is sure are fields of its
[Senses](../features/senses.md), what it takes to put it down is its
**Health**, and how fast it walks is its **Walker**.

**Easier:** *Fire at once* 1, *Flanks* off, *Damage* 4, *Notices after* 1.2 in
the Senses. **Harder:** *Fire at once* 3, *Hides* 0.8, *Spread* 0.8. More
guards make it harder than better ones do.

## What the level hears of them

A group sends two [signals](../features/gameplay.md#gameplay-blocks):
`guards-alarm` when one of them finds somebody, and `guards-down` when all of
them are down (its **Group** and the word). So:

- **A gate that opens when they are beaten:** a **Mover** on it, **once**,
  with **Start on signal** `guards-down`.
- **An alarm that sounds:** a visual script with *On signal* `guards-alarm`.
- **Guards who wait for the player:** a **Trigger** in the doorway that sends
  `at-yard`, and `at-yard` in each one's **Wakes**. Until then its visor is
  dark, and it neither sees nor is seen.

## Whom they are after

That is not in the script but in the **Senses**: a guard's *Looks out for
players* is on and *And for these tags* has `ally`; an ally's has players off
and `foe`. The prefabs carry those tags. So:

- **Two gangs who fight each other:** give each a tag and a **Group** of its
  own, and name the other's tag in its Senses.
- **A guard of the town** who protects its people from the player's enemies is
  an ally without *Goes with a player*.
- **Bystanders** they leave alone: they hold their fire while one stands in
  the way, and a bullet that hits one all the same does nothing. The gun for
  the player is not as careful. [Townspeople](townspeople.md) run from the
  shots.

## Weapons of your own

**Gun for the player** is there to try the guards with, and good enough for a
simple game: 25 a bullet, 30 rounds, health that comes back after four seconds
out of the fire, and another start for who has none left. Its fields change
all of that; **Heals** 0 and **Starts again** off leave the player's life to
your game. It also makes the player's steps heard.

A weapon of your game needs none of it. What takes a guard's **Health** hurts
it, and it knows who did it:

```ts
const hit = ctx.physics.raycast(eye, way, 80, { exclude: [me] });
if (hit !== null) ctx.health?.damage(hit.entityId, 20, me);
ctx.senses?.noise(eye, 45, 'shot', me); // they hear it, too; and a step: noise(feet, 6, 'step', me)
```

The library **guards** does more: `shoot` lets a bullet meet heads, arms and
legs where the body really is, pushes who is hit, makes those duck whom it
barely misses, and draws the streak; `strike` is a blow, a silent end for a
guard that knows of nobody.

```ts
import { marks, shoot, strike } from '@lib/guards';

const hit = shoot(ctx, { origin: eye, way, range: 80, damage: 20, muzzle, by: me });
if (hit !== null) marks(ctx, hit, 'guard-chip-1');
strike(ctx, eye, way, 1.8, 35, me);
```

Whatever is hit gets the message `shot` (or `blow`) with the damage as its
value, so a door or a lamp can answer to it as well.

## A look of your own

- **Another colour:** the material *Paint of a guard* (or *of an ally*).
- **A person instead of a machine:** open the prefab, clear **Visor** in the
  guard's fields, then delete **Vest** and **Helmet**; give the character a
  material of your own.
- **Another character:** change the **Model** of the prefab. The movements fit
  when its bones have the names of the starters' character (`hips`, `chest`,
  `head`, and with `_L` and `_R` `upperarm`, `lowerarm`, `hand`, `upperleg`,
  `lowerleg`, `foot`). For [other bones](animator.md) make clips of your own
  and put them into the animator's states.
- **Another rifle:** change the **Model** of *Rifle* in the prefab and set the
  guard's **Muzzle** to where its barrel ends.
- **What they say** is in their script, in `mind.ts`; **Words on the screen**
  turns it off. **Sounds** are fields.

## Several players

They are after every player, whoever they see. For a gun in each one's hand
drag the placed gun onto **Player** in the Hierarchy before you make the
prefab the others play as ([local co-op](co-op.md)): then each has a gun, a
health and a screen of their own. With a gamepad a shot goes at who is nearly
ahead (**Help with aiming**).

[Online](../features/playing-online.md) it is one fight for everybody: the
guards think on the server, each gun works on its player's machine. Nothing
has to be set for it.

## Through the API

```sh
P=http://127.0.0.1:8501/api/v1/projects/my-game
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}' $P/packs/guards
```

(or `tl_content_upload` with `addPack: "guards"`). Then place copies with
[`instantiatePrefab`](../reference/ops-detail-a-r.md#op-instantiatePrefab); the
prefabs are `guard`, `guard-ally` and `guard-gun` (and `guard-hole`, the mark
of a bullet):

```json
{"op": "instantiatePrefab", "args": {
  "prefabId": "guard", "sceneId": "scene-main", "name": "Guard at the gate",
  "transform": {"position": [0, 0.91, -17]},
  "overrides": [
    {"key": "group", "value": "gate"},
    {"key": "wakes", "value": "at-gate"}
  ]}}
```

A round is a component of the copy, in metres from where it stands:

```json
{"op": "setComponent", "args": {"entityId": "GUARD_ID", "component": "patrol",
  "value": {"mode": "waypoints", "waypoints": [[6, 0, 0], [6, 0, -5]], "speed": 1.35, "wait": 1.6}}}
```

A guard's origin is its middle, 0.91 m over the ground. The player's animator
is set with `{"controller": "guard-figure"}`.

## What it costs

Twelve of them took 1 to 1.5 ms of a simulation step when it was measured on
one core of a server, in a fight little more than at their posts, and those
who wait for their signal hardly less. Where a level has many, keep those of
other parts in [scenes](game-flow.md) of their own that come in when the
player gets there. How to see it: [performance](performance.md).

## Pitfalls

- **Nobody can hurt me, or one bullet kills me.** The player has no Health, or
  one with a Maximum of 3. The Console says which.
- **The gun lies on the ground.** Nobody nearby has a Character controller, or
  their model has no bone named `hand_R`: set the gun's **Bone** to the name
  of their hand. The Console says which.
- **They look the other way.** They see where the blue arrow points when the
  game begins.
- **One stays in the open.** It found no place within 30 m that is hidden from
  you and has you in view a step beside it, or on its feet. Give it things to
  hide behind.
- **One does not come out.** It waits for its turn (**Fire at once**), or
  another one stands in its line of fire.
- **The gate stays shut.** One of the **Group** still stands somewhere, or
  waits for its signal.
- **They run into a wall that is not there for the player.** Bullets and ways
  go by colliders, not by what is seen.
- **My player walks like a soldier.** The animator *Somebody with a rifle* is
  made for this gun. To keep your own movements leave the Player's controller
  as it was: the gun is in the hand and fires all the same, the arms do not
  come up for it.

Related: [a first person shooter](first-person-shooter.md),
[people with a day of their own](townspeople.md),
[senses](../features/senses.md), [finding a way and
cover](../features/navigation.md), [walkers](../features/walkers.md).
