# The lighting diagnosis (49f.6)

**Status: research input for plan 49g (`docs/plan-phase-49g.md`, PROPOSED). Not a plan; nothing here changed what
lights or how it looks.** The owner, 2026-12-02: the GI is "completely unusable in its current form": blotchy, a
distracting settle, slow even on an RTX 5090. Temporal's G26 asks for direct light and shadows only at low.

Measured 2026-12-02 09:05–09:45 UTC on this host (Intel Iris Xe, WebGPU, 1280 × 720, the tier's own cap: low 30 Hz,
medium and high 60 Hz), staging's 8 km town (`voxel-slice`, world `far`; its far cache current: revision 1337 = the
world's), from the built head of `phase-49f-a` (3c16f74d), each run alone in a `systemd-run` scope capped at 10 G, load
(1 min) 1.2–3.4 (`*.uptime` beside each run). One run a configuration: a difference smaller than the run-to-run spread
(the room cells' spread moved 0.36–0.42 between three runs whose level-0 cells are made alike) is not claimed. Medium and high frame times are
**unverified on target hardware**. Raw output, logs and every picture: `~/.cache/thirdlight-phase49f/work/49f.6/`
(below `W/`).

## 1. What the volume is (the part that matters here)

`voxel-engine.md` §3 has the whole. In short: sky light and one bounce (of the sun, lamps and glow) are kept in the
open cells beside surfaces, six values a 0.5 m cell, in 2 m bricks round the camera, plus three coarse levels (1, 2,
4 m cells) for open air; the sun's and lamps' **direct** light stays per pixel (shadow maps, the atlas, the clustered
lights). An update writes a listed brick: one GPU thread per cell and face, `rays` (4 at every tier) cosine rays a
face walked through the voxels, each hit lit by the sun (a walk toward it) and the brick's lamp list; the new estimate
is blended in by `1 / (⌈updates / 4⌉ + 1)` (the mean keeps about the last quarter) and filtered with its same-face
neighbours by `0.5 / (updates + 1)`. A brick counts as settled at 8 updates and is refined while idle to the tier's
`historyUpdates` (64 low and medium, 128 high). One dispatch a frame; its size is the live share (`lighting` × frame:
3.5 ms at low's 30 Hz, 3.0 ms at 60 Hz; idle 1.75 / 1.5 ms) over the measured ms a brick (`VolumePacing`, the pass's
own timestamps). Stale bricks go nearest the eye first; refining goes in front of the eye first. A brick with no light
yet reads the flat ambient (taken at `indoorShare` 0.2 under a roof the sun field knows). The pages' switches used:
`?voxelLight=off|volume`, `?surfaceRead=level0|coarse`, `?voxelVolume=key:value,…` (the tier's settings and the
shares `liveMs`/`idleMs` laid over for a comparison; never a product setting).

## 2. Runs

| Run (`W/…`) | What | Cameras |
|---|---|---|
| `A1-low-on` | low, as shipped; pictures 1, 2, 4, 8, 16, 32 s after each camera's move (`--arrival-shots`), then settled; refine waited 150 s at the first | street, room, night |
| `A2-low-off` | low, `?voxelLight=off` (direct light, shadows, sun field, flat ambient: today's "direct only") | street, room, night, cave |
| `A3-low-rays16` | low, `?voxelVolume=rays:16` (4 × the rays a face an update) | street, room, night |
| `A4-low-live10` | low, `?voxelVolume=liveMs:10,idleMs:5` (the update's share about 3 ×) | street, room, night |
| `A5-low-read-level0`, `-coarse` | low, `?surfaceRead=level0` (level 0 read alone), `coarse` (the coarse levels alone) | room, street |
| `M-medium`, `M-high` | medium, high as shipped (60 Hz cap); arrival pictures 2, 8, 16, 32 s | room, night |
| `E1-low-edits` | low, `--cache-edits`: a window dug through the room's wall; a wall built between a lamp and the house fronts at night, dug again (pictures before, first, after) | room, night |
| `H1-low-on.json`, `H2-low-off.json` | `run.mjs headroom --quality low`, the town orbit, the GPU measure | orbit |

## 3. The settle

### 3a. Time to settle (stale bricks 0), from the camera's move, from the arrival pictures' progress

| Camera | low (A1) | low, rays 16 (A3) | low, share ×3 (A4) | medium (M) | high (M) |
|---|---|---|---|---|---|
| street at noon | 16–32 s | not in 160 s | 8–16 s | — | — |
| room with a window | 16–32 s | not in 320 s | 2–8 s | not in 32 s (5,573 of ~9 k stale; first camera after Play) | not in 32 s (6,526 stale) |
| night with lamps | 8–16 s | not in 480 s | 2–8 s | 8–16 s | 16–32 s |
| refined (every brick at its history) | not in 150 s more at the street | — | — | — | — |

Play's start to the street settled: about 38 s at low (A1: the first camera; `sincePlayS` 42 s minus the hold). The
window dug in the room: first light 0.33 s, settled 11.8 s; the lamp wall built and dug: settled 4.5 s and 4.2 s (E1).

### 3b. Why it is slow: the update's dispatch is latency-bound and the pacing reads it as a cost a brick

The last 16 dispatches' `[bricks by level …, ms]` at each camera (`storeState.timings`):

| Run, camera | bricks a dispatch | ms a dispatch | the pacing's ms a brick |
|---|---|---|---|
| A1 low, room | 3–4 | 1.6–3.5 (most 2.8–3.1) | 0.73 |
| A1 low, street | 22–26 (level 0) | 2.4–3.2 | 0.13 |
| A1 low, night | 74–133 | 2.0–4.4 | 0.025 |
| A4 share ×3, room | 164–181 | 8.0–11.5 | 0.057 |
| A4 share ×3, street | 95–150 | 6.3–12.7 | 0.067 |
| A4 share ×3, night | 428–477 | 7.7–10.1 | 0.022 |
| A3 rays 16, room | 1 | 6.7–7.3 | 7.0 |
| A3 rays 16, street | 1 | 3.8–9.2 | 4.6 |
| medium, room | 14–25 | 2.6–2.9 | 0.11 |
| high, room | 30–32 | 2.5–3.3 | 0.10 |

A dispatch costs about 2.5–3 ms whether it holds 3 bricks or 133, and only grows past that once it holds many more
(the room: 3 bricks 2.8 ms, 170 bricks 10 ms, so a room brick's own cost is about 0.04–0.06 ms). The pass runs one
thread per cell and face (64 threads a workgroup, a workgroup a brick face): a dispatch of 3 bricks is 18 workgroups,
far too few to fill the GPU, and its time is the **latency of one thread's serial chain** (4 rays, each a walk of up
to 24 m, a sun walk of up to 48 m at the hit, the lamp list), not the GPU's throughput. With 16 rays the chain is about
four times as long and one brick takes 4.8–7 ms (A3). `VolumePacing` divides the dispatch's ms by its bricks: a
floor of 2.8 ms read as 0.73 ms a brick gives 3.5 / 0.73 = 4 bricks next frame, which keeps the reading at the floor:
**a stable collapse to a few bricks a frame**, in the room 3–4 against the 165–181 the same 3.5 ms could almost hold.
With the share at 10 ms (A4) the same room settles 3–8 × sooner. D852 (the cave's 4–6 × slower settle, "a dispatch
reads about 3–3.6 ms whatever it holds") is this mechanism; it is not cave-specific: it is the room at every tier and
the street at low (inferred for the street from the same floor; its 25 bricks are its own cost and the floor alike).

**The RTX 5090** (not measured; inferred): one thread's serial walk is bound by memory latency, which a large GPU does
not shorten much, so the floor stays in milliseconds there too; at 60 Hz the share is 3.0 ms, at or under that floor,
and the pacing collapses the same way (medium and high here: 14–32 bricks a dispatch at 2.5–3.3 ms in the room). This
fits "slow even on a 5090". A faster GPU only helps once a dispatch is wide enough to fill it.

### 3c. Why the settle shows

1. **A restart shows the old light until each brick is rewritten, nearest first.** A look switched (noon → night),
   an edit or a lamp's change marks bricks stale but keeps their light; they are rewritten from the eye outward at the
   collapsed rate, so a front of change moves through the picture for seconds. Night after noon (A1
   `night-lamps-arrive-2s.png`, `-8s.png`, opened): at 2 s every wall still holds the noon sky's grey under a black
   sky; at 8 s the near half of the left gable is dark and its far half still day-lit; settled by 16 s.
2. **A brick not yet lit reads the flat ambient, bright, and then drops.** At Play's start in a room (medium, the first
   camera, `M-medium/room-window-arrive-8s.png`, opened): the back wall lit as outdoors beside a dark floor whose bricks
   are lit, a patchwork that darkens as bricks land (mean brightness 44.9 at 2 s, 21.8 at 8 s, 8.0 at 16 s). The
   `indoorShare` cannot reach it while the sun field's near window is held after a jump (D731). At low arriving in the
   room the opposite way (A1, the second camera: 2.7 at 1 s, 9.2 at 8 s): the room starts black and brightens.
3. **"Settled" is noisy and refining is long.** The settle count is 8 updates; by the blend rule a face then holds the
   weight of about 19 rays (§4); refining to 64 updates (117 rays' weight) runs in the idle share and did not finish at
   the street in 150 s more: the picture keeps creeping as the blotches move and soften, minutes after "settled".
4. **Streaming** adds bricks waiting for their chunks' looks and grids (27,688 waiting 1 s after the street camera's
   move, 0 at 2 s): new ground arrives unlit and enters the same nearest-first queue.

Motion is unverified: these are stills over time; nobody watched the settle move here.

## 4. The blotches

### 4a. What the pictures show (opened, read)

- `W/A1-low-on/street-noon-arrive-1s.png` and `street-noon.png` (settled, refining): the white gable's grey patches,
  larger at 1 s, fainter later; mottled lighter patches on the shaded grass to the right; window interiors coloured at
  1 s, black later.
- `W/A2-low-off/street-noon.png` (the volume off): **the gable's grey patches and the grass mottling are still there**:
  they are the placeholder plaster and grass textures, not the light. Mean 125.1 against 124.8 on: at noon outdoors the
  volume changes little of the picture.
- `W/A1-low-on/room-window-arrive-2s.png`, `room-window.png`: a dark room (mean 9.2 of 255); soft light patches about a
  metre across on the floor tiles, vertical lighter streaks on the walls beside each window, the ceiling black.
- `W/A4-low-live10/room-window.png` (share ×3, so more refined when taken): the same patches, a little softer
  (cells' spread 0.29 against 0.36).
- `W/A5-low-read-level0/room-window.png` (level 0 read alone): the patches all there, if anything stronger (0.42):
  they live in level 0's stored cells, not in the read or the coarse levels.
- `W/A5-low-read-coarse/room-window.png` (the coarse levels alone): smooth walls and floor, but light leaks: the stair
  corner on the right is lit bright from outside through the wall (the coarse cells span it).
- `W/A2-low-off/room-window.png` (off): the room lit as the street (mean 123.8): with no volume nothing shades indoors.
- `W/A1-low-on/night-lamps.png` and `W/A2-low-off/night-lamps.png`: nearly equal (23.2 against 22.6): **the lamps
  light the fronts directly with the volume off**; the volume adds a faint bounce and some patches on the right house's
  wall round its lamp.
- `W/E1-low-edits/edit-window-first.png`, `-after.png`: the dug window's light arrives as patches spreading over the
  walls and ceiling; after 11.8 s the walls round it are blotchy as the other windows' are.
- `W/E1-low-edits/edit-lamp-wall-first.png`: the wall's change barely shows (1.1 % of pixels change); the far left house
  front shows a faint greyish patch.

### 4b. Causes, ranked with the evidence

1. **Ray noise stored per cell (the main cause indoors).** Four rays a face an update; by the blend rule a face holds
   the weight of about 19 rays at the settle (8 updates), 61 at 32, 117 at 64 (low and medium's history), 229 at 128
   (high): the noise falls as 1/√N, so refining 8 times longer only halves it. Indoors the dominant source of bounce is
   small and bright (the sun patch through a window), found by a ray by luck: one ray's spread is large, so even the
   refined cells stay 0.29–0.42 apart from their neighbours (measured, `cells` = mean relative difference of same-face
   neighbours in a ±4 m box; street 0.14–0.17, night 0.16–0.19). 47L.5 measured the same in the update's model (one
   update 0.7–2.0, settled history 0.38–0.45, converged 0.21–0.25); 47L.8 showed low's history 64 → 128 does not cure
   the rooms (D692). More rays a face are not affordable as built: A3's 16 rays collapsed the pacing to one brick a
   frame and nothing settled.
2. **The filter fades before the noise does.** The same-face filter's share is `0.5 / (updates + 1)`: a ninth at the
   8th update, nearly nothing at the 64th, while the noise only halves over that span. The filter smooths the first
   frames, then the cells' own noise comes back as blotches.
3. **The cell and the read set the blotch's size.** 0.5 m cells read trilinearly over eight cells make a noisy cell a
   soft blob 0.5–1 m across: the size seen on the floor tiles and walls.
4. **The placeholder textures** (outdoors): the street's gable and grass patches are in the albedo (A2). The bench
   town's textures make outdoor blotches look worse than the light is; a project's own textures may not.
5. **The coarse levels leak, but do not blotch** (A5 coarse): smooth and wrong across thin walls; level 0 is what
   rooms read (D717's unfiltered coarse levels add their noise in open air only).
6. **History across changes**: a jump keeps the old light (3c.1); after a change the half-history rule mixes old and
   new for a few updates, so a moving light's blotches drift (unverified in motion).

## 5. The cost

| Tier | Update (the `lighting` category) | Read (in `near`) | Notes |
|---|---|---|---|
| low, Iris Xe, 30 Hz | 5.29 ms ± 1.69 at the orbit (H1, one run; budget lighting 6.67, live share 3.5) | about +2 ms at a street or room against the unread volume (46e.14c's table: unread 1.94, read 3.92 at the street) | frame GPU 16.65 ms at the orbit; near 6.08 ± 1.74 |
| medium, high, 60 Hz | the share 3.0 ms live, 1.5 ms idle; dispatches read 2.5–3.5 ms here | not measured here | **unverified on target hardware** |
| off (`voxelLight=off`) | none | none | H2's GPU measure failed with the volume off (every category 0, "ballast × null ms"): a bench fault, not read; the frame at the cap held 30 Hz (89 frames, 5 missed) |

Memory: the pool and index per the `lightVolume` row (16,816 slots here, 7,973–9,910 used at the three cameras).

## 6. What follows for 49g

- The settle is mostly a **scheduling** fault that costs nothing to fix in GPU time: the dispatch must be wide (many
  bricks, or many threads a cell with the rays in parallel) and the pacing must model a fixed floor plus a cost a
  brick, not a cost a brick alone. A4 shows the volume settles in seconds when the dispatch is wide.
- The blotches are the **estimator**: 4 rays a face of a small bright source. Wider dispatches buy more rays, but
  1/√N is slow; what cures it is sampling the source (the sun-lit faces as emitters, as the glowing faces already are:
  next-event estimation for the first bounce) and a filter that does not fade before the noise (a spatial denoise in
  the cells, or larger cells indoors).
- The restart is a **presentation** fault: keep showing a blend instead of the old or the flat light, and never read
  the bright flat term indoors (the sun field's cover or the region's enclosed flag decides it, not the bricks' state).
- **Direct only** at low already exists as `?voxelLight=off`: lamps and the sun are lit per pixel with their shadows
  without the volume (A2's night). What it lacks is anything that darkens indoors: rooms then read the outdoor ambient
  (A2's room). A direct-only tier needs a cheap sky-occlusion term (the sun field's per-vertex `sunCovered`, the open
  regions' enclosed flag, or screen-space AO).
- Medium and high cannot be judged here; their share is the same 3 ms on the same latency floor.

Bench notes (not product rows): `headroom` with `voxelLight=off` read no GPU numbers (H2); `light-shots --refine-wait`
did not reach `refined` in 150 s at the street (A1) and records `null`.
