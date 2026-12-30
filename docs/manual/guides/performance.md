# Measure and budget performance

**Goal:** know what your game costs on the machines you target, find what
is expensive, and keep it inside budget. The engine's own measuring tools
are described in [Performance](../features/performance.md). What a game's own
scripts, models and scenes have to do, with what it brought in a large game:
[What a game has to do to run fast](fast-large-games.md).

## What to aim for

The engine is designed for **60 fps at 1920 × 1080 on an integrated GPU**
and measured there. These are soft targets: they guide design, and a miss
is recorded with its cause, never a reason to throw working progress away.
For level-building content the engine aims at:

| Measure | Target |
|---|---|
| Whole frame | p95 ≤ 16.7 ms, GPU and CPU |
| Ground cover and large plants GPU time | ≤ 3 ms |
| Frames over 16.7 ms while streaming | none in a 60 s flight |

A voxel world's own budgets (its rings, far field and memory) are in
[Voxel worlds: streaming](../features/voxel/streaming.md).

Use the same numbers for your own game unless you target something else.

## Build it cheap from the start

Most of a frame's cost is decided when a level is planned, not when it is
tuned. In order of what they usually bring:

1. **Know which side is slow.** The stats overlay shows CPU and GPU time.
   Fewer objects, materials and draws help the CPU; fewer pixels, lights,
   shadows and see-through layers help the GPU. Work on the wrong side
   changes nothing.
2. **Level geometry is a voxel world**, not boxes or models laid side by
   side: its near ground is drawn as one.
3. **Repeats are repeats.** Many copies of one model are an
   [instance set](instance-sets.md) or [scatter](../features/voxel/scatter.md).
   Placed objects group by themselves when they share the model, the
   material and the shadow flags, so do not give them looks of their own
   without need.
