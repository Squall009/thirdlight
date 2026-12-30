# Making assets for a Thirdlight game

What a good asset is, its budgets and how it comes in: `guides/game-assets`.
Read that page before you make or order the first one. This file says how
to work.

## Order of work

1. **Is it already there?** Search the project's assets and materials, then
   the Studio's libraries. Reuse and recolour before making.
2. **Is the plan written?** The look, the texel density, the shared material
   set of the area and the budgets belong in the game's own notes. If they
   are missing, propose them to the owner first: every later asset depends
   on them.
3. **Make one, take it all the way** (import, material, placed, seen in
   Play), then make the rest.
4. **Report** triangles per level, texture sizes and file size with every
   asset, and what you could not judge.

## Thirdlight Studio makes them

Use Thirdlight Studio for materials, textures, trim sheets, effects,
characters, pictures, music and voices. Do not hand-write noise shaders,
box models or downloaded art in their place.

- Its tools come from an MCP server of their own, `thirdlight-studio`.
  Names and arguments: its own tool list, never memory.
- **Read its guide first**, once a session: the tool `studio_guide`. A
  Studio without that tool says the same in its server instructions.
  What it can make changes often; trust it over this file.
- **Ask what works now** with `studio_status`. A module that answers with
  stand-ins returns made-up results: never ship those.
- Pass the project's name on every job, and have finished files delivered
  into this game's folder. Then import them with the engine's own upload or
  folder import (`tool.tl_content_upload`), so each has its sidecar.
- **Something that is saved there already**: `tl_studio` here. "saved" lists
  it, "add" brings one in with its receipt, sets up its light, parts,
  materials or scatter, and places it, as one undo step. Do that rather than
  copy its files or run its set-up file by hand. Do what `notes` leaves to you.
- **An asset already in the game that should look different**: `tl_studio`
  here. "settings" says what it is made by, "change" makes it by other ones as
  one undo step, everything that uses it as it was. Characters, building kits,
  tile sets and pictures: change them there, then "look" says what is out of
  date and why, and "update" brings it in. Never write over its file or its
  receipt (`*.studio.json`). What the answer lists under `confirm` or
  `otherGames` is the owner's to decide.
- Look at the picture it returns before you call something done. Sound you
  cannot hear: give the numbers and let the owner listen.
- Check the licence its guide names for each kind before a game is sold.

**When the Studio cannot do it** (not connected, offline, or that kind of
asset is not built yet): say so plainly, put in a stand-in whose name starts
with `placeholder-`, list it in the game's notes, and go on with other
work. Do not switch to another generator, or start one, without asking.

## Rules that save the most

- **Shared materials first.** Props and outfits read one texture array per
  area; edges and frames read a trim sheet. One material per asset is the
  most expensive habit there is.
- **The array's layer comes from the mesh** (vertex colour alpha or a spare
  UV), not from an object's parameters: those make it draw alone.
- **Voxel materials take single square KTX2 maps**, never arrays
  (`features/voxel/materials`).
- **Levels of detail, simple collision, baked normals, KTX2** on everything
  that is not UI.
- **One mesh for what never comes apart** (a wreck, a cupboard), few
  materials on it, and no transparent material with two sides: every part,
  material and side is a draw.
- **Leave the extraction of model textures on**: pictures that stay inside a
  model never leave the graphics card (`features/assets#texture-streaming`).
- **Characters**: one skeleton per body type, parts made on it, few slots,
  outfits sharing sheets (`features/animation#character-parts`).
- **Art and generated world data stay out of git** unless the owner says
  otherwise; keep them where the game's backups reach.
