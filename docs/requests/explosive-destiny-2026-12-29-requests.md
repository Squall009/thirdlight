# Requests from Explosive Destiny, 2026-12-29

From the first-person shooter built to test the engine and the Studio (`Squall009/explosive-destiny`). Dan asked for this list so that
the work can start. The order is the game's proposal, not a decision of his.

**Checked against:** `main` at `95d1227f1`, by reading code and manual; nothing was run for this list. The game itself runs on `862aa5c5e`.
"Seen" means it happened in the game. No speed below was measured on a graphics card unless it says so.

## Already delivered, thank you

Our first list was written this morning, and most of its top is on `main` already: sound in buildings (160), the loudest sounds play (159),
spawned bodies at any angle and scale and refusals that do not end the script (158), and in 161 the mouse and controller faults in menus,
screens of our own, full screen, brightness, the stick's curve and the run toggle. Nothing below asks for those again. Your answer on sound is in
[explosive-destiny-2026-12-29.md](explosive-destiny-2026-12-29.md).

## Order of work

| # | Request | Why now |
|---|---|---|
| 1 | Speed of a fight, and of the large map | Decides whether the demo is playable |
| 2 | Hand over finished blocks in one command | A quarter of an hour for each build of the map |
| 3 | Bodies on instance sets, and land past the world | The large map works round both |
| 4 | Sound: small things after the first use | Close to done |
| 5 | A field that keeps what is pressed in, and cover on blocks | Snow, mud, ash |
| 6 | Wall pieces that fall | The destruction is the point of the game |
| 7 | See-through things and effects: fewer draws | Speed |
| 8 | Loading: one progress value, recorded shaders | First start |
| 9 | Wind, flicker, home servers, picture, tools | When there is room |

## 1. Speed

