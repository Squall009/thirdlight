# Motion matching

**Goal:** a character whose steps come from recorded motion: it starts,
stops, turns and changes pace as the recorded person did, jumps and climbs,
catches itself when somebody pushes it, and nobody draws the transitions
between those clips.

A **Motion matching** state of an [animator](animator.md) holds a set of
clips. Ten times a second, and at once when the player asks for something
else, it looks through every frame of them for the one that goes on best
from how the body is now (its feet, its hips, how they move) along the path
the character is about to take, and fades it in. The character controller
still moves the object, so the game plays the same; what the state chooses
is what the body does meanwhile.

See it first: make a project from the **Motion starter** template, press
**▶ play**, run at the fence and jump, climb the terrace and the tower behind
it, walk through the people and shove somebody (**E**). **M** takes everybody
to the usual way, a state for each move, and back. The **Climbing starter**'s
player moves the same way, and so does everybody in the **Street starter** who
is on their way or run into.

## The clips it needs

- **They go somewhere.** The recorded person walks across the floor and the
  bones with them. A clip made to be played on the spot ("in place", as most
  animation packs are) cannot be matched: the state then plays its first
  clip only, and the Animator and the game say so.
- **Every way the character can move is in them**: standing; walking and
  running straight on; starting from standing; stopping; turning left and
  right at each pace; turning round. What no clip holds, the state cannot
  show: it takes the nearest there is. The Motion starter has 46 clips (two
  and a half minutes) for what it does on foot, sidesteps and jumps with them,
  25 of people who are pushed, and 31 for climbing and falling.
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
  for the BVH and C3D files of the sets named below.
