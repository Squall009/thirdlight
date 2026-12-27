# A first person shooter

**Goal:** a game played through a character's eyes with weapons in its hands:
what the **Shooter starter** template holds, how its parts work together, and
how to turn it into a game of your own.

See it first: make a project from the template and press **▶ play**, then
click into the Game view (that locks the mouse to it; Esc frees it). It is a
training course: steel targets, guns that fire at you, and at its end four
guards, machines in the shape of people, who fight together.

| Keys | Gamepad | |
|---|---|---|
| W A S D, mouse | sticks | walk, look |
| Left Shift, Space | left stick pressed, A | run, jump |
| Left button, right button | right trigger (half way), left trigger | fire, aim |
| R | X | reload |
| F | right stick pressed | strike with what is in the hands |
| 1 2 3, wheel | Y, or a swipe over a DualSense's touchpad | rifle, pistol, knife |
| C, Z | B, down | crouch, lie down (again: up) |
| Q, E | | lean by hand |
| right button, held behind cover | left trigger | over it or round it, and back |
| N | View | skip to the next part |
| Esc | Start | pause: go on, sound, the gamepad |

## The way through the course

| Part | What to do | What it shows |
|---|---|---|
| 1 The range | Knock five targets over; the gate opens | Aiming, a reticle that opens with your aim, recoil, spread |
| 2 Low and lower | Crouch under the wall, lie down for the crawl way | Stances, and that you stand up only where there is room |
| 3 The doorway | Stay behind the frame, hold aim | Leaning out; guns that see less of you the less you show |
| 4 Hand to hand | Strike the boards, then the dummy | Melee, things that break, loose pieces |
| 5 The yard | Ten things to put down from cover to cover; the second gate opens | All of it, against the clock |
| 6 The depot | Put the four guards down, then the marked square | Enemies that see, hear, take cover, come round your side and react when they are hit |

Whoever is shot down comes back at the last start passed; wounds heal after
a few seconds out of the fire. At the end the screen shows the time and how
many rounds hit; **Enter** begins again. **N** skips a part, as if everything
in it were down.

## What is the engine's and what is the game's

The engine gives what any first person game needs, as components with fields
in the Inspector:

- the player's stances, its speed in each and the way it faces: the
  **Player controller** ([the 3D character](../features/physics.md#the-3d-character));
- the eyes: a camera with the rig
  [First person](../features/scenes-and-cameras.md#a-first-person-view),
  which leans, stops at walls and takes a kick;
- the weapon in the hands: an object
  [held in the view](../features/scenes-and-cameras.md#an-object-held-in-the-view);
- health, effects, decals, sounds and the screen.

What makes it a shooter is in twelve scripts of the project, in the Project
window, yours to read and change:

| Script | On | Does |
|---|---|---|
| Weapon | Rifle, Pistol, Knife | Fires, reloads, aims, strikes, sways; opens the reticle; moves your body's hands |
| Arms | Arms | Which weapon is out; the mark of a hit |
| Cover | Cover | Finds cover near you and brings you over or round it |
| Surfaces | Surfaces | Sparks, dust, holes and sounds, by what was hit |
| Soldier | Player | Wounds and healing, back on your feet, steps; your body leans and looks where you do |
| Sentry | the head of a training gun | Sees you, takes a moment, fires bursts |
| Target | the plate of a target | Falls, gets up, lies in wait |
| Guard | Guard 1 to Guard 4 | Walks a round, notices you, fights with the others |
| Board, Dummy, Ammunition | those objects | Break; rock; refill |
| Course | Course | What to do where, the gates, time, result |

The library **Combat** holds what they share: how a bullet flies, what it
meets of a body, how much of the player can be seen from somewhere, who of a
group has its turn, and the names of the messages they send each other.

**A shot** is a ray from the eye through the middle of the view, off it by as
much as the aim is open. The streak and the light start at the muzzle, the
hole and the dust where the ray ends, and what was hit gets the message
`shot` with the damage as its value: a script on any object that listens for
it can be shot. A strike sends `blow` in the same way.

**On a gamepad** each weapon feels like itself: the script **Weapon** has the
fields **Pull** (how hard the trigger is) and **Shake** (a shot, a strike that
lands). On a DualSense the right trigger gives way half way, where the shot
breaks, hammers while the rifle fires, and is slack when the magazine is
empty. A wound shakes too. In a browser choose **Use the gamepad's triggers
and touchpad** in the pause once; how strong both are is set there as well
([what works where](../features/input.md#which-gamepad-does-what)).

**Your body** is the model of **Player**. In the first person only its shadow
is seen: it stands, crouches, crawls and leans with you, and holds the weapon
that is out. With any other camera it is what is seen. (The Scene view shows
the pistol and the knife at its belt; in the game each is in the hand while
it is out.) Its animator **Player** walks in the base layer; the layer
**Hands** over it carries, aims, reloads and strikes. The movements are the
asset *Movements with a weapon*, made for the bones of the starters'
character: another character on [bones of its own](animator.md) needs clips
of its own there.

## The guards

Nothing in the depot is laid out for them: no marks for cover, no routes for
the fight, no script of who does what when. What they know and can do comes
from three things of the engine, and the script **Guard** decides with it:

- **Senses** ([seeing and hearing](../features/senses.md)): they see ahead of
  them, less of you when you are crouched behind something, and it takes them
  a moment to be sure. They hear steps from 6 m, running from 18 m, crouched
  from 1.5 m, and a shot from 45 m; through a wall half as far.
- **Ways and places** ([finding a way](../features/navigation.md)): the level
  itself says where one can walk and which places are hidden from where you
  are. A guard asks for a few and takes the one that is soon reached and lies
  at the distance it likes.
- **Walker** ([walking](../features/walkers.md)): legs that go there, round
  each other and round you.

What a guard does, and what leads on to the next:

| It | Until |
|---|---|
| walks its round or stands at its post (green visor) | it hears a step or glimpses somebody |
| turns there and goes to look (amber) | it is sure, or finds nobody |
| is startled for a moment and calls out (red); the others know within a second | |
| fires where it stands while it looks for cover, then runs there | it is behind it |
| hides, on one knee where the cover is low; reloads | it is its turn: two of a group are out at a time |
| comes up or a step aside, fires a burst or two, and goes back; after two or three times it takes another place | you stay where you are for five seconds |
| goes round your side, one of the group at a time | it has you before it |
| comes to look for you when nobody has seen you for five seconds, two at a time | it finds you, or gives up and goes back |

A near miss makes them duck for longer, a hit makes them stagger, and one
with little health left falls back once. Who comes within two metres is
struck. One that knows of nobody goes down with a single strike from behind.
When you are down they let you go and return to their places.

## Make it yours

1. **Another target.** Drag the prefab **Target** or **Training gun** from the
   Project window into the scene. On its plate (or head) the script's
   **Group** says what it counts for: `range` and `yard` open the gates. The
   course counts by itself how many there are. **Wake** makes a target lie
   flat until you are that near, **Again** lets it get up.
2. **Another guard.** Drag the prefab **Guard** in and turn it the way it
   should face. A [patrol](../features/gameplay.md#gameplay-blocks) on it is its
   round. Those with the same **Group** help each other, and `guards` must be
   down before the finish counts. **Fire at once**, **Distance**, **Flanks**,
   **Hides** and the damage of a round make a group easier or harder; how far
   it sees and how fast it is sure are fields of its **Senses**. A guard
   finds its way and its cover in any level with a floor and colliders.
3. **Another feel.** Select **Rifle** in the Hierarchy. Rounds a minute,
   damage, magazine, how far the aim opens, how a shot kicks and climbs are
   fields of its script. Where it hangs in the view is the **Place** of *Held
   in the view* (at the hip) and the script's **Place at the eye** (aiming).
4. **Another weapon.** Duplicate **Pistol**, give it another model and
   **Slot** 4, raise **Slots** on **Arms** to 4, and add an action `weapon4`
   ([Input](input.md)). Duplicate **Pistol on the body** too, which your
   shadow holds, and name the copy in the new weapon's **On the body**. Its
   animator needs the movements by name: `Idle`,
   `Empty`, `Draw`, `Stow`, `Fire1` to `Fire3`, `FireLast`, `Reload`,
   `ReloadEmpty`, `Strike`; its events `magazineOut`, `magazineIn`, `bolt`
   and `lands` say when a magazine is in and when a strike lands.
5. **Another place to fight in.** Build with the kit's models (Project
   window, folder *shooter*) or your own. Cover needs no mark, for you or for
   the guards: anything with a collider wider than a person works. These
   heights fit the player as it is set:

   | To be | Make it |
   |---|---|
   | Hidden behind while crouched, fired over standing | 1.2 m high (the kit's orange edges) |
   | Hidden behind standing, leaned round | from 1.8 m |
   | Passed crouched only | an opening 1.36 m high |
   | Passed lying down only | an opening 0.78 m high |

6. **Another surface.** What a thing is made of is its tag: `metal`, `wood`,
   `soft`, or none for stone. Which effect, sounds and hole each has are
   fields of **Surfaces**.
7. **Another text.** A place in the course is a trigger with a signal
   (`at-yard`); the script **Course** has a line for each signal. Put a
   trigger where you need one and give it a line there.
8. **Another light.** Shadows are as clear as the sun is stronger than the
   sky: the **Intensity** of the light **Sun** against *sky lighting* in the
   Environment window ([sky and fog](environment.md)). *exposure* there makes
   all of it lighter or darker.

Sounds are fields too, under **Sounds** of each script. All of them, the
models and the pictures are made by scripts in the template's `tools/`
folder; nothing is from elsewhere, so the project may be used for anything.

## Through the API

```sh
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"projectId": "my-shooter", "name": "My shooter", "template": "starter-shooter"}' \
  http://127.0.0.1:8501/api/v1/admin/projects
```

A target is a copy of the prefab `target` (a training gun of `training-gun`)
with its script's values as overrides. Read the prefab first (`queryPrefabs`):
an override names the part of it that carries the script.

## Pitfalls

- **Nothing is hit, or the wrong thing.** Rays hit colliders, not pictures. A
  model without a collider lets bullets through; a box larger than what is
  seen stops them in the air.
- **A character is not hit by a ray.** `ctx.physics.raycast` passes characters
  with a controller. The library's `bodyOf` and `meets` say where the
  player's head, body and legs are in each stance and leaning, and whether a
  shot meets them; another character needs the same.
- **The finish does nothing.** A guard still stands: the number under the clock
  says how many. (**Last** on **Course** names the group that has to be down.)
- **A guard stays in the open.** It found no place within 30 m that is hidden
  from you and has you in view a step beside it or on its feet. Give it things
  to hide behind, 1.2 m high or from 1.8 m, with room to stand next to them.
- **A guard does not come out.** It waits for its turn (**Fire at once**), or
  another guard stands in its line of fire.
- **A weapon is seen twice or not at all.** Only the one whose **Slot** is out
  shows; two with the same slot come out together.
- **The shadow holds no weapon.** Two weapons name the same object in **On the
  body**: when one is put away it hides what the other holds.
- **A sound is missing in the export.** Name it in a sound field, not as text
  in the code: the build takes along what fields name.

Related: [cameras](cameras.md), [the animator](animator.md),
[seeing and hearing](../features/senses.md),
[effects](effects.md), [write a script and a shared library](scripts.md),
[game flow belongs to your game](../concepts/game-flow.md).
