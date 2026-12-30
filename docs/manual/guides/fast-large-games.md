# What a game has to do to run fast

**Goal:** plan and write a game so that it holds its frame rate when the
level is large, a hundred characters are in it and walls fall down. The
engine does much by itself; this page is the part only the game can do.
How to measure, and what the engine aims for, is in
[Measure and budget performance](performance.md).

It comes from making one game fast: a first person shooter in a city that
breaks, first on one block, then on a map of 2 × 2 km with a hundred
characters. The numbers are that game's, most of them from a fast desktop PC
with a 120 Hz display. "Lab" marks one counted or timed without a graphics
card. Take the rules, and measure your own numbers.

## Where the time goes

Four things work side by side, and the slowest one decides:

- the **page's thread**, which prepares every picture;
- the **browser's graphics process**, which passes it on;
- the **graphics card**;
- the **simulation**: physics, animation, ways and all scripts, in fixed
  steps.

At 120 Hz each has 8.3 ms, at 60 Hz 16.7 ms. In that game it was nearly
always the page's thread, not the card, so what mattered was how many
separate things there were.

**The simulation can fall behind while the picture stays smooth.** Then the
game runs in slow motion: 80 steps a second in place of 120 felt wrong at a
fine frame rate. The [frame profiler](../features/profiler.md) shows the
simulation's thread beside the page's. As a goal, all scripts together stay
under a quarter of a step.

## Scripts

These were the largest gains a game could make by itself.

1. **No work over a whole area, building or list in one step.** Do a fixed
   number a step, nearest first, and go on in the next. A weather script that
   looked for roofs all round the player stopped the game for up to 148 ms;
   in slices the stops were gone. Loot put into every house at once, a search
   through a whole house for what still stands, and far shots took up to
   461 ms in one step (lab); spread out, the longest step was 14 ms.
   - Limit by **count**, not by time: a time limit gives another result on
     every machine, and the run is no longer the same twice.
   - Work ahead: prepare what lies round a player or a character a little a
     step, so it is there when they arrive.
   - Do not sort or build a long list again whenever the player moves. Sort
     the offsets round a point once and reuse them.
   - Ask only for what you need: a few cells, not the whole chunk they are in.
2. **Do nothing where nobody can notice.** The same weather script now rests
   while the player is high in the air.
3. **Who is far from every player thinks less.** A hundred characters were
   affordable because only those within about 130 m of a player (26 at most)
   see, aim and search for ways in full. The others follow coarse ways, and
   become full characters when somebody comes near.
4. **Share expensive questions out.** Rays, lines of sight, searches for cover
   and for ways: a few a step, each character in its turn.
5. **Make nothing new at every step that is kept for seconds.** Objects,
   arrays and closures made for each character at each step fill the memory of
   the simulation, and the browser then stops it to clean up: 84 to 191 ms, every
   20 to 45 seconds. Keep one array or object and write into it, and prefer
   flat arrays of numbers to an object for each thing.
