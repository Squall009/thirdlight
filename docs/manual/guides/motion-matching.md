# Motion matching

**Goal:** a character whose steps come from recorded motion: it starts,
stops, turns and changes pace as the recorded person did, and nobody draws
the transitions between those clips.

A **Motion matching** state of an [animator](animator.md) holds a set of
clips. Ten times a second, and at once when the player asks for something
else, it looks through every frame of them for the one that goes on best
from how the body is now (its feet, its hips, how they move) along the path
the character is about to take, and fades it in. The character controller
still moves the object, so the game plays the same; what the state chooses
is what the body does meanwhile.

See it first: make a project from the **Motion starter** template, press
**▶ play**, walk and run about, and press **M** to go to an ordinary blend
tree and back.

## The clips it needs

- **They go somewhere.** The recorded person walks across the floor and the
  bones with them. A clip made to be played on the spot ("in place", as most
  animation packs are) cannot be matched: the state then plays its first
  clip only, and the Animator and the game say so.
- **Every way the character can move is in them**: standing; walking and
  running straight on; starting from standing; stopping; turning left and
  right at each pace; turning round. What no clip holds, the state cannot
  show: it takes the nearest there is. The Motion starter does with 25 clips
  (96 seconds): walks, runs, starts, stops and turns.
- **They are as fast as the character.** Set the controller's walk and run
  speed to what the clips do (the Motion starter: 1.65 and 3.6 m/s; people
  walk and run more slowly than most game characters). The clips play up to a
  fifth slower or a quarter faster to keep up; past that the body trails the
  object by up to a quarter of its leg's length, and then its feet slide.
- **They are on the character's skeleton**: the same bone names. An
  animation file is set as **clips for rig of** the character
  ([animation-only files](../features/animation.md#animator-controllers)).
  Motion recorded on another skeleton is carried over first, in Blender or
  with a script: `templates/starter-motion/tools/build-motion.mts` does it
  for the BVH files of a motion library.
- **You may ship them.** Read the licence: some motion libraries are for
  research only. The Motion starter's come from the
  [Open Motion Project](https://accad.osu.edu/research/motion-lab/system-data)
  (CC BY 3.0: a game that ships them credits it, as the template's HUD does).

Walks, runs, starts, stops and turns are recorded or cut as separate clips
or as a few long takes; both work, a long take only holds more.

## In the editor

1. Import the file with the motion and set **clips for rig of** to the
   character's model.
2. In the **Animator** tab add a state: right-click → **Motion matching**
   (the base layer has it; an override layer does not).
3. In the Inspector press **Add all … clips of** the motion file, or add
   them one by one.
4. **Travel bone** and the **Left foot** and **Right foot** are found by
   themselves (the topmost bone that goes anywhere, and the feet by their
   names); pick them when they are not. **Fade** is how long a change of clip
   takes (0.2 s). **Standing feet hold their ground** keeps a foot that
   stands on its spot and bends the leg to reach it.
5. Jumps are not matched: add the parameter `grounded` (bool) and a state
   for the air, with transitions both ways as between any two states.
6. **Preview** shows it going straight ahead on the spot, as fast as the
   parameter `speed` (float) says; without one it walks.
7. Put the animator on the player's model and play.

## Through the API

A matching state in [`setAnimator`](../reference/ops-detail-r-w.md#op-setAnimator):

```json
{"id": "move", "name": "Move", "speed": 1, "loop": true,
 "motion": {"kind": "match",
  "clips": [{"assetId": "movement", "clip": "Walk", "duration": 4.4167},
            {"assetId": "movement", "clip": "Walk left 90", "duration": 5.0333}],
  "root": "root", "feet": ["foot_L", "foot_R"], "blend": 0.2, "plantFeet": true}}
```

`root`, `feet`, `blend` and `plantFeet` may be left out (found, found, 0.2,
true). The clips' names and lengths are the asset's `metrics.animations`;
`setAssetOptions {"assetId": "movement", "clipsFor": "<the character>"}` puts
the file on the character's skeleton. `tl_game_observe` with the object's
`entityId` lists the clips that play and their weights.

## Which to use

A **blend tree** is a few clips on one slider: it turns as sharply as the
controller does, clips made to be played on the spot will do, and it costs
next to nothing. Its feet slide in turns, starts and stops, because no clip
of it shows those. **Motion matching** shows them, at a price: the motion has
to be recorded or found, the body turns no faster than the person did (it
catches up with a player who spins round), and it takes more of the
processor: about 0.025 ms a character in each simulation step of 8.3 ms, some
eight times what a blend tree takes (20 and 100 characters, in the Motion
starter's yard). Use it for the player and the people near; give a crowd a
blend tree.

## Pitfalls

- **A very quick controller fights the recording.** High acceleration and
  turn speed ask for steps nobody took. The Motion starter's controller
  speeds up at 8 m/s², slows down at 10 and turns 360 degrees a second.
- **Steps and slopes**: a standing foot holds its place on the ground the
  character stands on; it is not set on each stair by itself.
- **`loop` does not matter** in a matching state, and an exit time counts
  seconds in the state.
- **Something no controller steers** (an object a script or a timeline
  moves) is matched by how it has been moving: it starts and stops a moment
  later than a player, who is known to be about to.
- **An exported game carries the clips twice**: in the model file it draws
  and as numbers the simulation looks through (the Motion starter: 1 MB and
  2 MB before compression).
- **A save** brings back the state, not the frame: the character goes on
  from standing or moving as it is.

Related: [Animation](../features/animation.md), [the animator](animator.md).
