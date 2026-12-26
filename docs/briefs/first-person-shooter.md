# A first-person shooter sample

Owner, 2026-12-26: "consider a first person shooter sample with weapons, targeting reticle, leaning, cover, crouching,
prone, melee", split into as many pull requests as it takes.

The engine stays free of a genre. What a first-person game needs from it is general (stances, a camera at a
character's eyes, an object held in the view, templates that bring scripts); what makes it a shooter (weapons, ammunition, spread,
the reticle, enemies, melee, scores) is the sample's own, in scripts a user can read and change.

## What was missing

| Need | Before | Now |
|---|---|---|
| Crouching, lying down | one capsule for a character's whole life | stances on the player controller (part 1) |
| A camera at the eyes, mouse look, leaning, recoil | rigs that look at a target from outside; mouse input in shares of the window, so its speed changed with the window | a first-person rig (part 2) |
| Even walking | one to three steps of a hundred on flat ground came out short, the height wavered by millimetres (a ramp by a centimetre), and along a wall it jumped by up to 15 mm: a camera at the eyes shows all of it | a walk over a floor or a ramp keeps its pace and its height, and its distance from a wall (part 2) |
| The weapon in the hands | an object can hang on another object's bone, never on the view | an object held in the view, with its own field of view, never cutting into a wall, placed by eye in the Scene view (part 3) |
| A template that is a game | templates bring models, textures and worlds; no scripts, no sounds | templates bring scripts (with motion matching, 2026-12-26) and sounds (part 4) |
| Shots, ricochet marks, sparks, hit points, sounds, a HUD | all there: rays, `ctx.health`, decals, effects, audio, UI documents | used by the sample's scripts (part 5) |

## Parts, one pull request each

1. **Stances.** Crouch and prone on the player controller: lower with the feet in place, slower, up again only where
   there is room; held or switched; for scripts and animators too. Both controller profiles.
2. **The first-person camera.** A virtual-camera rig at the character's eyes: they follow its stance; looks with the
   mouse or a stick at a speed in degrees that does not depend on the window; leans out sideways and stops at walls;
   takes a kick from a script (recoil). The controller can face where the view looks (strafing). The short steps go.
3. **Held in the view.** An object placed by the camera the frame is drawn with, so it never lags behind; drawn with a
   field of view of its own and close to the eye in depth, so it does not cut into walls; lit as at arm's length where
   its front reaches into one.
4. **Templates with sounds.** A template's scripts arrive as readable sources, already trusted (the engine ships them),
   and publish like the user's own; its sounds beside them.
5. **The sample**, the template **Shooter starter**: a training course (range, low opening and crawl way, a doorway to
   lean round, boards to break, a yard with cover), steel targets and guns that fire back; a rifle and a pistol with
   their own spread, recoil and magazines, a knife; a reticle that opens with the spread and marks a hit; a HUD, a
   result; sounds, models and effects made by script, nothing downloaded. With its manual page and its test: a player
   that sees and presses goes through it from the start to the end, in the page and in the worker.
6. **The player's own body**, which the first person sees by its shadow: it crouches, crawls, leans, looks where the
   player looks, aims, reloads, strikes, and holds the weapon that is out. And a sun strong enough for that shadow to
   be seen: the sky had lit the course several times as much as the sun did.

Guards that use cover come with the work on characters that decide for themselves (owner, 2026-12-26), not here.

## Choices

- **The capsule changes, not the scale.** A crouched character is a lower capsule at the same origin: nothing under
  it moves, its object stays where it is, and everything that tests the character (triggers, hitboxes, cover) tests
  what is there.
- **Off by default.** A controller without the fields behaves exactly as before, so no game changes.
- **Leaning is the camera's.** The body stays behind the corner; the eyes and the shot go out. What a lean exposes is
  the game's rule (the sample moves the hit area with it).
- **The mouse counts in pixels.** A turn is so many degrees for so many pixels, at any frame rate, window or field of
  view (zoomed in it turns less, by as much as the picture is enlarged). While the cursor is locked the pixels are the
  mouse's own, without the system's acceleration, where the browser gives them.
- **The body is there, not drawn.** A view inside its character leaves the character out and keeps its shadow; another
  camera, a cutscene or another player still sees it.
- **Hitscan in the sample's scripts.** Bullets as rays need nothing new. Slow projectiles are copies the pool already
  makes.
- **Cover is found, not marked.** Rays from the eyes tell whether something wide enough stands close ahead and whether
  the way over it or round it is free. Whoever builds a level places walls and crates and is done.
- **Guns, not people, in the sample.** They show sight, bursts, hit zones and being shot at without a character that
  needs a behaviour of its own.
- **The body moves by clips, one set for all weapons.** They are computed from where the hands hold the weapon, as the
  climbing ones are from where they hold the ledge. A lean is a blend between three of them; how far up and down the
  view looks goes on top of any of them (the animator's look-at).
- **No light baked into the template.** It would be wrong with the first thing moved; at medium and high the scene
  lights itself.

## Not verified

Looked at in pictures from a software renderer at low, medium and high. Nobody has played it on a real screen yet: how
it feels (mouse speed, recoil, how hard the guns are), how it sounds, and what it costs a real graphics card are open.
