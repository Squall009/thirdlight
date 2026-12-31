# Plan and make a game's assets

**Goal:** models, materials, textures, effects, characters and sound that
look like one game, import cleanly and stay cheap when a level is full of
them. This page says what a good asset is and how it comes into a project.
What the frame pays for is in [Measure and budget performance](performance.md).

## Before the first asset

Decide these once per game and write them in the game's own notes. Changing
them later means making art again.

1. **The look**, with one reference picture, and the slowest machine the
   game must run on.
2. **One texel density** (pixels per metre) for everything seen at the same
   distance. 512 px/m suits a third-person view and is what the
   [trim sheet spec](trim-sheet-spec.md) uses.
3. **The shared material set of each area.** List the surfaces first (wood,
   plaster, iron, cloth), then the props that use them. A prop that needs a
   new material is an exception with a reason.
4. **Budgets** for each kind of asset (below).

## Pick the way to texture it

| The surface | Use | Why |
|---|---|---|
| Ground, walls, roofs of a voxel world | [Voxel materials](../features/voxel/materials.md): one square KTX2 a map, never an array | The world's own pool streams them by distance |
| Edges, frames, railings, beams, spline pieces | A [trim sheet](trim-sheet-spec.md) | One material dresses every piece, and it tiles along the strip |
| Many props and outfits, each with its own picture | A [texture array](../features/assets.md#packed-textures-and-texture-arrays) ("stack") read by one graph material | One material for all of them; layers cannot bleed into each other and may tile |
| Small flat pieces that never tile (signs, icons, decals) | An atlas, or the [decal atlas](decals.md) | Fine when padded; without padding, neighbours bleed at a distance |
| One large hero object | Its own texture set | Nothing to share |

Rules for a texture array:

- **Pick the layer from the mesh**, not from an object's material
  parameters: store it in the vertex colour's alpha (layer / 255) or in a
  spare UV, and wire that to the texture node's **layer** input. An object
  with its own parameter values is drawn on its own.
- **Group layers by where they are seen together.** An array streams as one:
  every layer goes to the size the nearest object needs.
- **Keep solid and cut-out surfaces in separate materials.** A cut-out costs
  more to draw, in shadows too.
- All layers have one size and mip count; colour, normal and packed data
  (occlusion, roughness, metalness) are three arrays with the same order.

## Starting budgets

Starting points for a third-person game on an integrated GPU, not limits of
the engine. Judge them by size on screen and by how many are in view.

| Asset | Triangles, nearest level | Textures |
|---|---|---|
| Small prop | up to 3,000 | a layer of a shared 1024² array |
| Large prop, building piece | up to 6,000 | shared trim sheet or array layer |
| Main character | 15,000 to 20,000 | one shared sheet for all its parts, 2048² at most |
| Hero character seen close, few at once | what its close-ups need, with levels of detail | three or four sets of 4096² ([what that costs](../features/assets.md#characters-with-several-large-texture-sets)) |
| Crowd character | 5,000 to 10,000 | a sheet shared by many outfits |
| Grass clump | a few dozen | one small sheet for the species |

Every asset also has:

- **levels of detail**: three coarser ones, about 50 %, 25 % and 12.5 %
  ([authored](../features/assets.md#levels-of-detail) or
  [generated](../features/assets.md#generated-levels-of-detail) at import);
- **fine detail in the normal map**, and no faces nobody can see;
- **simple collision** where something can touch it (`<piece>_COL`), never
  the drawn mesh;
- **KTX2 textures** with their mip chain (a PNG neither streams nor stays
  compressed on the GPU; UI images are the exception);
- its pivot where it stands, metres as its unit, and its scale applied.

## Make it

**Thirdlight Studio** is the companion program for making these: materials,
trim sheets, effects, characters, pictures, music and voices. It is a
program of its own and is not needed to run the engine or a game. Its tools
reach an agent as an MCP server of their own; its own guide says what it
can make today, how, and under which licences. That list changes, so read
it there rather than here. What is saved in it is added to a game from the
editor, set up and placed; when a recipe changes later, the editor shows
which assets of the game are out of date and brings them up to date with
one click ([Thirdlight Studio in the editor](../features/studio.md)).

Any other tool works too: the engine takes glTF/GLB, FBX, PNG, JPEG, WebP,
KTX2 and common sound files ([Assets](../features/assets.md)).

For every asset, whatever made it:

1. **Look in the project first**: reuse or recolour before making.
2. Make **one** of its kind and take it through import, material and Play
   before making the rest. Mistakes in scale, pivot, layers or material
   then cost one asset, not forty.
3. Write down where it came from and its licence.
4. A stand-in is fine while something is missing. Name it so
   (`placeholder-…`) and list it in the game's notes.

## Bring it in and check it

1. Import it ([Assets](../concepts/assets.md); over MCP
   `tool.tl_content_upload`, or a whole folder with `op.importAssets`).
   Textures: colour, normal or data encoding by use.
2. Give the model's slots the shared project materials.
3. Place it as what it is: an object, an instance set, scatter or a stamped
   prop ([Which tool for which job](which-tool.md#things-placed-in-a-level)).
4. Play, and look at it near, far and in the game's darkest and brightest
   light. A character is judged moving.
5. Read Problems and the diagnostics, then record triangles per level,
   texture sizes and file size.

## Pitfalls

- **A new material per asset.** It works for ten props and hurts at five
  hundred. Decide the shared set first.
- **Textures larger than they are ever seen.** A 4096² sheet on a barrel is
  memory for nothing: size × texel density says what is needed.
- **Per-object tints and parameters on common props.** Each such object
  leaves its group and draws alone. Make a few variants instead.
- **A model in parts that never come apart.** Every part and every material
  is a draw. Ask for wrecks, furniture and weapons in as few meshes as they
  need ([what that brought](fast-large-games.md#objects-and-draws)).
- **Transparent where cut-out would do.** Transparent objects are sorted,
  drawn one by one and hide nothing behind them.