4. **Few materials, shared widely.** Objects marked **Static** that share a
   material merge into one draw per area even when their models differ.
   Texture arrays and trim sheets make that possible
   ([Plan and make a game's assets](game-assets.md)).
5. **Characters: few models, many copies.** All copies of a character are
   drawn together, and so are the parts they share: a draw for each different
   mesh, not for each character. A crowd needs few models, one material on
   each, few slots, shared parts, no shadow from small ones, and levels of
   detail ([Crowds](../features/animation.md#crowds)). People and loose objects
   bump into each other only near a player
   ([Far from the players](../features/physics.md#far-from-the-players)), and
   people far away are animated a few times a second
   ([the same for animators](../features/animation.md#far-from-the-players)),
   so a level may be full of them.
6. **Shadows are drawn again for each light.** Few shadowed lamps, a range
   on every light, no shadows from small things. Things that stand still
   are cheap in the sun's shadow; things that move are drawn every frame.
7. **See-through is dear.** Smoke, glass and glow stacked over the screen
   cost their pixels once a layer. Large, few and short-lived beats many.
8. **Scripts**: react to events instead of asking every step, and keep
   searches over all objects out of `step`.

**Fewer draws are a means, not the goal.** In a large, crowded city measured
on the floor GPU, leaving out *every* prop saved about half a millisecond
of an 11 ms frame; its characters cost about twice that and its ground four
times. Before merging or atlasing anything that already works, hide it and
measure: what that saves is the most the work can bring.

**A smooth game is about its worst frames.** An average of 60 hides a stall
of a tenth of a second. Look at late frames while walking, turning, fighting
and changing areas; load ahead what the next moment needs
([`ctx.assets`](../reference/script-api.md#ctx-assets)); compare several runs,
old and new in turn, because two runs of one build differ too.

## Look at it while you play

- **The stats overlay:** **Project Settings → Gameplay → Engine → Stats overlay**
  (`stats_overlay` 1: shown, **F3** hides it; 2: hidden until F3). It shows
  fps, frame, CPU and GPU time, draws and triangles, texture and geometry
  memory, the object count, the quality level and the frame-rate cap, in
  Play and the export.
- **Scripts** read the same numbers from
  [`ctx.stats`](../reference/script-api.md#ctx-stats) (UI documents:
  `$flow.stats`) — for a debug HUD, never for game rules.
- **Play diagnostics:** `tl_diagnostics` (or `POST …/play/<id>/diagnostics`)
  carries `frameTimes`, `framePacing` and per-system blocks:
  `renderer.probes`, `renderer.lod` and more.
- **Switches** on the game page's URL turn one feature off to see what it
  costs: `?probes=off`, `?shadowcache=off`, `?batching=off`,
  `?scatter=off` (large plants), `?splines=off`, `?occlusion=off`, `?quality=<id>`, `?renderScale=0.75`. On the editor's URL
  they are passed on to Play.

## Keep it inside budget

- **Cap the frame rate** (`frame_rate_cap` 30, 60 or 120): a phone with a
  120 Hz display does not burn its battery drawing a game that needs 60.
  Game time does not change with the cap.
- **Quality levels** let the player trade picture for speed (render scale,
  the sun's shadow map, the shadow atlas lamps share, ambient occlusion),
  and change [every setting by itself](../features/graphics-settings.md);
  **dynamic resolution**
  (`dynamic_resolution` 1) lowers the render scale by itself while frames
  run long. See [lighting](lighting.md). [Sharp pixels](../features/debugging.md#ambient-occlusion-render-scale-and-dynamic-resolution)
  (`sharp_pixels` 1, for sprites and pixel art) turn both off: every level
  then draws every pixel.
- **Memory budgets**: textures (at least 512 MiB, scaled with the machine's
  memory; `texture_budget_mb` caps it), voxel material textures (scaled the
  same way) and each voxel world's own. See
  [Streaming and budgets](../concepts/streaming-and-budgets.md).
- **Background workers**: voxel worlds build on all the machine's threads
  but three, at most 12; `voxel_workers` lowers that where a game needs the
  room.
- **Thin and shorten:** density falloff, impostors (`impostorSize`, about four models' atlases at low) and the end by size on instance sets (a set out of view and out of the
  sun's shadow reach costs no draws: [Instance sets](../features/instance-sets.md)), shadows only near the camera, wind only near (the foliage
  policy in [Environment](../features/environment.md#foliage-best-practice-the-foliage-policy)),
  few shadowed lamps in interiors (they share the shadow atlas; unshadowed
  lamps cost only the pixels they reach).
- **Let solid things hide the rest:** occlusion culling (`occlusion_culling: 2`;
  off by default for now, it costs an open view more than it saves in the scenes
  measured) leaves out what walls, buildings and hills hide; turn it on where a
  measurement shows a gain, and give large dense pieces nobody looks through an
  `_OCC` stand-in. See
  [Occlusion culling](../features/occlusion.md).

## Measure a build

From an engine checkout, with the backend built:

```sh
node tools/perf/run.mjs village               # the engine's reference scene, both renderers
node tools/perf/run.mjs level --classes landscape
tools/perf/games.sh ~/projects/my-game         # a copy of your game, measured the same way
```

The harness measures the export on the host's GPU at 1920 × 1080: frame
p50/p95/p99, main-thread time, draws, triangles and GPU time per pass. It
works on copies, never on your game's folder. Reports go to
`~/.cache/thirdlight-perf/reports/`.

## Which to use

While you build, watch the stats overlay in Play. When something is slow,
read Play diagnostics (the editor's Play, or `tl_diagnostics` from a script
or an AI tool) and turn features off with switches to find the cost. Run the
harness on a copy of your game before a release, on the slowest machine you
support.

## Pitfalls

- **Measure at the display's cap and on the real GPU.** An uncapped frame
  time reads how hard the host's shared power budget was pushed, and by what
  else; at the cap every frame is one refresh, so a missed refresh is a real
  miss. A software renderer (SwiftShader) says little about a player's
  machine.
- **The Scene view is not the game.** It draws everything at full
  resolution and keeps every streamed tile loaded; measure Play or the
  export.
- **`ctx.stats` is presentation:** it is not in replays or saves, and a
  game rule that reads it would differ between machines.
- **GPU time is `null` where the browser has no timestamp queries;** it is
  never estimated.
