# The frame profiler

The engine keeps a profile of every game page's last frames (Play and an exported game): how long each thread
spent in a frame, by what it spent it on, against the quality tier's frame budget, and what every thread was
doing in the frames that ran long. Three places show it: the editor's **Profiler** tab while Play runs, a small
view in the game's **stats overlay** (Play and the export, off by default), and **`tl_diagnostics`** for an agent.
A profile is saved as a **capture file** from the tab or the overlay, and the tab opens one again. How the data is
recorded (spans, the budget table, the frame arbiter) is in [Performance](performance.md).

## The Profiler tab

Open **Window → Profiler** (or the **Profiler** tab of the bottom dock) and start Play. The tab reads the play
page about twice a second while it shows (only what arrived since its last read) and keeps the last 120 frames of
every thread, as the page does. Nothing is read while the tab is closed.

- **Timeline.** One column a frame of the page, newest at the right; one lane a thread: the **page** (the frame's
  host work, scene sync, culling, draw submission, voxel draws made), the **simulation** worker (its ticks that
  started in that frame: scripts, physics, voxel streaming, animation) and the **job workers** (each voxel job's
  time on its worker, shown per worker). Each bar is stacked by category, one colour a category (the legend under
  the timeline). The dashed amber line half way up a lane is the frame interval at the cap (16.7 ms at 60 Hz):
  a bar past it took longer than a frame. A red tick over a column marks a long frame (a missed frame, or a
  thread's own work past the interval). Under the lanes, the **GPU** as the render and compute passes' shares
  of its last timestamp read; never milliseconds at a frame-rate cap (the GPU's clock follows its load there),
  and "not measured" where the renderer has no timestamps. Hover a column for its numbers; click it to select it.
- **Frame.** The selected frame (the newest until you click one): the page's spans as a tree (name, category, ms,
  own ms without what ran inside), the simulation's ticks in it each with its spans, and each job by worker.
- **Budget.** The tier's budget per thread and category (every tier 60 Hz), beside the mean and
  worst own time a frame over the kept frames and the use; a category over its budget is marked red. Under it the
  GPU's planned shares and the frame arbiter's time slices (the most each streaming and upload step may spend a
  frame) and, while a game's frames are shown, what the page's may take of a frame together: they share what drawing
  leaves of it.
- **Counters.** Draw calls and triangles of the last frame, instance copies (and those in view), page heap,
  texture and geometry memory, GPU resources, voxel chunks, instances, triangles and far-field memory, the job
  queues (and the voxel workers' longest job by kind, lane and chunk-tree level), and the profiler's own cost (spans a frame and a span's cost). Under them the **Memory** table: every
  memory budget of the tier (voxel streaming, physics memory, the far nodes drawn, a scene's objects, the far
  field on the GPU, streamed textures, streamed scene cells, the surface cache, probe tiles, the voxel undo in the
  backend), each with the bytes its system holds now, its budget (the project's own where it sets one: textures,
  scene streaming) and the use; a budget whose system keeps no count on the page reads "not counted here". The
  last two rows add up the page's (with its workers') and the GPU's budgets and what they hold, against the tier's
  hardware target (low: page 1,536 MiB, GPU 2,560 MiB of an 8 GB machine; medium and high have none of their own
  yet). The simulation worker's share (the voxel streamers, physics) arrives with its ticks.
- **Spikes.** The last 8 long frames, each kept with every thread's frames over it; **Open** shows those frames in
  the timeline and the Frame view ("what every thread was doing"), **Back** returns.
- **Pause / Resume** freezes the view to inspect it (the page keeps recording). **Save capture** writes the
  profile as a file; **Open capture…** shows a capture file in the same views, marked as a file (**Back to live**
  returns to the running Play).

**Measure GPU** (in the bar, while Play runs on WebGPU) measures how many GPU milliseconds a frame each kind of
pass costs: the voxel world's near surfaces and kit pieces (`near`), its far field (`far`), the shadow maps
(`shadows`), the live light's passes (`lighting`: the surface light, probes and reflection tracer), the post stack
(`post`) and the particles with the interaction field (`effects`). It takes one to two minutes and loads the GPU
past its frame-rate cap meanwhile (the picture keeps drawing, slower; measure nothing else at the same time). The
bar shows its progress (**Stop measuring** ends it, everything shown again). The result fills the **Budget** view's
GPU tables: each kind's ms with its spread, or "below resolution" when the run cannot tell it from nothing (never a
negative number), the run's resolution, the whole frame's GPU ms, kinds with no pass on this page, and each GPU
budget row (render, lighting, effects, other: the tier's shares of the frame) with what was measured against it.
How it works: the frame is loaded past its cap so the GPU runs at its busy clock (at the cap its timestamps follow
its clock, which slows when it idles), each kind is hidden for a window between two windows with everything shown,
and the frames are timed by when the GPU finished them; the sequence repeats five times. WebGL 2 answers "not
available". The room at the cap (how much more the frame can take) is the headroom bench's
(`node tools/voxel-bench/run.mjs headroom`), which also runs this measurement. The voxel worlds' large plants, their
stamped scene models and the ground cover are read together as `plants`. Where near walls are carved
([Relief](voxel/streaming.md#relief)), `relief` is what that adds to drawing them flat (`near` holds it too). A bench (the page's `__tlProfiler.gpu.start({
by: 'ring' })`, the headroom bench's `--gpu-by ring`) reads the draw rings apart instead of the kinds: level 0, the
level 1–2 meshes with their seams, kit pieces, fine bricks, coarser far nodes, stamped models and plants, and cover,
each hidden alone (its kind's time is the sum of its rings and what lies outside them).

## The overlay (Play and an export)

A project opts into the engine's stats overlay with **Engine → Stats overlay** (`stats_overlay`: 1 shown, 2
hidden until **F3**; 0, the default, no overlay and no key). With it on, **Shift+F3** adds the profiler's view
under the stats (and shows the overlay if it was hidden); Shift+F3 again hides the view, F3 the whole overlay.
The view shows the tier and cap, each thread's own ms a frame with its three busiest categories as
`ms/budget ms`, the categories over budget, the GPU's pass shares and the last long frame with its longest spans,
a **Save capture** button and a **Measure GPU** button (the same measurement as the tab's; its progress and then each
kind's ms and the GPU budget rows show as lines of the view). It works in an exported game served on its own, with no editor or backend. The
profile is read only while the view shows (once a stats window, every half second): hidden, it costs nothing.

## Capture files

A capture is one JSON file, `thirdlight-profile-<date>.json`:

```json
{
  "version": 1,
  "kind": "thirdlight-frame-profile",
  "header": { "build": "<the Play or export build id>", "tier": "low", "quality": "low", "frameRateCap": 30,
              "renderer": "webgpu", "date": "2026-11-13T18:01:02.345Z", "source": "editor | play | export" },
  "report": { "...": "the page's profile read, as window.__tlProfiler.read() returns it" }
}
```

The report holds every thread's frames (`threads.page | sim | jobs`, each frame with its start on the wall clock,
its ms, own ms by category and its spans), the counters, the GPU's pass shares, the budget rows, the arbiter's
slices, the spikes and the profiler's cost; `counters.memory` (the Memory table) and `gpu.measure` (the GPU
measurement's state and last result) are optional, so older captures of version 1 still open (without them). A reader refuses another `version` (and says which it reads); a newer
engine adds a version, never changes this one.

## Captures every minute (no keyboard)

A game page started with `?capture=<seconds>` (whole seconds, at least 10) writes one capture file every window while
it runs, from its start, with or without the stats overlay. In a desktop build the flag `--tl-capture=<seconds>` puts
it there ([desktop export, Taking a capture](../guides/desktop-export.md#taking-a-capture)); on the web the page's
address takes it, and each file is an ordinary download. A bad value writes nothing (the page's console says why).

Beside it a desktop build takes `--tl-cpu-profile` (a CPU profile of the page over the first capture's window, or
every window with `=repeat`, valid with `--tl-capture` only), `--tl-trace=<10–30>` (one browser trace window a run: the compositor, the GPU process and frame
scheduling) and `--tl-page=<name>=<value>` (a page flag from a fixed list: `occlusion=off`,
`frameRateCap=30|60|120|none`, `poseSkip=off`, `springs=off`, `lateCopies=same`, `rowMerge=off`, `staticShift=off`,
`shadowView=off`, `turns=off`), for a comparison without a build; the files and rules are in the desktop export guide's [Taking a capture](../guides/desktop-export.md#taking-a-capture).

Each file is the capture above (the profile as it was at the window's end: the last frames of each thread, the
spikes, the budget) plus `window`:

- `index` (the capture's number in the run), `seconds`, `from` and `to` (the page's wall clock, ms);
- `intervalMs` (the cap's interval) and `longFrameMs` (that plus 10 ms);
- `frames`, `meanIntervalMs`, `worstIntervalMs`, `intervalsOver` (over the cap's interval by more than half a
  display refresh: a refresh late), `intervalsLong` (over `longFrameMs`) and `pageOwnMeanMs` over the whole window;
  `intervalsByRefreshes` (intervals of one, two, three, and four or more display refreshes) and `pacing` (the
  display's refresh pacing used, `displayMs`; `variableRefresh` where the display shows a frame when it is ready, so `displayMs` is only its shortest; the last callback intervals, `callbackMs`; the refreshes a frame was held for, `steadyEvery`, and
  `steadyMissed`, or `free` where each was drawn as it came on a fast display; animation frames `drawn` and `skipped` in the window; the cap paced by, `pacedBy`; the display estimate, `estimate`); `missedFrames` counts frames the window did not see (0
  unless the page stalled for seconds);
- `longFrames`: every interval over `longFrameMs`, with the page frame that ended it (its spans) and the simulation and
  job frames over it. The one interval in which the page wrote the previous capture has `capture: true`, and
  `previousCapture` gives when that was and how long writing it took: that frame is the capture's, not the game's.

The page takes in the frames that arrived twice a second (a read of frames only) and keeps only the long ones, so a
window costs a few small reads a second and one file write at its end.

A page that writes captures also measures what "draw submit" is made of (a player's page runs none of it):

- spans `post stack` (the post stack's render: its scene pass, shadow maps and post passes inside it) or
  `scene render` (the scene drawn straight to the canvas), around the existing `two-pass first render`,
  `two-pass pyramid and lists`, `two-pass second render` and the key light's shadow map spans;
- spans `queue submit` (the device queue's `submit`) and `canvas texture acquire` (the canvas context's
  `getCurrentTexture`), wherever three calls them: the span they nest in names the pass;
- `counters.frameParts`, summed since the page started (take a window's share from two captures): per scene pass
  (`first`, `second`) the draws three listed for the pass's camera (`listedOpaque`, `listedTransparent`), the draws
  handed on to three (`drawn`), the time of those calls with shadow maps drawn inside them left out (`objectsMs`) and
  `renders`; `submits`; `acquires`; and `readbacks` by owner (`occlusion`, `timestamps`, `exposure`, `headroom`,
  `farFeedback`, `reflections`, `other`): `started`, `done`, `failed`, `inFlight`, `mostInFlight` and `msSum` (start to answer). A
  WebGPU readback never blocks the page's thread.

## For agents: `tl_diagnostics`

`tl_diagnostics {playSessionId, sections: ["profile"]}` returns the profile's digest (at most 6 KiB): the tier,
rate and cap; per thread its mean own ms a frame and each category's mean, worst, budget and use; the categories
over budget; the counters (with `memoryMiB`: each memory budget's MiB resident and budgeted, and the page's and
GPU's sums against the tier's target); the GPU's pass shares; the worst long frame kept with its longest spans per thread; the
profiler's cost, and the GPU measurement's state in a few numbers. It is left out of an answer that does not name it.
`sections: ["gpuMeasure"]` starts the GPU measurement (unless one runs) and answers its state at once;
`sections: ["gpu"]` reads its state or result (per kind `ms` or null below resolution, `medianMs`, `spreadMs`,
`resolutionMs`, the budget rows) and starts nothing: poll it every few seconds until `state` is `done`. The digest is made on the play page from the
same profile the Profiler tab reads, through the same relay as the rest of a Play's diagnostics.