- **You may ship them.** Read the licence: some motion libraries are for
  research only. The Motion starter's come from three that are not, each to be
  credited in a game that ships them (its `provenance.json` names them): the
  [Open Motion Project](https://accad.osu.edu/research/motion-lab/system-data)
  (CC BY 3.0), and for the jumps and the pushes the sets
  [17220516](https://zenodo.org/records/17220516) and
  [10512652](https://zenodo.org/records/10512652) on Zenodo (CC BY 4.0).
  We found no climbing that may be shipped: those clips are made by hand.

Walks, runs, starts, stops and turns are recorded or cut as separate clips
or as a few long takes; both work, a long take only holds more.

## Jumps, climbs and pushes

A clip can be **used for** something else than going about on foot. It then
plays only while the character does that, and what the character does is known
from its controller: no parameter and no transition is needed.

| Used for | While | Its clips |
|---|---|---|
| On foot | it goes about upright | as above; a jump in one of them is found by its feet and kept for the air |
| Crouched, Lying down | the controller's [stance](../features/physics.md) says so | as on foot, but low |
| Pushed off balance | somebody has thrown it off its stride, until it has caught itself | recorded pushes from every side, each with the standing after its last step |
| In the air | it jumps or falls | only what no clip on foot has: falling, looped, for a fall that lasts |
| Grab an edge | its hands go to an edge | from the air to the hang, about 0.2 s |
| Hang, move along | it hangs or goes along an edge | hanging, looped; along to the left and to the right, looped; how a body swings to rest |
| Round a corner | it goes round one | outer and inner corners, to the left and to the right |
| Climb up | it climbs onto something | from the hang to standing on top |
| Jump up to a hold, Leap to the next hold | it jumps to an edge over it, or from one to the next | up; to the left and to the right |
| Climb a wall | it holds on to a wall | still; up, down, to the sides and between |
| Vault | it goes over something | from the run-up to landing on the other side |

Which moves a character makes at all is up to its controller
([climbing and parkour](../features/climbing.md)) and to the people it meets
([people and animals you bump into](../features/physics.md#people-and-animals-you-bump-into)).
A move without a clip of its own is shown by what comes nearest: a corner by
going along, a grab by the hang, anything else in the air by a jump.

**How such a clip is made.** The bone that carries the clips goes where the
character's object goes in the game, seen from where it starts: 2 m up and
half a metre in for a climb up, half a metre to the left for going along. From
that the state knows a leap to the left from one up, and picks what goes the
way the move goes from the pose the body is in.

- **Hanging and climbing a wall:** hands stay on their holds, because these
  clips play exactly as fast as the object moves. In a hang the edge is 2.05 m
  over the travel bone and 0.33 m before it (for a body 1.8 m tall and 0.6 m
  thick).
- **Climb up and vault:** the clip is always where the body is under and over
  the edge, at any height: one clip for high edges and one for low ones are
  enough. The hands stay on the edge, as they lie on it in the clip.
- **Leaps, jumps up and corners** go evenly with the move.
- **A jump** is as far as the flight: a high one and a low one both land as
  the clip does.
- **A clip made in place** can be used for these too. It plays evenly with the
  move and tells nothing of the way it goes.

`templates/starter-climb/tools/moves.mts` makes the starters': hands and feet
are set on the edge frame by frame, and the limbs bent to reach.

## In the editor

1. Import the file with the motion and set **clips for rig of** to the
   character's model.
2. In the **Animator** tab add a state: right-click → **Motion matching**
   (the base layer has it; an override layer does not).
3. In the Inspector press **Add all … clips of** the motion file, or add
   them one by one. What a clip is **used for** is taken from its name (`Vault`,
   `Pull up`, `Hang`, `Shimmy left`, `Crouch walk`, `Stagger back`…): check it
   in the list and change it there. Below the list stands what a climbing
   character has no clip for yet.
4. **Travel bone** and the **Left foot** and **Right foot** are found by
   themselves (the topmost bone that goes anywhere, and the feet by their
   names); pick them when they are not. **Fade** is how long a change of clip
   takes (0.2 s). **Standing feet hold their ground** keeps a foot that
   stands on its spot and bends the leg to reach it.
5. States for jumps, staggers and climbing are not needed. To play a move your
   own way, leave its clips out of the set and add a state for it, with
   transitions on [what the controller tells](animator.md) (`grounded`,
   `parkour`, `bumped`) as between any two states.
6. **Preview** shows it going straight ahead on the spot, as fast as the
   parameter `speed` (float) says; without one it walks. With the parameters
   `parkour`, `parkourProgress`, `parkourAlong` and `parkourUp` the sliders show
   the moves with the hands too, with `stance` how low it is.
7. Put the animator on the player's model and play.

## Through the API

A matching state in [`setAnimator`](../reference/ops-detail-r-w.md#op-setAnimator):

```json
{"id": "move", "name": "Move", "speed": 1, "loop": true,
 "motion": {"kind": "match",
  "clips": [{"assetId": "movement", "clip": "Walk", "duration": 4.4167},
            {"assetId": "movement", "clip": "Walk left 90", "duration": 5.0333},
            {"assetId": "climbing", "clip": "Vault", "duration": 0.6, "use": "vault"}],
  "root": "root", "feet": ["foot_L", "foot_R"], "blend": 0.2, "plantFeet": true}}
```

`root`, `feet`, `blend` and `plantFeet` may be left out (found, found, 0.2,
true), and so may a clip's `use`: it is for going about on foot then. The
other values are `crouch`, `prone`, `pushed`, `air`, `grab`, `hang`, `corner`,
`climbUp`, `jumpUp`, `leap`, `wall` and `vault`. The clips' names and lengths are the asset's `metrics.animations`;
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
processor: 0.03 to 0.05 ms a character in each simulation step of 8.3 ms, many
times what a blend tree takes (20 and 100 characters near the player, with the
Motion starter's 102 clips;
[far away both take much less](../features/animation.md#far-from-the-players)).
Use it for the player and the people near; give a crowd a blend tree.

**Both in one animator.** Somebody who only stands about looks no better
matched. The [Street starter](street.md#the-animator)'s people play an
ordinary clip while they stand, and go to a matching state when they set off
or are run into. Of its 58 people 20 to 30 are matched at a time by day, and
the animators of all of them take less than half of what the street takes.

## Pitfalls

- **A very quick controller fights the recording.** High acceleration and
  turn speed ask for steps nobody took. The Motion starter's controller
  speeds up at 8 m/s², slows down at 10 and turns 360 degrees a second.
- **Steps and slopes**: a standing foot holds its place on the ground the
  character stands on; it is not set on each stair by itself.
- **Hands beside the edge.** The clip was made with the edge somewhere else:
  measure from its travel bone, as [above](#jumps-climbs-and-pushes).
- **A stagger that ends in mid-step** needs the standing after it in the same
  clip: until they stand still, only clips for being pushed are played.
- **`loop` does not matter** in a matching state, and an exit time counts
  seconds in the state.
- **Something no controller steers** (an object a script or a timeline
  moves) is matched by how it has been moving: it starts and stops a moment
  later than a player, who is known to be about to. Send people about with a
  [Walker](../features/walkers.md): where they want to go and where they will
  stop is known as well, and their feet slide about half as much.
- **An exported game carries the clips twice**: in the model file it draws
  and as numbers the simulation looks through (the Motion starter: 2 MB and
  4 MB before compression).
- **A save** brings back the state, not the frame: the character goes on
  from standing or moving as it is.

Related: [Animation](../features/animation.md), [the animator](animator.md).