6. **React to events** in place of asking every object at every step
   ([Callbacks on a script](../features/scripting.md#callbacks-on-a-script)).
7. **Write only what changed.** An object whose place, visibility or
   material a script writes at every step never comes to rest, and what does not
   rest is looked at again in every picture.
8. **Spread bursts.** A blast that breaks walls, throws bodies, plays sounds
   and starts effects in one step gives a match its longest steps. What nobody
   notices may follow over the next ones. In that game the pieces of a large
   house begin to fall up to a third of a second late.

Rules that decide the game can be tested without the engine when they are plain
functions in a library: play whole matches from fixed seeds in Node, note the
longest step, and prove that a faster version plays out the same.

## Objects and draws

A thing drawn by itself costs the page's thread a few thousandths of a
millisecond in every picture, and again in every shadow map it is in,
also when a wall hides it. A thousand of them are half a picture at 120 Hz.

1. **Mark Static what never moves**, so that it is merged with its neighbours
   and kept in the shadow maps.
2. **What does not come apart is one mesh.** A model's draws are its parts
   times its materials. Wrecked cars, delivered in up to ten parts, became
   one mesh each: 89 [instance sets](../features/instance-sets.md) became 26.
   A first person rifle went from 27 draws to 8 with its colours in the
   vertices in place of a material for each.
3. **What a character always wears belongs to its body**, not to a socket: an
   object on a socket is placed anew in every picture. Two armbands made part of
   the body saved 20 draws with ten characters in view (lab).
4. **See-through things are the dear ones.** More than half of the draws in a
   street were glass, fences, hair, strip doors and fires.
   - Leaves, nets and grids are **cut-out**, not transparent.
   - A transparent material that shows **both sides** can be drawn twice,
     the backs before the fronts. The engine joins small, still panes into
     one draw; a character's hair, whatever its material bends, and models of
     many triangles stay two. There, turn both sides off and put
     the back faces into the model, listed before the front ones.
5. **Repeats are sets, and a set covers a small area.** No wider than about
   256 m, so only those near the player are loaded.
6. **Large things that stand on the ground of a voxel world are stamped**, not
   objects with bodies: trees, rocks, wrecks, wagons. They get collision,
   shade and the way round them from their cells. 27,000 of them needed no object and no body. Place the
   whole list in one step from a file
   ([Large plants](../features/voxel/props-and-plants.md#large-plants-plantsmove-plantserase-plantsrestore-plantsadd)).
   They collide in whole cells of 0.5 m.
7. **Keep things that come and go.** A hundred parachutes made and destroyed
   within ten seconds are 200 moments of extra work for the simulation and the
   page. Hide and reuse them, or draw them as an effect.

Joining draws has an end: about 300 draws fewer brought that
game's page 1 to 2.6 ms a picture. [Hide it and measure](performance.md#build-it-cheap-from-the-start)
before you rebuild models.

## Effects and cloth

- **One effect with more particles is cheaper than two.** A fire's high and low
  flames were two systems and became one, whose particles pick what they are by chance.
- **Cut the empty rim off a particle's picture.** The card works on the whole
  square: smoke that filled two thirds of its cell had 44 % less area to draw
  once cut, and looked the same.
- **An effect's bounds fit what it shows**, its light's reach included.
- **Let hanging cloth come to rest.** The scene's breeze blows indoors too, so 74 of
  100 curtains moved for a whole match. A wind zone of strength 0 over each
  house let all indoor ones sleep
  ([Wind and rest](../features/animation.md#hanging-cloth)).
- **Limit the pieces of a blast**, let the small ones vanish soon and the rest
  come to rest.

## Textures and memory

- **Take pictures out of models** at import. **Extract model textures** does
  it for new models unless it is switched off, and older ones are listed by a
  [project setting](../features/assets.md#textures-inside-models-extraction-and-sharing).
  A picture inside a model never leaves the card. With 550 MB of them, the
  textures that do stream had too little room left and were kept small.
- **Large sets stream; small ones do not by themselves.** Streaming is on by default
  above 1024 px. With hundreds of smaller KTX2 textures switch it on for them too
  ([Texture streaming](../features/assets.md#texture-streaming)).
- Those two changes took a street from 656 to 463 MB of textures (lab).
- **As large as they are seen**: 4096 px only for what fills the screen. The more
  memory is held, the more often the browser stops to clean up.

## Loading and the first time

1. **Start in a small scene**, not in the level. A menu in a small room was up
   after 34 MB in place of 285 MB, and the level loads once something was
   chosen.
2. **The loading screen covers everything.** Behind a solid one the engine loads
   with all its time; behind one that is partly see-through it takes several
   times as long ([Game flow](../concepts/game-flow.md#the-tools)).
   Keep it up until `ctx.scenes.ready`.
3. **Put the player or the camera where play begins before you wait for
   ready.** The engine makes what is near the camera sharp first. A match that began
   in a plane waited for the middle of the map, which nobody saw: 14 of 33
   seconds (lab).
4. **Maps, grids and ways for computer players are worked out when the game is built**,
   or in slices while it loads, never in a match's first step: a
   whole map took 6.7 seconds in one step, with the loading screen standing still (lab).
   Keep what is the same in every match from one to the next.
5. **Start the slow parts together**: reading the scene, working out the match,
   filling the first screen. One after the other they add up. Time each part:
   when the scene is there, when it is ready, when the first picture shows.
6. **Everything is seen once before it matters.** The first time a kind of
   thing is drawn, its shader, shape and textures arrive: a first way down over the city
   ran at 43 to 51 frames a second, the second at 61 to 76. Keep a small scene
   with one of everything (what stands in the level *and* what scripts bring:
   characters, weapons, grenades, debris, every effect, a lamp of every kind),
   each as it is drawn later: alone and as many, with and without a decal on it. Load it
   behind the first loading screen, and keep it until the level is there. Make its
   list with a script, so that new models are not forgotten.
7. **Compile every shader in the start menu.** The scene of samples shows most of
   them, the engine's list has the rest: `ctx.app.compileShaders()` compiles it while
   the first screen counts, and a tool makes the list from the finished export. See
   [All shaders in the start menu](desktop-export.md#all-shaders-in-the-start-menu).
   Make the list again after new materials, models, effects or an engine update.
8. **A desktop game keeps its compiled shaders** for the next start; what the
   game has to do for that is in
   [The first start and later ones](desktop-export.md#the-first-start-and-later-ones).

## Light

- **A range on every lamp, shadows on few.** A shadowed lamp with something
  moving in its reach is drawn again and again; one in a still room rests.
- **No shadow from small moving things** (casings, chips, leaves).
- **Bake once the map stands.** With fixed times of day, bake the
  [far light](../features/lighting.md#the-far-light-of-voxel-worlds) and the
  [near light](../features/lighting.md#the-near-light-of-voxel-worlds) of a voxel world. The far light cost the card
  nothing that could be measured; the near light's gain is not measured yet.
  - Set lamps that nothing switches to **mixed**, so their bounce is baked. Leave those a
    script switches **realtime**.
  - A sun that turns all day finds no bake.
  - Bake after the last change of ground, buildings, sun, sky and voxel
    colours. A 2 × 2 km city takes hours.
  - Bakes are kept in the project's cache, which is not in git: export from
    the folder they were made in.

## A large map

- **Write a level made by a tool in one step from a file**
  ([Finished blocks from a file](../features/voxel/edits.md#finished-blocks-from-a-file-importvoxels)):
  685,000 boxes took 20 seconds, where thousands of single edits had taken a quarter of an hour.
- **Many block changes of one moment belong in one step.** All edits of a
  step lead to one rebuild. (This is the engine's side. Finding out *which*
  blocks change is the script's, and that is what to spread.)
- **Levels of detail on everything that can be seen from afar**, down to a few
  dozen triangles or a flat picture: on a large map most of the view is far.
- **Switch off what is too far to notice**: moving parts, sounds, effects.
- What lies past the world's edge is one coarse model, not more world.

## Keep it fast

- **Write the rules down as tests.** A test over the model files that fails when a
  new one has a see-through material with two sides, a wreck in parts or a weapon with
  one more material costs a second and catches every later delivery.
- **Measure the hardest mode on the largest map**, not an empty street.
- **Look at the longest pictures and the steps a second**, not only at the
  average: 60 frames a second with a stop of 150 ms every half minute feels
  broken.
- **Compare in turns** (old, new, new, old) with the same start, place and way. Two
  starts of one build were up to 11 frames a second apart, and a running fight
  hides a small gain: measure without opponents too.
- The first half minute after a start is always slower. Say when you measured.
