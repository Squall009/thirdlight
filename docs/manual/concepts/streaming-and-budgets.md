# Streaming and budgets

A project may hold as many assets, resources and scenes as a full game
needs; there is no count limit. The game loads what it needs while it runs
and frees what it no longer uses, inside memory budgets. In one sentence
each:

- **Scenes.** A game reads only its start scenes' files before its first
  picture; other scenes are read when they load (and likely next scenes
  ahead of time) — see [projects and scenes](projects-and-scenes.md).
- **Assets.** Each model, texture, sound and font is held by what uses it
  and freed when the last user goes; scripts load and release extra ones by
  name with [`ctx.assets`](../reference/script-api.md#ctx-assets) — see
  [assets](assets.md). The textures let go last stay in memory, in up to an
  eighth of the texture budget: what is drawn now and then, such as a part
  broken off or a burst's picture, has them in its first frame.
- **Textures.** Large compressed (KTX2) textures stream their detail inside
  the **texture budget** (512 MiB on the floor machine, more where the machine
  has more memory: below), dropping what is least needed first. Textures that
  do not stream (arrays, [decal pages](../features/decals.md#decal-pages),
  small textures) count against the same budget. A voxel world's material
  textures stream inside their own pool the same way: smallest levels first,
  nearest first, and beyond about 64 m from a copy a quarter of their size —
  see [voxel materials](../features/voxel/materials.md).
  An exported game remembers in the browser how sharp each texture was needed,
  and at its next start reads those levels ahead while the budget has room:
  in the menu, behind loading screens and beside play, after what is seen. A
  build can [ship them](../guides/desktop-export.md) for its first start.
- **Voxel worlds** stream round the camera inside their own budget, one a
  world (768 MiB at low), which counts their cells, the game's changes, meshes and
  colliders — see [voxel worlds](../features/voxel/streaming.md#streaming-and-memory).
- **Background workers.** Voxel worlds are read and built on background
  threads: all of the machine's threads but three (the page, the simulation
  and the browser's own), at most 12, and 2 when the browser does not say how
  many it has. The worlds open at once share that count. A project's
  `voxel_workers` setting lowers it (to leave room for a game's own heavy
  work, or to keep a laptop quieter while it loads); it never raises it.
- **Quality levels** let the player trade picture for speed (render scale,
  shadows, effects), and change [every setting by
  itself](../features/graphics-settings.md); with **dynamic resolution** on (`dynamic_resolution`),
  the game lowers its render scale by itself while frames run long. A change
  while playing keeps the picture moving: at most a short hold while the
  world's new shaders build, then shadows and effects come in over a second
  or two and textures sharpen in place — see
  [How a Play loads](../features/play-tools.md#how-a-play-loads).

**Budgets follow the machine.** The quality level's memory table is the
floor, set for the smallest machine a game aims at (8 GB, a shared GPU). The
GPU budgets that act as caches — streamed textures, voxel material textures,
the far field and plant impostors — grow above it with the memory the
machine reports: up to eight times the floor on a graphics card whose memory
is known, up to four times on any other. Voxel material textures end sooner,
at 191 full sets of 4096² pixels, because a card gives one texture only so
much however much is free. On a card whose memory is known the streamed
textures also take what those budgets leave free, up to three quarters of the
card for all of them together, and give it back as the others grow. The voxel chunks loaded round the
player grow with the system's memory, up to four times (32 GB), so a dense
world or a further **Detail distance** is loaded whole. Fixed windows (the
light volume, the fog window, ripples) and the rest of the page's own memory
do not grow. The
desktop build reports the system's memory and, on Windows and most Linux
machines, the graphics card's own. A web page gets a coarse hint of the
system's memory, and looks the card up by its name where the browser gives
it: Chrome and Edge name the exact card, Firefox only a family of cards and
Safari none, so there a card counts as a small one. A project's `texture_budget_mb` is an
upper bound on the texture budget, never a raise. A player's **Texture
memory** setting (in the [graphics menu](../features/graphics-settings.md))
always lowers the budgets, and raises them only where the
machine reported nothing for its GPU (a web page counts as such: its card's
name may be one sold with more memory). A project may leave it out of the menu. If the GPU refuses memory, the budgets drop back
to the floor for the rest of the session.

What stays fixed are **engine limits** that protect the running game: the
size of one file, how many objects one scene holds, how many lights shine
at once and similar. They are listed, with their values, in
[limits and defaults](../reference/limits.md#limits-index). The texture
budget is a project setting: see
[the settings in the reference](../reference/content-blocks-behavior-groups.md#content-settings).

Guides: [measure and budget performance](../guides/performance.md),
[limits](../guides/limits.md).
