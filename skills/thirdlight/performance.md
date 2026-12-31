# Keeping a Thirdlight game fast

The reasons and numbers are in `guides/fast-large-games` (what one large game
had to change, and what each change brought: read it before you plan a level
or write a script that runs every step) and `guides/performance` (budgets and
measuring). This file says what to do.

## While you plan

- Name the slowest machine and the frame rate with the owner: 60 Hz leaves
  16.7 ms a frame, 120 Hz 8.3 ms. The page, the graphics card and the
  simulation each have that long, and the slowest decides. Usually it is the
  page, so the number of separate things matters most.
- Level geometry is a voxel world. Repeated things are instance sets,
  scatter or stamped props. Only what is used, scripted or moves is an
  object (`guides/which-tool`).
- Plan the shared materials of an area before its props ([assets.md](assets.md)).
- Plan three scenes: a small start scene with the menu, a scene of samples
  (below), and the level. The level loads only once the player chose it.
- Fixed times of day can be baked; a sun that turns all day cannot. Decide
  before the lamps are placed (`guides/lighting`).

## While you write scripts

- **Never work over a whole area, building or list in one step.** Do a fixed
  number a step, nearest first, and go on in the next. Limit by count, never
  by the clock: runs would stop agreeing.
- **Prepare ahead**: work out what lies round a player a little a step,
  before they get there. Do not rebuild or sort a long list whenever they move.
- **Characters far from every player think less**: coarse ways, no rays, no
  searches for cover. They become full ones when somebody comes near.
- Share rays, lines of sight and way searches out over the steps.
- **Make no new objects, arrays or closures each step** that are kept for
  seconds: the browser stops the simulation to clean them up. Reuse one.
- React to events; do not search all objects every step. Write a value only
  when it changed: what is written every step never rests.
- Spread a blast's follow-ups (what falls, rubble, sounds) over some steps.
- Hide and reuse what comes and goes often; do not spawn and destroy it.
- Keep the game's rules plain functions in a library, so a whole match runs in
  Node from a fixed seed: note its longest step there.

## While you build

- Mark what never moves **Static**.
- Many equal objects draw together only while they stay equal: the same
  model, material and shadow flags. A tint, a fade or a parameter of its
  own takes an object out of its group.
- What does not come apart is one mesh with few materials. What a character
  always wears is part of its body, not an object on a socket.
- Prefer cut-out to transparent. On characters, on what bends and on large
  models, a transparent material showing both sides is drawn twice: put the
  back faces into the model instead.
- Keep large see-through layers few, and cut the empty rim off particle
  pictures. One effect with more particles beats two effects.
- Hanging cloth indoors needs still air (a wind zone of strength 0), or it
  never rests (`features/animation#hanging-cloth`).
- Instance sets stay within about 256 m, so far ones are not loaded.
- Trees, rocks and wrecks on a voxel world are stamped, all in one step from
  a file (`features/voxel/props-and-plants`). A level made by a tool goes in
  from one file too (`features/voxel/edits`).
- Levels of detail on everything seen from afar. Switch off effects, sounds
  and moving parts too far away to notice.
- A `fadeDistance` on every projected decal of a level (25 m for a crack, 70 to
  100 m for a road marking): only those near enough to be seen cost anything
  then, and thousands are fine. One without it counts from everywhere
  (`features/decals#projected-decals`, "What it costs").
- Put a range on every light and shadows on few; none from small moving things.
  Lamps nothing switches are mixed, so a bake holds their bounce.
- Bake far and near light last, when the map stands, and export from the same
  folder: bakes are not in git
  (`features/lighting#the-far-light-of-voxel-worlds`).

## Loading and the first time

- **Everything is seen once before it matters.** The scene of samples holds
  one of everything the level shows **and** scripts spawn (characters,
  weapons, grenades, debris, effects, each kind of lamp), alone and as many,
  with and without a decal. Load it behind the first loading screen, keep it until
  the level is in, and fill it by a script, so new models are not forgotten.
- **Every shader is compiled in the start menu**: call `ctx.app.compileShaders()` in
  the first scene and wait until `ctx.stats` says `shaders.ready`. The editor's server keeps
  the export's list by itself in the background; where none runs, make it with
  `tools/shader-list.mjs` after new materials, models, effects or an engine update
  (`guides/desktop-export`, "All shaders in the start menu").
- The loading screen is solid and covers the whole view (loading is several
  times slower behind a see-through one), and stays until `ctx.scenes` `ready`
  says so (`concepts/game-flow`).
- Put the player or the camera where play begins **before** waiting for
  ready, or the game waits for a place nobody sees.
- Maps, grids and ways for computer players are worked out when the game is
  built, or in slices while it loads, never in a match's first step.
- Start the slow parts of a load together, and time each one.
- How a desktop build keeps its shaders for the next start:
  `guides/desktop-export`.

## When something is slow

1. **Measure Play or the export** on real hardware, at the display's cap, in
   the hardest mode on the largest map. The Scene view and the headless
   editor say little about speed.
2. **Which side?** Page, graphics card and simulation are separate numbers
   (`features/profiler`). Fewer draws do not help a slow GPU; smaller shadows
   do not help a slow CPU. A smooth picture in slow motion is the simulation:
   look at the scripts' longest steps.
3. **Hide the suspect and measure again.** What that saves is the most any
   optimisation of it can bring. Props are often far cheaper than they look;
   characters, ground and shadows dearer.
4. **Change one thing**, then compare old and new in turns, several runs
   each. One run proves nothing.
5. **Keep it only if it helped**, with no new errors and a picture you
   looked at.
6. Look at late frames as well as the average: walking, turning, fights,
   effects seen for the first time, and changing areas.
7. **Keep what you won**: a test over the model files that fails when a new
   one breaks these rules (a two-sided see-through material, parts that never
   come apart, a material too many).

Do not start merging, atlasing or lowering quality on a guess. If the cost
is inside the engine, write it down for the engine owner with the numbers
and the steps that show it.