**Measured on Dan's PC (RTX 5090) on engine builds before today's:** 71 to 72 frames a second at the start of the city without opponents, 43 to 44
in a fight ([game pull request 45](https://github.com/Squall009/explosive-destiny/pull/45)). **Please judge by the fight, not the quiet start.**
Pull requests 147, 154, 155 and 156 still wait for a measurement on that PC.

**The large map is new, and nobody knows its frame rate.** It is one map of 2 × 2 km for every mode, on the game's `main`.

- **Open it:** start a solo match, open the pause menu, choose a place; *Walk it all* opens the whole map without soldiers. In the editor: scene
  `scene-main`, world `city`; a play-test takes the variable `place` (`whole`, `block`, `works`, `ruins`, `decks`, `square`, `mall`,
  `yard`, `park`, `rails`, `dam`, `lodge`). Take a `main` with the game's pull request 52; before it the places did not open.
- **What is in it:** 2304 × 2304 m of blocks, 826 more houses with rooms, 61 instance sets with 22,534 copies (20,145 of them trees), 5338 objects, a far
  plane of 9 km. The places are still being filled, so it will get heavier.
- **What we expect to be heavy:**
  - The whole city in one view from a roof, the crane or the lodge. It is baked at 0.5 m (`bakeLevel`), with 198 MB of far field on the card.
  - 20,145 trees at once. A set takes 256 chunks at most, so a chunk is some 150 m wide here.
  - Impostors: at low quality four tree models found no room in the atlases.
- **Good places to measure** (`node tools/photos.mjs EXPORTED_GAME PICTURES name@x/y/z/yaw/pitch`): over the city `60/60/250/15/-10`, below the lodge
  `-158/52.3/-755/180/-8`, a street of the block `-26/1.7/3.4/-84/3`.
- **Seen at low quality without a graphics card:** "the voxel material pool is full", and `Invalid Texture "voxel material pool albedo"`. We cannot
  tell whether a real card does the same.

**What we ask for:** a measurement of the large map and of a fight on a real card, and the two or three largest costs found in them.

## 2. Finished blocks in one command

The city is 685,000 boxes in some 40 materials, and 370,000 of its cells are no whole block. It goes in as 8300 masked fills and then `set` with
1000 cells each, which takes about a quarter of an hour.

**Wish:** an edit that takes a box of raw cells (material, role, shape), for example 64 × 64 × 64 packed. Every game whose levels are made elsewhere
needs it. **Done when** a map of this size goes in within a minute or two and one undo takes it out.

## 3. Instance sets and the edge of the world

- **Bodies.** Copies have no colliders, so 20,000 trees need trunks of their own; we make one compound body for each square of 88 m.
  **Wish:** one simple shape on the set, the same for every copy.
- **Land past the world.** Behind the last block one looks into nothing. We use a model of our own with hills out to 5.8 km. **Wish:** a coarse
  height picture round a voxel world, drawn by the far field, never built or walked on.

## 4. Sound in buildings, after the first use

It worked in the city at once, with nothing placed. Four things we met:

- **0.5 for every collider is much.** We have 1340: chairs, fences, soldiers, invisible walls. Two tables take three quarters of a sound. We
  set a number on each. **Wish:** less for what is low or small, and nothing for a capsule that a script moves.
- **A ray slips between the two leaves of a door** that meet with 4 mm between them. **Wish:** gaps under a few centimetres count as closed.
- **What lets sound through still echoes.** `runtime-sound.ts` gives every collider the same echo, also one with `muffle` 0. **Wish:** such a
  collider is left out, and a collider can have an `echo` of its own.
- **A quality chosen in an older build is forgotten once,** because it moved from `shell-settings` to `graphics`. **Wish:** the old one is read
  when there is no new one.

## 5. Snow, mud and ash

Our snow keeps the tracks of boots, bodies and blasts. It took 40 sheets with a data grid each, written by a script. It showed what is missing:

- **A material cannot read the interaction field, and the field forgets.** **Wish:** a graph node that reads it, and a second field that keeps
  what is pressed in for a time the project sets. The Studio asks for the node too (its request 49).
- **Nothing can lie on blocks.** **Wish:** a cover for voxel surfaces and models: a material, a depth, only under open sky, by area. Without it our
  cars and trees have no snow.
- **Each Sample data node takes a texture of its own,** also when several read the same grid. Nine reads filled nine of sixteen, and the material fell
  back to a plain one with only a console line. **Wish:** the same grid is one texture, and `setMaterial` warns past the limit.
- **`ctx.voxels.raycast` from far above meets a coarse level first** and answers without a `voxel`. **Wish:** an option that goes on into the finest
  level loaded.

## 6. Wall pieces that nothing holds

The walls that break in layers are very good, and the whole city uses them.

- **Support.** A larger piece cut off between two holes stays in the air. **Wish:** a query "which cells no longer reach the ground from here", off
  the main step, with a reach for each material. We run our own in script.
- **Falling pieces.** **Wish:** take these cells out and return a body that looks like them, with broken faces. Ours are plain boxes.
- **The damage rule without the engine.** Only `ctx.voxels.damage` makes the worn rim and the rubble. Our match server is plain Node and decides every
  hit. **Wish:** the rule as a documented plain function of cells.

## 7. See-through things and effects

- **Both sides in one draw, as a switch on a material.** three.js has `forceSinglePass`; a project's material does not offer it. We store each face
  twice instead, about 14 MB more to download.
- **The same part of all effects of a kind in one draw.** Pull request 147 has this behind `?effectRuns=on`; we would like it measured.
- **Particles that are not square.** A flame fills a third of its square. **Wish:** a width beside the size, or a shape cut from the picture.

## 8. Loading

`ctx.stats.prepared`, building behind a loading screen and the kept shaders of a desktop build all help. Still missing:

- **One progress value for a scene:** files, shaders and light, each as done and total.
- **A recorded shader list.** Our scene of samples reaches about three quarters of what the city needs. **Wish:** the export records the shaders
  a play-through used, and the game builds them on its first start.

## 9. When there is room

- **Wind:** fog banks do not drift with it, and `update.wind` in effects reads the whole scene's wind, not the wind zones as plants do.
- **Flicker on a light itself** (amount, speed, pattern) with the light volume keeping the average, for fires, alarms and broken tubes.
- **A server at home:** a script connection in an export takes only `wss://`, and a desktop build cannot accept a home server's own certificate.
  **Wish:** a fingerprint for each endpoint in `network.json`.
- **Picture:** film grain and motion blur, each with a switch for the player; an edge (normal and a little shade) where two materials blend by height.
- **Tools:**
  - Several libraries and scripts in one save. A name that leaves a library takes three saves now.
  - `importAssets` says plainly when it rejected a file; today only `folderImport.rejected` does.
  - A library larger than 64 KiB in one request. We cut ours into parts that mean nothing by themselves.
  - Barrier cells drawn far away. We saw this on an older engine; the code that gathers far cells has not changed since.

## Please tell us when something is done

We move the game to the new `main` and report what we see. The full notes, with how to see each thing again, are in the game's repository:
`docs/feedback/thirdlight.md`, sections 1 to 27. Its older sections also hold things that are solved by now.
