# Phase 46 brief (shared by every item agent; sub-phases 46a → 46b → 46c)

WORKING COPY (from 49a on): the work is built on the branch of the current sub-phase (`phase-53`, made from
origin/main 38f60d95, 52 merged) in the
worktree /home/dadmin/projects/thirdlight-p45 (own node_modules and dist/). Work, build, test and gate ONLY there
(`cd /home/dadmin/projects/thirdlight-p45`). Commit to `phase-53` and `git push origin phase-53`. NEVER commit to,
push, merge into or rebase onto `main`, and NEVER build, test, run a gate or write in /home/dadmin/projects/thirdlight:
that is main's checkout and production (thirdlight.service runs its dist/). The merge into main and the deploy are the
lead's, at the sub-phase's close. tools/gate.sh in the worktree shares the one gate lock and log folder with
main, so one gate at a time still holds.
CURRENT PHASE: 53, the performance pass, its rest (docs/plan-phase-53.md; the lead's prompt names your
item; the "53 (the rest)" section at the very end is your rules, with the sections it names).
The sections before are history: read only the ones the "53 (the rest)" section names. NEVER start a close, a merge, or a later item.
TESTS AND GATES (from 47T on; AGENTS.md "Tests and the gate" is the rule, and it replaces every older gate, e2e and rerun
line of this brief): unit tests prove behaviour (commands over HTTP in Node count); the boot check
(tests/e2e/boot.e2e.ts, five tests) is the only browser test, and no other is written; looks are judged from pictures
by an agent's written read and then the owner (docs/pictures.md: the list, `tools/gate.sh pictures`, the read's
fixed form, publishing); performance is recorded, never gating. `tools/gate.sh check` (one
blocking call, under 5 min) for every commit you call green; `tools/gate.sh check --failed` after a real fix; the
lead runs `tools/gate.sh phase` once at the close. A red is fixed or the test goes (archived): no rerun to see whether
it passes, no placing, no watch rows for tests. About one hour of test time a phase.
Code agents run one at a time (they share the worktree's dist/); a docs-only agent may run beside you.

Read AGENTS.md; then the current sub-phase plan (docs/plan-phase-46a.md, 46b, 46c) IN FULL; then from
docs/plan-phase-45.md: §4 (46–49 sub-phases), §7 decision log entries dated 2026-11-02 (owner decisions), §7a (takes
precedence where it revises earlier sections), §9; and docs/architecture/voxel-format-spec.md (APPROVED v1 — the
contract; changing a format means a versioned, add-only step and an owner note, never a silent edit) and
docs/architecture/voxel-format-requirements.md (R1–R112). Proposals marked unresolved/proposed are NOT approved specs.

APPROVED STATE (owner, do not re-litigate):
- Voxel value v2 (u32): material 12 bits + role 4 + shape 4 (16 fill levels) + wetness 3 + 9 reserved; no
  orientation. One value everywhere: authored base files + runtime in-memory overlay (dropped on quit except fields the
  game marks saved). Feeds mask: shape/role → mesh, collision, nav, light occupancy; material/wetness → shader data
  only (no remesh). Saved-at-runtime mask is the game's choice (wetness default not saved). Climate = coarse per-region
  field (spec'd, not built).
- Material blending in the shader from a per-chunk 34³ material+wetness grid; vertices carry no material. Wetness
  R111 (darken + lower roughness + fill normals/crevices by height) is 46d; the slice only darkens. No trim sheet for
  terrain/construction voxels (tileable arrays wall/floor/ceiling, triplanar); the trim layout spec is only for
  detail pieces (R112).
- 32³ storage chunks, 16³ derive/mesh sections, atomic multi-section swap; remesh within a frame is the goal (R107):
  record frames on the Iris Xe, never block.
- 46b: terrain mesher = voxel-neighbourhood threshold rules (cliff/slope/terrace/overhang/cave) as rule sets on the
  derive contract (declared radius + conformance check); dynamic LOD (voxel mips in distance rings, crack-free, shader
  blend identical per level, detail pieces high → low → none); never assume flat terrain. Baseline to beat: 0.90 M
  triangles (slice) / 2.87 M (town) from the naive mesher; mesher budget 0.1–0.2 ms per section p50.
- 46c (REVISED by the owner 2026-11-04 — see docs/plan-phase-46c.md decision log OWNER 2026-11-04 and §6b): walls and
  floors are plain voxel faces; detail meshes only on edges/corners/roof edges per 0.5 m voxel with stagger; roofs
  have their own mesher; damage = construction shape (integrity); textures grid-locked at 4 × 4 m. The role spec and
  texture layout drafts await owner approval; nothing builds on them as final.
- Lighting is 46e (not in this run). Existing block-layer/terrain/architecture systems stay untouched (48 retires).
- Owner decisions are REQUIREMENTS: a decision that doesn't pan out → record why + propose replacements keeping its
  goal, mark for the owner; never silently dropped.
- Code home: packages/voxel (@thirdlight/voxel, pure TS, no three, no node: in runtime-facing parts); editor page in
  packages/editor/src/voxel-world; backend routes packages/backend/src/voxel-routes.ts; three-side in
  packages/three-adapter/src/voxel-surface.ts. Benchmarks tools/voxel-bench (`node tools/voxel-bench/run.mjs …`).
- No game copies, no procedural/seeded worldgen as a product feature (synthetic test worlds by benchmark scripts are
  engine-owned test data). Game repos and art-factory are never edited.
- Compression: fzstd 0.1.1 in workers (pinned). Any new dependency gets an exact version, a pin in
  tools/check-deps.mjs, and must pass the export bundle scan (exporter/src/scan.ts).

STAGING: `tools/staging.sh start|stop|status|smoke` (127.0.0.1:4180/4181, data root ~/thirdlight-staging-p45,
memory-capped 6G, engine-owned test worlds only). Regenerate the slice world with `node tools/voxel-bench/run.mjs
slice-world` when formats change. Start only while testing; stop it when done. Never the production ports/data root.

PERFORMANCE (owner, from phase 45 on): the Iris Xe is the FLOOR (low tier), not the target. Goal there: 720p at 60 Hz;
720p at 30 Hz is acceptable during 45–49. Always measure at the display's cap (`--vsync`/frame cap), never uncapped.
Record the numbers and the cause of every miss; NEVER block, revert or throw away working progress on a frame-time
threshold — misses go to the performance phase after 49. GPU ms per pass may be read from timestamps in capped runs.
Perf runs: ≤ 3 rounds, at the cap, `uptime` recorded. Format work is mostly CPU/worker: report ms, MB, bytes/column etc.

THREE.JS (owner rule, AGENTS.md): three is 0.187.0 = newest at the phase start (checked 2026-11-02). Never update three
(patch or minor), never plan an upgrade as an item. Only assess.

Owner rules (do not re-litigate):
- One mutation path: the commands. The editor and MCP send the same commands (voxel edits are stroke commands, §5b).
- The engine provides generic capability only. Game behaviour lives in the games (breaking/debris = game logic).
- No per-project count caps; counts become memory budgets. Define a limit once, in its owning package.
- Format: project schema 8 is current. Voxel formats are new, versioned, add-only upgrade steps, unknown version refused.

Big files: run `wc -l` before adding to a file. A file over 2,000 lines gets the area you touch split out first.
Unit-size rule (functions ≤ 400 lines, classes ≤ 80 members, files ≤ 2,000) checked at build (tools/check-size.mjs,
ratchet tools/size-ratchet.json: entries only shrink; split commits run `node tools/check-size.mjs --update`).
Redefinition check (tools/check-redefinitions.mjs): generic helpers live once in @thirdlight/shared; import, never copy.

Docs: user docs in docs/manual; fix pages your change makes wrong. Regenerate the reference with
`node tools/gen-reference.mjs` when APIs change, keep tools/manual-links.test.mjs passing. The approved format spec is
docs/architecture/voxel-format-spec.md; a format change updates it with a versioned step and an owner note.

Owner-level decisions: pick the most sensible generic default, log it in the sub-phase plan's decision log as "default
chosen, owner to confirm", keep going. Never stop to ask. If blocked: add a D-row and a plan note, move on.
D-ROWS: this branch owns D430–D499 (reserved on main). Take the next free number in that block (grep both
docs/audit-2026-09-22.md and docs/audit-closed.md; D430–D440 were used in phase 45; continue at D441). New rows
`| Dn | Sev | open | … |`; closing sets `fixed <commit>` (or superseded / won't fix).

Host rules (an OOM once forced a shutdown of this host (16 GiB then, 32 GiB since 2026-11-11); the owner was furious):
- EVERY backend, browser, perf, benchmark or gate run is memory-capped. `tools/gate.sh` caps itself. Ad-hoc runs
  (benchmarks too):
  `sudo -n systemd-run --scope --quiet -p MemoryMax=10G -p MemorySwapMax=0 -- sudo -n -u dadmin -- env HOME=$HOME PATH=$PATH TMPDIR=$TMPDIR NODE_OPTIONS=--max-old-space-size=4096 …`
  The inner `sudo -u` keeps the GPU groups. One backend and one browser at a time. Synthetic worlds: generate
  per tile / stream to disk; never hold a 10 km world in memory; size the benchmark to fit the cap.
- NEVER WRITE TO /tmp (RAM tmpfs; it OOM-killed every chat and agent twice). Before builds, vitest, Playwright,
  benchmarks or scripts: `export TMPDIR=$HOME/.cache/tmp/<your-item>; mkdir -p $TMPDIR`; delete it when done.
- Before EVERY heavy run check `free -g` (available ≥ cap + 2 GB) and `df -h ~ /tmp`; otherwise wait in short polls.
- Disk (~15 GB free at the start): scratch in ~/.cache/thirdlight-phase46/work/<item>/. Benchmark worlds on disk are
  scratch: delete them when done unless a later item needs them (say so). Never commit generated worlds or derived data.
- Never touch the thirdlight systemd service, /home/dadmin/thirdlight or the main checkout. Never kill a process
  unless `ps -o unit= -p <pid>` shows it is in your own run-*.scope / unit. NEVER pkill/killall/kill by pattern.
  Never delete files you didn't create.
- Run long browser runs detached with a timeout, poll in short calls.
- The shell exports NODE_ENV=production; use `NODE_ENV=development` for npm installs (`npm ci --include=dev`).

Gates and tests: the TESTS AND GATES section at the top (AGENTS.md "Tests and the gate").
- Tests at real boundaries: format/codec/store/streaming logic → vitest (real codec, real files on disk, real workers
  where workers are claimed); commands → vitest against a real backend over HTTP. A test that only confirms its own
  mock does not count.
- TESTS: never widen a test's bounds to make it pass, never change a test scene to hide a product difference. Fix the
  product, or write down exactly why the test was wrong.
- Never call anything visual "verified" unless you saw it (screenshots you looked at count); otherwise "unverified".

Work rules:
- Follow AGENTS.md in full. Comments say why; no phase numbers, item ids, dates or § in source comments. Constants
  defined once, in their owner. `npm run lint` and `npm run build` stay green.
- Commit to `phase-45` with a clear message when green, trailer
  `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`. Then
  `git pull --rebase --autostash origin phase-45` and `git push origin phase-45`. On a GitHub 500, retry later.
- Update your item's row in the sub-phase plan's Progress table (≤ 400 chars per row, one or two lines with numbers; replace
  "not started" rows with real rows). Measurements/details → a results subsection or the plan's decision log. Close the D-rows you fixed.
- Only `git add` your own files. Do not touch the owner's reference images at the repo root.
- Helper agents (if any) are read-only or edit disjoint files, and never run browsers at the same time as you.
- Do not hand back before your gate has finished and you have committed. If you run out of room, commit only what is
  green and say exactly what is left. Do not start the next item. Leave no background loops or processes running
  (stop the staging backend you started).
- NUDGES: the lead nudges after ~45 min without a commit; commit green slices early. If asked to hand back
  "partial", commit what is green, record "partial" with what is left in the plan row, and stop.

Final message (≤ 15 lines): what was done, the commits, numbers, what is unverified, "default chosen, owner to
confirm" decisions you logged, D-rows opened/closed, and notes for the next item.

LESSONS FROM PHASE 45 (mandatory):
- Run `node tools/check-docs.mjs` WITHOUT piping it through tail/head before committing docs (agents pushed failing
  rows twice: a pipe hides the exit code).
- In the shared worktree only `git add` YOUR OWN files, by path. NEVER `git commit -a` or `git add -A`/`.` (a docs
  agent once committed another agent's staged deletion). Check `git diff --cached --stat` before each commit.
- Keep perf rounds tight: ≤ 3 rounds, one configuration change between rounds, stop when the cause is recorded (one
  item spent 2 h on 12 runs × 3 rounds). Report the cause of a miss, not a tuning hunt.
- Commit green slices early (≤ 45 min apart); a commit-less hour gets a nudge, then a "partial" hand-back.
- A world format change means the staging slice world must be regenerated; say so in your final message.

46d (owner 2026-11-08: run ALL of 46d without stopping; no questions; defaults logged "default chosen, owner to
confirm"). 46c is DONE (774dd6a9): role spec + texture layout v1 APPROVED, kit format 1 FINAL (add-only from here).
46d = Rendering and materials (docs/plan-phase-45.md §4 :592, §1c material model, §1d tiling, §2 far field, §7a
subdivision prototype, §9). Owner requirements (REQUIREMENTS, see plan-46c §9 OWNER entries): FIRST item = near-ring
denser voxel mesh for displacement on building grids AND terrain, measured; far field with NO draw cut-off, mountains
visible from several km, cheap chunk/region stand-ins (Enshrouded brick renderer = gold standard) — build BOTH
voxel-mip meshes and ray-marched bricks behind a switch, measure both, the OWNER picks (keep both until then);
construction tiles 4 × 4 m grid-anchored, authored 4096² at 1024 px/m, resident mip by quality tier + budget; terrain
triplanar 2 m; per-material height depth in metres; one texture set per kit; kit sheets + crack maps read for real
(debug set retired); wetness R111; dirt/moss = decals + material swaps (no overlay layer); L1 door/window "legs" go
to the far-field work; the L0 detail-piece ring stays = level-0 ring (owner: unchanged until far-field numbers).
Carried D-rows: D463, D485, D516, D479, D526, D496 (split format spec §3.7 BEFORE adding to it), D468 (perf phase).
Never start 46e (lighting, connectivity culling, walk graph). D-rows continue at D528 (block D500–D599).

46d-b (owner 2026-11-09, plan-46d §9 entries of that date + §6d are REQUIREMENTS): height in the ALBEDO alpha (texture
layout v1 amended, owner note); relief displacement OFF on every tier for now (switch kept, height lighting stays);
blend distance per material with a world default (smaller wins); far mesh field ~1/4 of its triangles keeping
silhouette + colour; brick far field must stop turning to mush. PERFORMANCE ROLE: keep measuring and recording, but
you are not the go/no-go validator; flag only obvious regressions (the owner's "demo" project tests real-game scale).
D-rows continue at D568.

WEBGPU FIRST (owner 2026-11-10; AGENTS.md; plan-46d §2/§9): WebGPU is the renderer voxel work is designed, built,
tested and measured for. WebGL 2 is no longer checked or kept working (owner 2026-11-25; its smoke test is archived);
no effort is spent on it. New items measure and take pictures on WebGPU only;
(the both-renderer browser passes are archived). Vista steps
46d.17–46d.20 go on compute, reusing three-adapter occlusion-pyramid.ts and occlusion-instances.ts (no second
culling path). Vista note: docs/research/voxel-vista-performance.md (§6 supersedes §4 where they differ).
Commit trailer now: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

46d-c (owner 2026-11-11). CURRENT SUB-PHASE = 46d-c: plan-46d §6d rows 46d.24 (travel at speed by hitches and settle
times) and 46d.25 (fine bricks from GPU compute past the detail ring); spec = docs/briefs/streaming-rings-2026-11-11.md
(§1 decisions, §2 measures, §4 layout). 46d-c start commit fda36fa8. D-rows continue at D612 (block D600–D699).
Commit trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>. Deferred by the owner, never revive:
detail-piece LODs, relief, GPU tessellation of the near mesh, whole-map bake of near detail ("derived data is never
stored" stays). Never start 46e.

46f (owner 2026-11-13). CURRENT PHASE = 46f, shared foundations: docs/plan-phase-46f.md (scope §1, owner requirements
§2, where things live §5, items §6). 46f start commit 45ec7ca3. D-rows continue at D646 (block D600–D699).
READ, in this order, instead of the plan-45/46a–c list above: AGENTS.md; docs/architecture/voxel-engine.md (what the
engine is now; §6 the shared foundations); docs/decisions/owner-decisions.md (decided, dropped, deferred);
docs/plan-phase-46f.md IN FULL; docs/research/duplication-audit.md; and only the parts your item names of
docs/research/derived-fields-and-shared-tools.md (§3.5 the interaction field), vegetation.md (§1 what exists) and
fog.md (L3, the field's channels). docs/plan-phase-46d.md is very long: read it only where your brief points.
SCOPE FENCE (owner; do not cross, do not re-litigate):
- Nothing a player or designer would see beyond the profiler. Same pictures before and after, unless your item says so.
- Nothing inside block layers, heightfield terrain or generated architecture (they retire in phase 48): do not merge,
  tidy or extend them. No relief, detail-piece LODs, mesh far field, painted layers or fog splines.
- No change to an approved voxel format (the format, render, role or kit specs). If your item seems to need one: STOP
  and report to the lead; that is an owner stop.
- three.js stays at 0.187.0. Never start 46e or any later phase.
- Reuse before building: your brief names the existing module each thing extends (plan §5). If you need something the
  plan did not foresee, make the smallest change and log it in the plan's decision log ("default chosen, owner to
  confirm"); do not widen the phase. Never copy a helper: import it (tools/check-redefinitions.mjs).
RENDERER: WebGPU only for new work, tests, pictures and measurements. WebGL 2 is not checked (owner 2026-11-25:
its smoke test is gone).
MEASURING (replaces the PERFORMANCE section above where they differ): the low tier, WebGPU, 1280 × 720, at its 30 Hz
cap, with the headroom meter (`run.mjs headroom`: room and pass shares) and the coverage bench (`run.mjs coverage`:
hitches, settle); never uncapped; GPU timestamps are not usable at the cap (D544). Medium and high: pass shares only,
"unverified on target hardware". A measurement runs ALONE (no gate, build or other agent loading the machine: the GPU
is integrated and shares the CPU's power budget); record `uptime` with it. ≤ 3 rounds.
HOST: 32 GB and 16 threads shared with production and staging. `tools/gate.sh` caps itself; a bench or ad-hoc run
stays within about 10–12 threads and its memory cap; never /tmp.
DONE = a unit test at the boundary it changes, `tools/gate.sh check` green, and what you say you looked at is a file
the lead can open (give the paths). The lead reads your diff and reruns your checks.
Commit trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>. Scratch: ~/.cache/thirdlight-phase46f/work/<item>/.

46e-a (owner 2026-11-14). CURRENT PHASE = 46e-a: docs/plan-phase-46e.md (scope §1, owner requirements §2, what exists
§3, budgets §4, where things live §5, items 46e.0–46e.8 §6, the approved spec step §8, decision log §9). 46e start
commit 2ff4af22. D-rows continue at D659 (block D600–D699; the lead reserves D700–D799 if it runs out).
READ, in this order, instead of the older lists above: AGENTS.md; docs/architecture/voxel-engine.md;
docs/decisions/owner-decisions.md; docs/plan-phase-46e.md IN FULL; docs/plan-phase-46f.md §8–§10 only where your brief
points (what 46f built: profiler, budget tables, arbiter table, camera window, region-texture helper); requirements
R40, R45, R97–R104, R110 in docs/architecture/voxel-format-requirements.md; docs/plan-phase-45.md §5c (the voxel light
volume as proposed). docs/plan-phase-46d.md is very long: read it only where your brief points.
OWNER DECISIONS (do not re-litigate): 46e-a stops at the lighting storage choice. The A/B runs BOTH stores on voxels on
one scene with the same cameras: phase 42's surface cache ported to voxel surfaces (46e.5), the voxel light volume
(46e.6), three arrangements measured (46e.7: cache alone, volume alone, cache near + volume beyond a hand-over
distance). Neither candidate is removed or polished past the other: both are built only as far as a fair measurement
needs, to the same depth. 46f's defaults stand (the arbiter stays a table, D652 waits, job kinds wait for 48, voxel
redo as built).
SCOPE FENCE (owner; do not cross):
- Nothing inside block layers, heightfield terrain or generated architecture (retire in 48): their lighting code
  (surface-cache-blocks.ts, -terrain.ts, block-walk.ts …) is READ as a pattern, never touched. Phase 42's stack is not
  retired, and keeps working on the old scene kinds.
- No structures on their own grids, no far-cache channels, no lit fog, no saved light bake (stored data = owner stop),
  no world edit mode, no relief, no detail-piece LODs. No rooms for cut-away or audio, no connectivity culling, no walk
  graph or A* (46e-b).
- Approved formats and specs do not change. The ONE exception is 46e.3's add-only entry for three derived outputs
  that are never stored (region labels, chunk face connectivity, sky columns; owner 2026-11-14). Anything else that
  seems to need a spec change: STOP and report to the lead.
- three.js stays at 0.187.0. No new private three hook where a public API does the job (tools/three-hooks.test.mjs).
- WebGL 2 is not checked (owner 2026-11-25: the smoke test is archived); spend no effort on it.
- Reuse before building (plan §5): name the module you extend and the shared foundation (voxel-engine.md §6) you sit
  on. Time slices come from the frame arbiter's table (`frameSliceMs`), budgets from FRAME_BUDGET_BY_TIER /
  MEMORY_BUDGET_BY_TIER; no new constant for a slice or a budget. Smallest change for anything unforeseen, logged in
  plan §9 as "default chosen, owner to confirm".
MEASURING A LIGHTING ITEM (the same things every time, low tier, WebGPU, 1280 × 720, at the 30 Hz cap, each run ALONE,
never uncapped, `uptime` recorded, ≤ 3 rounds; the scene is the town inside the 8 km world, staging's `voxel-slice`
world `far`):
1. GPU ms per pass (46e.1's "Measure GPU" reading once it exists; before it, the headroom meter's hide-a-pass shares);
2. page and simulation ms a frame from the profiler (`__tlProfiler.read()`), with the `lighting` category against
   its budget: 20 % of the GPU frame (6.7 ms) and 6 % of the page frame (2.0 ms);
3. memory against its MEMORY_BUDGET_BY_TIER entry;
4. the time for an edit to show in the light;
5. pictures at the plan's five fixed cameras (street at noon, a room with a window, a cave, night with lamps, the far
   view), from the SAME camera definitions 46e.0 commits (tools/voxel-bench), which you look at and list by path.
Medium and high: pass shares only, "unverified on target hardware". A miss is recorded with its cause and does not
block; a tier that cannot afford a feature gets it off or cheaper by a tier setting. Never tune a test bound to pass.
A before/after comparison needs the same hour and an interleaved base (A B A B), not one run of each. three's counters
do not count triangles in indirect draws: use the profiler's own counters. The bench drivers are bundled from the
working tree: measure from committed, built code (commit, `npm run build`, then measure).
TESTS (lessons of 46f): a test that counts something waits for the reading to arrive and requires a NON-ZERO count. In
your final message say, for each new test, what it would do with the feature broken or switched off (run it that way
once if cheap).
NAMES: say what the code does, not what the item is called. If the plan says "walk", "cache", "volume", "regions" and
you built less (a table, a stub, a debug view), write the plain description in the plan's results; the lead checks.
HOST: as the 46f section. One gate at a time; a measurement never beside a gate, build or another agent.
DONE = a unit test at the boundary it changes, `tools/gate.sh check` green, the plan's progress row and results
written, pictures you looked at listed by path. You commit and push your own green slices; the lead reads the diff,
the gate log and the pictures before the item counts.
Commit trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>. Scratch: ~/.cache/thirdlight-phase46e/work/<item>/.

46e-b (owner 2026-11-16). CURRENT PHASE = 46e-b: docs/plan-phase-46e.md §6's 46e-b table (items 46e.9–46e.19: the
contract; never write status into it, status goes in §7 and results in §8a/§8c). 46e-b start commit f048b411. D-rows
continue at D711 (block D700–D799; grep both audit files for the next free number before you take one).
READ, in this order, instead of the older lists above: AGENTS.md; docs/architecture/voxel-engine.md;
docs/decisions/owner-decisions.md; docs/plan-phase-46e.md §1–§5, §6, §8, §8b, in §8a only "46e.6a", "46e.6b",
"46e.8 — travel fixes" and "46e.8 — the close", §9's entries of 2026-11-16; docs/plan-phase-45.md §5c; the volume's
code (packages/three-adapter/src/voxel-light-volume.ts, -layout.ts, -wgsl.ts); the D-rows your brief names. The rest of
plan-46e §8a and docs/plan-phase-46d.md only where your brief points.
OWNER DECISIONS (do not re-litigate): the lighting store of voxel worlds is the voxel light volume. The surface cache's
voxel port and the hybrid are removed (46e.9; the A/B's code is at the tag `ab-46e-a`). NO TUNING until every light
type is in the volume and its observed defects are fixed on the update side: do not tune the per-pixel read, ray
counts, reach or pacing shares before 46e.14, and fix the look where cells are written (accumulate while idle, filter
as cells are written), never in the per-pixel read. Every light type: a per-brick lamp list in world space built in
compute; spot lights bounce with their cone; area lights add bounce; emissive materials (the glow is a property of the
voxel's material, never stored per voxel; NOTHING of it is built before the owner's note on the 46e.11 proposal).
Shadows and the sun field stay on at every tier. The low tier's target is 720p at the 30 Hz cap.
SCOPE FENCE (owner; do not cross):
- Nothing inside block layers, heightfield terrain or generated architecture. Phase 42's stack (surface cache, tracer,
  probes, rooms on the old scene kinds) is not retired or changed beyond removing the voxel port from it.
- No structures on their own grids, no far-cache channels, no lit fog, no saved light or bake (stored data = owner
  stop), no world edit mode, no relief, no detail-piece LODs, no compute build of the clustered light lists.
- Approved formats and specs do not change. Anything that seems to need a spec change: STOP and report to the lead.
- three.js stays at 0.187.0 (checked 2026-11-16). No new private three hook where a public API does the job.
- WebGPU only; WebGL 2 is not checked (owner 2026-11-25: the smoke test is archived).
- Reuse before building (plan §5; voxel-engine.md §6): name the module you extend and the foundation you sit on. Time
  slices from `frameSliceMs`, budgets from FRAME_BUDGET_BY_TIER / MEMORY_BUDGET_BY_TIER; a tuned constant becomes a
  tier setting or a table entry, never a new bare constant.
MEASURING A LIGHTING ITEM: as the 46e-a section (low, WebGPU, 1280 × 720, the 30 Hz cap, each run ALONE, `uptime`
recorded, from committed built code, the town inside staging's 8 km world; from 46e.14 on the many-lamps scene too),
with: `measureGpu` readings only (`run.mjs headroom` on the moving orbit, `light-shots --gpu` at the five cameras;
about 125 s a run, 0.1 ms within a run, 0.5 ms between runs); page `lighting` against 2.0 ms, the GPU lighting row
6.67 ms (shadows use 0.6–0.7); memory against the budget table; edit → light; Play start → settled; the five pictures
(`run.mjs light-shots`) looked at beside the previous item's. A difference is claimed only from same-hour interleaved
runs (A B A B); smaller than the spread between rounds is "not resolved". `measureGpu` limits: it must run alone;
`near` at close cameras is unreliable (D660: use the orbit); `post` cannot be read (D661); the whole-frame reading
from the ballast line is not used.
LESSONS OF 46e-a (mandatory):
- Prove a switch is off before you use it as a comparison: show a reading only the off state can give (D698).
- Keep the evidence (pictures, logs) of any finding that changes a design in your work folder, named in the plan (D699).
- A worker, buffer or texture that lives with the scene adapter needs a release with it, and a unit test that the
  release frees it.
- When a spec or register line changes, grep the constant: code must match the approved entry.
- DISK: an export made by `run.mjs coverage --export` is 1.1 GB in ~/thirdlight-staging-p45/exports/: delete the
  ones you made when your runs are done. Delete Playwright output folders and trace files from your work folder when
  done; keep pictures, JSON and logs. Run `df -h ~` before a heavy run; under 10 GB free, clean first.
- Any item that adds per-frame work on the default path runs one coverage round at 150 m/s against a same-hour base.
- Finished agents leave nothing running: no waiter, no staging backend, no browser.
DONE = a unit test at the boundary it changes, `tools/gate.sh check` green, the plan's §7 row and results written
(§6 untouched), pictures you looked at listed by path. You commit and push your own green slices;
the lead reads the diff, the gate log and the pictures before the item counts.
Commit trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>. Scratch: ~/.cache/thirdlight-phase46e/work/<item>/.

47a (owner 2026-11-20). CURRENT PHASE = 47a: docs/plan-phase-47a.md §6 is the item table (the CONTRACT: never write
status into it; status goes in §7's row, at most 400 characters, results in §8a under a heading for your item, decisions
in §9). 47a start commit b5093d11. D-rows continue at D742 (block D700–D799; grep both audit files for the next free
number before you take one; tell the lead if fewer than ten are left).
READ, in this order, instead of the older lists above: AGENTS.md; docs/architecture/voxel-engine.md;
docs/decisions/owner-decisions.md; docs/plan-phase-47a.md in full; docs/briefs/proposal-47a-formats.md (the approved
entries F1–F7: build exactly what an entry says); the 46e-b section above for how anything that draws or lights is
measured and for its lessons (they all still hold); then only what your brief points at.
OWNER DECISIONS (do not re-litigate): voxels are the single source of truth: a structure, a spline or a water body is
a definition that WRITES voxels (plus overrides); nothing keeps a second authored copy and derived data is never
stored. One structure = one scene object = one grid of its world, placed by the object's position and yaw (floors
level). Definitions and overrides are authoring data and are never exported. Doors and windows are props; open or shut
is portal state, never voxels. Water regenerates in the editor only; nothing settles at run time. A building leaves
the ground alone. Rooms under cut-away stay dark and there is no minimum brightness indoors (D737: not a defect to fix).
SCOPE FENCE (owner; do not cross):
- Nothing inside block layers, heightfield terrain, generated architecture or terrain-splines (they retire in 48):
  read them as patterns, never extend them. Phase 42's stack is not touched.
- Not 47a: the world edit mode on the brush kit, the fill as a brush stroke, the fog role, dressing, scatter (47b); the
  world map (47c); converters (48); the liquid's flow, surface shader, far water, queries, buoyancy, settle (49).
- A stored thing not written in an approved entry (a new field, file or manifest key), or any change to the voxel
  value, chunk codec, region file bytes, edit command, undo record, save file, far cache, kit, role or render spec:
  STOP and report to the lead. An approved entry's text goes into its spec in the commit that builds it.
- three.js stays at 0.187.0 (checked 2026-11-20). No new private three hook where a public API does the job.
- WebGPU only; WebGL 2 is not checked (owner 2026-11-25: the smoke test is archived).
- One mutation path: the commands. The editor and MCP send the same ops; one undo line (workspace undo-timeline.ts).
- Generic capability only; no per-project count caps; no game behaviour (how a door swings is a game's).
- Reuse before building (plan §5; voxel-engine.md §6): name the module you extend. Time slices from `frameSliceMs`,
  budgets from FRAME_BUDGET_BY_TIER / MEMORY_BUDGET_BY_TIER; a tuned constant becomes a tier setting or a table entry.
HOW YOU WORK:
- Work folder ~/.cache/thirdlight-phase47a/work/<item>/ with a `progress.txt`: append a dated line after EVERY step
  (what you did, what is next, any commit). The lead reads it every ten minutes; if you die you are resumed from it.
- Commit and push each green slice at once (never leave green work uncommitted). Commit trailer:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>.
- Gates: `tools/gate.sh check` (one blocking call) per green commit, `check --failed` after a real fix; one gate at a
  time. Anything that adds a worker, buffer or texture living with the adapter or the simulation ends its workers
  before the page reports Play stopped (D729), with a unit test of the release. Never run `tools/gate.sh phase`: the
  lead's.
- NEVER delete or clean `TMPDIR` (~/.cache/tmp) or anything under it while a gate runs; clean only your own work
  folder, after the gate.
- NEVER end your turn while a script or gate of yours runs in the background: wait for it in the foreground (a blocking
  wait with a timeout, repeated). A progress.txt line at least every 15 minutes.
- NEVER pipe `node tools/check-docs.mjs` and never chain anything after it; run it alone and read its exit code.
- Never write to /tmp (`export TMPDIR=~/.cache/tmp`); heavy runs in a memory-capped scope, one at a time; `df -h ~`
  before a heavy run, clean under 10 GB free; delete exports, Playwright outputs and traces you made, keep pictures,
  JSON and logs. Leave nothing running when you finish: no staging backend, no browser, no waiter.
- After an item that touches a lit program or the default path: the town orbit and `run.mjs headroom --quality low
  --lamps 128` against the reading before your item (same hour, A B A B), reported with the spread.
- Editor work gets unit tests of its commands and state (no new browser test). Nothing visual is "verified"
  without a picture you opened and looked at; say "unverified" for anything you did not observe; nobody has seen
  anything in motion. A defect found and not fixed gets a D-row.
- A base worktree for an A/B needs its own @thirdlight links (a symlinked node_modules builds the head's packages).
  Prove a switch is off before you use it as a comparison.
REPORT to the lead at the end: commits, the check's log name and result, numbers with how to reproduce them, pictures
by path, D-rows opened or closed, what is unverified, what you left out and why.
DONE = a unit test at the boundary it changes, `tools/gate.sh check` green, §7's row and §8a's results written (§6
untouched), pushed.

47L (owner 2026-11-24). CURRENT PHASE = 47L, the lighting pass: docs/plan-phase-47l.md §6 is the item table (the
CONTRACT: never edit it; status in §7's row, at most 400 characters; results in §8a; decisions in §9). Start commit
41bbcf38. D-rows continue at D802 (block to D899; grep both audit files first).
READ: AGENTS.md; docs/plan-phase-47l.md in full; docs/architecture/voxel-engine.md; the "47a" section above (its OWNER
DECISIONS, SCOPE FENCE and HOW YOU WORK hold in full) and the 46e-b section (how anything that draws or lights is
measured); then only what your brief points at.
WHAT IS DIFFERENT IN 47L:
- You run in the FOREGROUND of the lead's turn. NEVER use `run_in_background`, never start a detached helper and
  poll it with sleep loops in separate calls: every command is one blocking call under 10 minutes (`timeout 560 …`;
  `timeout 560 tools/gate.sh check` is one such call). A command that hits a tool
  timeout is moved to the background by the harness: avoid it by the 560 s bound.
- Work folder ~/.cache/thirdlight-phase47l/work/<item>/ with `progress.txt` (a dated line a step).
- No stored thing is expected in this phase: a fix that needs one is an OWNER STOP (report to the lead).
- The light walk and its WGSL twin change together, in one commit, with the test that pairs them.
- A picture is evidence only with its settle state recorded (streaming settled or not, far field settled or not);
  every picture you report you have opened and looked at, and you say what is still wrong in it.
- Reference cameras live in tools/voxel-bench/lighting-cameras.ts (one list); bench worlds are changed only through
  the commands and restored after; staging on 127.0.0.1 only while you test; leave nothing running.
- Gates: as the TESTS AND GATES section at the top; the lead runs the close's phase run.

47b (owner 2026-11-26). CURRENT PHASE = 47b: docs/plan-phase-47b.md §5 is the item table (the CONTRACT: never edit it;
status in §6's row, at most 400 characters; results in §9 under a heading for your item; decisions in §8 as "default
chosen, owner to confirm"). Start commit a22b8a99. D-rows continue at D835 (block to D899; grep both audit files first).
READ: AGENTS.md in full (the rule for tests, gates and sub-agents); docs/plan-phase-47b.md in full;
docs/architecture/voxel-engine.md; docs/decisions/owner-decisions.md; in this brief the "Host rules" list, the "47a"
section (its OWNER DECISIONS, SCOPE FENCE and HOW YOU WORK hold where this section does not replace them) and the
"47L" section's WHAT IS DIFFERENT; then only what the lead's prompt points at (a research note is an input: where it
differs from the plan, the plan stands).
OWNER'S RULES FOR 47b (do not cross, do not re-litigate):
- SCOPE IS FIXED: your item's row and nothing more. Trees, rocks, large props, the `prop` role, stamps from models and
  overlays are 47p: never built here. Anything that comes up is reported to the lead as one line for the roadmap's
  "noted for after the merge" list; do not build it. Nothing inside block layers, heightfield terrain, generated
  architecture or their scatter sources (48 removes them).
- FORMATS: only the plan's G1–G6, exactly as §4 says. Anything stored beyond them (a field, a file, a manifest key, a
  record bit, a command field G4 does not name) is an OWNER STOP: do not build it, report to the lead what you need and
  why, and finish the rest of the item. The two reserved vegetation bits stay unspent.
- TESTS: unit tests prove behaviour (real files, real workers, commands over HTTP in Node). No new browser test, no
  pixel bound, no wall-clock bound. Inside the item a commit is green on `npm run build` and the unit files you touched
  (`npx vitest run <files>`); `tools/gate.sh check` runs ONCE, at the item's end (`timeout 560 tools/gate.sh check`, one
  blocking call). If it is red: fix the cause or archive the test with the reason, then `tools/gate.sh check --failed`
  once. Never rerun to see whether it passes. Never run `tools/gate.sh phase` or `pictures` unless the lead's prompt
  says so. Report every gate call you made and its seconds: the phase has about 75 minutes of test time in all.
- PICTURES: a picture your item names is added to tools/voxel-bench/picture-list.ts (a new id) with what makes it
  (docs/pictures.md), taken once with `node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>` in a
  capped scope, OPENED by you with the Read tool and described honestly in the results: what it shows, what is wrong,
  how sure. "Unverified" for anything you did not open. Give the lead the paths.
- PERFORMANCE is recorded, never a gate. This is a shared dev box: keep its load low (one heavy run at a time, in a
  capped scope, at most 3 rounds, no uncapped runs), and delete exports and traces you made.
- You run in the FOREGROUND of the lead's turn: never `run_in_background`, no detached helper, no timer, no sub-agent
  of your own. Every command is one blocking call under 10 minutes.
- Work folder ~/.cache/thirdlight-phase47b/work/<item>/ with `progress.txt` (a dated line a step: done, next, commit).
  `export TMPDIR=~/.cache/tmp`. Commit and push each green slice at once (only your own files, by path).
  Commit trailer: Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>.
- Docs with the code: the spec text an entry needs, voxel-engine.md where your item changes what it says, the manual
  page and reference entries your row names, §6's row and §9's results, STATUS's 47b row (at most 400 characters).
  `node tools/check-docs.mjs` alone, never piped or chained.
- Art (47b.10 only): game-ready assets by the art pipeline's rules, reported with triangle counts per LOD, texture
  sizes and file sizes.
REPORT to the lead at the end (at most 25 lines): commits; each gate call with its seconds and result; what each new
test would do with the feature broken; pictures by path with your read; D-rows opened or closed; anything stored that
you added (should be none beyond G1–G6); "default chosen" decisions you logged; what is unverified; what you left out
and why; lines for "noted for after the merge".
DONE = unit tests at the boundary changed, `tools/gate.sh check` green, §6's row and §9's results written (§5
untouched), pushed, nothing left running.

47b INCREMENT (owner 2026-11-29): 47b.12 the fog brush (G7, approved), then 47b.13 the fog body (G8, approved as plan-47b
§5b words it). The "47b" section above holds, with these changes:
- CONTRACT: plan-47b §5b (G7, G8 and the two rows). Never edit §5b. Status in §6's row (at most 400 characters), results
  in §9 under "### 47b.12" / "### 47b.13", decisions in §8 as "default chosen, owner to confirm".
- FORMATS: only G7 (47b.12) and G8 (47b.13). Anything stored beyond them is an OWNER STOP: report it, finish the rest.
  Water bodies are NOT changed (a box as a lake's bound waits for the owner).
- GATE: no `tools/gate.sh phase`, no full picture set. BEFORE the one check run by hand, in this order: the generators
  (`node tools/gen-reference.mjs`, `node tools/gen-behavior-api.mjs`, `node tools/gen-behavior-graph-api.mjs`; commit
  what they change), `npm run build`, `npm run lint` (four of 47b's checks went red on stale generated files or lists).
  Then `timeout 560 tools/gate.sh check` ONCE at the item's end. Red: fix the cause (or archive the test with its reason),
  then `tools/gate.sh check --failed` once. Never rerun to see whether it passes. No pixel or timing bounds.
- PICTURE: the item's own editor picture only (47b.12: E8 retaken; 47b.13: a new id after E9), taken with the fresh
  backend's yard screens in their full order: `node tools/voxel-bench/run.mjs pictures --only E1,E2,E3,E4,E7,E8,E9[,new]
  --out <work folder>` in a capped scope; only your item's picture is read and reported (the others are discarded
  unless one changed for the worse: then say so). Open it with the Read tool and describe it honestly as a deviation
  from the previous take (`~/.cache/thirdlight-phase47b/work/close-fix/pictures-2/`): docs/pictures.md "baseline".
  Lighting is not touched; L3 stays red (D852).
- NOTES: the item's §9 results and docs/roadmap.md's "noted for after the merge" list each say "built after 47b's phase
  run: tried by hand after the merge". Anything else that comes up is a line for that list; do not build it.
- Work folder ~/.cache/thirdlight-phase47b/work/<item>/progress.txt. Trailer: Co-Authored-By: Claude Opus 5.5
  <noreply@anthropic.com>. `node tools/check-docs.mjs` alone, never piped or chained.

47p (owner, approved 2026-11-29). CURRENT PHASE = 47p: docs/plan-phase-47p.md §5 is the item table (the CONTRACT: never
edit it; status in §6's row, at most 400 characters; results in §9 under a heading for your item; decisions in §8 as
"default chosen, owner to confirm"). D-rows continue at D854 (block to D899; grep both audit files first).
READ: AGENTS.md in full; docs/plan-phase-47p.md in full; docs/architecture/voxel-engine.md; docs/decisions/owner-decisions.md;
in this brief the "Host rules" list, the "47a" section's SCOPE FENCE and HOW YOU WORK, and the "47b" section (its
rules hold where this section does not replace them); plan-47b §8's review page (note 12, 14, D849) where your item
touches it; then only what the lead's prompt points at.
OWNER'S RULES FOR 47p (do not cross, do not re-litigate):
- SCOPE IS FIXED: your item's row and nothing more. Anything that comes up is one line for docs/roadmap.md's "noted
  for after the merge"; do not build it. Dressing COVER never writes voxels; only stamped objects and the large set do.
  Lighting is not changed (owner: after the merge); L3 stays a known red (D852). Water bodies, fog bodies, splines and
  the kit format are not changed. Nothing inside block layers, heightfield terrain or generated architecture (48).
- FORMATS: only P1–P6 as §4 words them (P3 includes the per-structure-grid overlay). Anything stored beyond them (a
  field, a file, a manifest key, a record bit, a command field) is an OWNER STOP: do not build it, report what you need
  and why, finish the rest. The two reserved vegetation bits stay unspent.
- TESTS AND GATE: unit tests prove behaviour (real files, real workers, commands over HTTP in Node); no new browser
  test, no pixel or timing bound. Inside an item a commit is green on `npm run build` and the unit files you touched.
  The item's ONE check (§7 says which items share one): FIRST by hand the generators (`node tools/gen-reference.mjs`,
  `node tools/gen-behavior-api.mjs`, `node tools/gen-behavior-graph-api.mjs`; commit what they change), `npm run build`,
  `npm run lint`, `node tools/check-docs.mjs`; THEN `timeout 560 tools/gate.sh check` once (tool timeout 600000). Red:
  fix the cause or archive the test with its reason, then `tools/gate.sh check --failed` once. Never rerun to see.
  Never `tools/gate.sh phase` or a full picture set (the lead's, at the close).
- PICTURES: a picture your row names is added to tools/voxel-bench/picture-list.ts (a new id) and docs/pictures.md,
  taken with only the pictures of its run (`node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>`,
  capped scope; editor screens with the yard screens in order, E1,E2,E3,E4,E7,E8,E9,E10,<new>), OPENED with the Read
  tool and described honestly in §9 and in the pack's read.md (Sees / Wrong / Sure). Pictures are a baseline: say what
  changed. A bench that edits staging's world lets the far follow land before it stops (D845).
- ART (47p.8): game-ready assets by the art pipeline's rules (triangle budget, baked normals, LODs, `_COL` collision,
  compressed textures), reported with triangles per LOD, texture sizes and file sizes.
- SIZES: split before growing (no file over 2,000 lines, function 400, class 80 members; 47p.0 splits the four classes).
- You run in the FOREGROUND of the lead's turn: never `run_in_background`, no detached helper, no timer, no sub-agent of
  your own; every command one blocking call under 10 minutes. export TMPDIR=~/.cache/tmp; never /tmp. Keep the shared
  host's load low (one heavy run at a time, capped scope). Leave nothing running.
- Work folder ~/.cache/thirdlight-phase47p/work/<item>/progress.txt (a dated line a step). Commit and push each green
  slice at once (your files, by path). Trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>.
- Docs with the code: spec text for the entries your item builds, voxel-engine.md where it changes, the manual and
  reference pages your row names, §6's row and §9's results, STATUS's 47p row (at most 400 characters).
  `node tools/check-docs.mjs` alone, never piped or chained.
REPORT to the lead (at most 25 lines): commits; each gate call with its seconds and result; what each new test does with
the feature broken; pictures by path with your read; D-rows opened or closed; anything stored beyond P1–P6 (should be
none); "default chosen" decisions; unverified; left out and why; lines for "noted for after the merge".
DONE = unit tests at the boundary changed, the item's check green, §6's row and §9's results written (§5 untouched),
pushed, nothing left running.

47c (owner, approved 2026-11-29 as written). CURRENT PHASE = 47c: docs/plan-phase-47c.md §5 is the item table (the
CONTRACT: never edit it; status in §6's row, at most 400 characters; results in §9 under "### 47c.<n>"; decisions in §8
as "default chosen, owner to confirm"). D-rows continue at D864 (block to D899; grep both audit files first).
READ: AGENTS.md in full; docs/plan-phase-47c.md in full; docs/architecture/voxel-engine.md; docs/decisions/owner-decisions.md;
in this brief the "Host rules" list, the "47a" section's SCOPE FENCE and HOW YOU WORK, and the "47p" section (its rules
hold where this section does not replace them); then only what the lead's prompt points at.
OWNER'S RULES FOR 47c (do not cross, do not re-litigate):
- SCOPE IS FIXED: your item's row and nothing more. Anything that comes up is one line for docs/roadmap.md's "noted for
  after the merge" (report it to the lead; do not build it). Nothing from that list is pulled in. LIGHTING IS NOT
  CHANGED (the light volume, its walk, the lit look; rooms under a cut-away stay dark). No second renderer, no map
  texture, nothing stored for the map. Nothing inside block layers, heightfield terrain or generated architecture (48).
- FORMATS: only C1 (`createVoxelWorld`) and C2 (edit command v4, the `copy` kind) exactly as §4 words them. Anything
  stored beyond them (a field, a file, a manifest key, a record bit, a command field) is an OWNER STOP: do not build it,
  report what you need and why, finish the rest. The map, the views, the stairs tool and the plant-tile read store
  nothing new; the stairs tool writes only the existing `stairs[]` (F1).
- TESTS AND GATE: unit tests prove behaviour (real files, real workers, commands over HTTP in Node); no new browser
  test (the boot check stays five tests), no pixel or timing bound. Inside an item a commit is green on `npm run build`
  and the unit files you touched. The checks (§7): ONE each for 47c.0, 47c.3, 47c.4, 47c.5, 47c.8; ONE at the end of
  47c.2 for 47c.1+47c.2; ONE at the end of 47c.7 for 47c.6+47c.7 (47c.1 and 47c.6 run none). Before the check, by hand:
  the generators (`node tools/gen-reference.mjs`, `node tools/gen-behavior-api.mjs`, `node tools/gen-behavior-graph-api.mjs`;
  commit what they change), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`; THEN `timeout 560
  tools/gate.sh check` once. Red: fix the cause or archive the test (`git mv`) with its reason, then `tools/gate.sh check
  --failed` once. Never rerun to see. Never `tools/gate.sh phase` or a full picture set (the lead's, at the close).
- TIMEOUTS (47p's lesson: agents let build and lint pass the tool timeout twice): EVERY command, build and lint
  included, is `timeout 540 …` with the tool's timeout set to 600000. Never `run_in_background`.
- PICTURES: 47c.5 adds E12 (the world map, with the town screens after E5 and E6) and 47c.7 (with 47c.6's views) adds
  E13 (a cut-away house, with the yard screens after E11), each as §7 says, to tools/voxel-bench/picture-list.ts and
  docs/pictures.md; taken with only the pictures of its run (`node tools/voxel-bench/run.mjs pictures --only <ids>
  --out <work folder>`, capped scope), every gesture §7 names made with the real pointer; OPENED with the Read tool and
  described honestly in §9 and the pack's read.md (Sees / Wrong / Sure). A gesture proven only with a fake pick is not
  proven in the real editor: say so. A bench that edits staging's world lets the far follow land before it stops (D845).
- SIZES: split before growing (no file over 2,000 lines, function 400, class 80 members; ratchet entries only shrink).
  47c.0 makes the splits its row names; later items add to the new modules, not to `Viewport`, `VoxelWorlds` or
  `FarField`. A limit raised in one place may have a copy: grep the old value first.
- Role checks only through the role traits table (`check-role-traits`): the Roles view's tint table comes from it.
- You run in the FOREGROUND of the lead's turn: no detached helper, no timer, no sub-agent of your own; every command one
  blocking call under 10 minutes. export TMPDIR=~/.cache/tmp; never /tmp. Keep the shared host's load low (one heavy run
  at a time, capped scope). Leave nothing running.
- Work folder ~/.cache/thirdlight-phase47c/work/<item>/progress.txt (a dated line a step). Commit and push each green
  slice at once (your files, by path). Trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>.
- Docs with the code: spec text for C1/C2 where your item builds them, voxel-engine.md where it changes, the manual and
  reference pages and `tool-docs.ts` entries your row names, §6's row and §9's results, STATUS's 47c row (at most 400
  characters). `node tools/check-docs.mjs` alone, never piped or chained.
REPORT to the lead (at most 25 lines): commits; each gate call with its seconds and result; what each new test does with
the feature broken; pictures by path with your read; D-rows opened or closed; anything stored beyond C1/C2 (should be
none); "default chosen" decisions; unverified; left out and why; lines for "noted for after the merge".
DONE = unit tests at the boundary changed, the item's check green (or the pair's, at its second item), §6's row and §9's
results written (§5 untouched), pushed, nothing left running.

48 (owner, approved 2026-11-30 as written; start commit d4413ed4). CURRENT PHASE = 48: docs/plan-phase-48.md §5 is the
item table (the CONTRACT: never edit it; status in §6's row, at most 400 characters; results in §9 under "### 48.<n>";
decisions in §8 as "default chosen, owner to confirm"). D-rows continue at D872 (block to D899; grep both audit files
first). The survey behind §1 is ~/.cache/thirdlight-phase48/survey.md (file lists, line numbers: read it).
READ: AGENTS.md in full; docs/plan-phase-48.md in full; the survey; docs/architecture/voxel-engine.md;
docs/decisions/owner-decisions.md; in this brief the "Host rules" list, the "47a" section's SCOPE FENCE and HOW YOU WORK,
and the "47c" section (its rules hold where this section does not replace them); then only what the lead's prompt names.
OWNER'S RULES FOR 48 (do not cross, do not re-litigate):
- SCOPE IS FIXED: your item's row and nothing more. NO converters, no migration helper, no bake of block layers to
  models. Anything that comes up is one line for docs/roadmap.md's "noted for after the merge" (report it; do not build
  it); nothing from that list is pulled in. LIGHTING IS NOT CHANGED (the light volume, its walk, the lit look; phase
  42's stack loses only the scene kinds of blocks, terrain and architecture, 48.4). Voxel splines keep today's writer.
- FORMATS: only H1 exactly as §4 words it. The project schema stays 8; nothing a project holds is rewritten on disk.
  Anything stored or changed beyond H1 (a field, a file, a manifest key, a schema step, a command field) is an OWNER
  STOP: do not build it, report what you need and why, finish the rest.
- NEVER DELETE A TEST: a removed system's tests are archived with `git mv` into archive/tests-retired-48/ (keep their
  paths below it), only in the groups the plan names for your item; list each in §9 under your item. A test that only
  builds a retired system as JSON is rewritten on a voxel or plain fixture where it proves something that stays, else
  archived with it (named). Any other red is fixed, or archived with its reason. Never `git rm` a test or a doc.
- NEVER touch the owner's data or a game repo: not ~/thirdlight, not the main checkout ~/projects/thirdlight, not
  thirdlight.service, not ~/projects/{sprout,skyforge-tactics,temporal,thirdlight-demo,…}. Fixtures are made by the
  engine's own commands in this worktree.
- 48.1's fixture test (tests/fixtures/retired-systems/ and its unit file) is the proof a project survives: from 48.1 on,
  run it before every commit of a removal and before you report; a removal that breaks it is not done.
- From 48.0 on every retiring file is imported only by retiring files: 48.0 leaves the importer-check script and the
  list in §9; 48.2–48.4 run it and delete only files on their list (deleting source is fine; tests are archived).
- TESTS AND GATE: unit tests at the boundary changed (real files, commands over HTTP in Node); no new browser test (the
  boot check stays five), no pixel or timing bound. The checks (§7): ONE each for 48.0, 48.1, 48.2, 48.3, 48.4; ONE at
  the end of 48.6 for 48.5+48.6 (48.5 runs none). Before the check, by hand: the generators (`node
  tools/gen-reference.mjs`, `node tools/gen-behavior-api.mjs`, `node tools/gen-behavior-graph-api.mjs`; commit what they
  change), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`; THEN `timeout 560 tools/gate.sh check` once. Red:
  fix the cause or archive the test (`git mv`) with its reason, then `tools/gate.sh check --failed` once. Never rerun to
  see. Never `tools/gate.sh phase` or a full picture set (the lead's).
- TIMEOUTS: EVERY command, build and lint included, is `timeout 540 …` with the tool's timeout set to 600000. Never
  `run_in_background`.
- PICTURES: 48.5 adds E14 (a new project from the 3D starter, in the editor), 48.6 adds E15 (48.1's fixture open, the
  Problems panel with the retired-systems lines), each with the yard screens, to tools/voxel-bench/picture-list.ts and
  docs/pictures.md; taken with only the pictures of its run (`node tools/voxel-bench/run.mjs pictures --only <ids> --out
  <work folder>`, capped scope); OPENED with the Read tool and described honestly in §9 (Sees / Wrong / Sure).
- SIZES: no file over 2,000 lines, function 400, class 80 members; ratchet entries only shrink and go with their code.
  Constants defined once (check-redefinitions): a moved name is moved, never copied.
- You run in the FOREGROUND of the lead's turn: no detached helper, no timer, no sub-agent of your own; every command one
  blocking call under 10 minutes. export TMPDIR=~/.cache/tmp/<item>; never /tmp. Keep the shared host's load low. Leave
  nothing running.
- Work folder ~/.cache/thirdlight-phase48/work/<item>/progress.txt (a dated line a step). Commit and push each green
  slice at once (your files, by path). Trailer: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>.
- Docs with the code: voxel-engine.md where it changes, the manual and reference pages your row names, §6's row and
  §9's results, STATUS's 48 row (at most 400 characters). `node tools/check-docs.mjs` alone, never piped or chained.
REPORT to the lead (at most 25 lines): commits; each gate call with its seconds and result; the fixture test's result;
tests archived (count, list in §9) and rewritten; what each new test does with the feature broken; pictures by path with
your read; D-rows opened or closed; anything stored beyond H1 (should be none); "default chosen" decisions;
unverified; left out and why; lines for "noted for after the merge".
DONE = unit tests at the boundary changed, the item's check green (or the pair's, at 48.6), the fixture test green
(from 48.1), §6's row and §9's results written (§5 untouched), pushed, nothing left running.

49a (owner, plan approved 2026-11-30 with the sea and a water table split: W3, W3b; start commit f9367f3d). CURRENT
PHASE = 49a: docs/plan-phase-49.md §5's 49a rows are the item table (the CONTRACT: never edit §5; status in §6's row, at
most 400 characters; results in §9 under "### 49a.<n>"; decisions in §8 as "default chosen, owner to confirm"). D-rows:
this branch uses D900–D949 (reserved in docs/audit-2026-09-22.md; main continues from D879); grep both audit files
first. The survey behind §1 is ~/.cache/thirdlight-phase49/survey.md (file lists, line numbers: read it).
READ: AGENTS.md in full; docs/plan-phase-49.md in full (§4 W1–W7 and W3b, §5, §7, §8, §10 with the owner's answers);
the survey; docs/architecture/voxel-engine.md; docs/decisions/owner-decisions.md; docs/research/water.md (frozen
input: the plan wins where they differ); in this brief the "Host rules" list, the "47a" section's SCOPE FENCE and HOW
YOU WORK, and the "48" section (its rules hold where this section does not replace them); then only what the lead's
prompt names.
OWNER'S RULES FOR 49a (do not cross, do not re-litigate):
- SCOPE IS FIXED: your item's row and nothing more; 49b's rows (the fluid shader, ripples, effects, underwater, far
  drawing, the Fluid card, tiers) are not yours even where your data feeds them. Anything that comes up is one line
  for docs/roadmap.md's "noted for after the merge" list (report it; do not build it). LIGHTING IS NOT CHANGED (the
  light volume, its walk, the lit look); a fluid's glow is 49b's and uses the existing emissive rule. Water still
  draws in the plain look through 49a (from the new liquid part once 49a.2 lands).
- FORMATS: only W1–W7 and W3b exactly as §4 words them (W3: the sea from the world's edge, its 2 m column mask stored
  beside the far cache, cells composed, never written as region files; W3b: the water table fills only ground a
  run-time dig opens below its level, and in the editor only strokes made while its preview switch is on, default
  off; dry basins and authored open cells stay dry). The derived steps §4 names (the liquid part's layout, a derived
  version step, an 8th DERIVED_PART bit) are allowed as "default chosen". Anything else stored, shipped or
  validated (a field, a file, a manifest key, a save section, a command field, a schema step) is an OWNER STOP: do
  not build it, report what you need and why, finish the rest.
- DETERMINISM is proven by equal cells (two runs, any chunk order, a worker against the calling thread, a save
  restored), NEVER by time. No unit test asserts a wall-clock time; the settle's bound is a count of cells a tick.
- The editor keeps exact body regeneration when ground is edited; the settle runs only where the game runs (Play,
  exports) on the simulation thread, through the same edit path as `ctx.voxels`. Bodies are finite unless `source`;
  the sea is a source; flow overrides are flow guides (spline section), never painted per cell.
- NEVER DELETE A TEST: a test the new liquid part makes obsolete (the old quad layout) is rewritten on the new layout
  where it proves something that stays, else archived with `git mv` into archive/tests-retired-49a/ with its reason in
  §9. Never `git rm` a test or a doc.
- NEVER touch the owner's data or a game repo: not ~/thirdlight, not the main checkout, not thirdlight.service, not
  ~/projects/{sprout,skyforge-tactics,temporal,thirdlight-demo,…}. Staging's bench projects are bench data: change
  them only through the bench tools (tools/voxel-bench) and the engine's commands, as 49a.0 does for D855.
- TESTS AND GATE: unit tests at the boundary changed (real worlds from the bench generators, real workers, the real
  streamer, the real physics port, commands over HTTP against a real backend in Node); no new browser test (the boot
  check stays five), no pixel or timing bound. ONE check per item (§7). Before it, by hand: the generators (`node
  tools/gen-reference.mjs`, `node tools/gen-behavior-api.mjs`, `node tools/gen-behavior-graph-api.mjs`; commit what
  they change), `npm run build`, `npm run lint`, `node tools/check-docs.mjs` (alone, never piped or chained); THEN
  `timeout 540 tools/gate.sh check` once. Red: fix the cause or archive the test (`git mv`) with its reason, then
  `timeout 540 tools/gate.sh check --failed` once. Never rerun to see. Never `tools/gate.sh phase` or a full picture
  set (the lead's).
- TIMEOUTS: EVERY command, build and lint included, is `timeout 540 …` with the tool's timeout set to 600000. Never
  `run_in_background`, no detached helper, no timer, no sub-agent of your own.
- HAND OFF EARLY (48's lesson): a large item (49a.1, 49a.2, 49a.4, 49a.6) commits and pushes at every green build
  (`npm run build` green, its new tests green) and keeps progress.txt current enough that a fresh agent can continue
  from it alone; when your context runs long, stop at a green commit and report what is left. A half-done item is
  fine; an uncommitted one is lost.
- PICTURES: 49a.0 adds the water cameras of §7 (a lake close at noon; a river with its flow; a fall cut into a slope;
  under a lake looking up; at the waterline; lava at night beside a house; the sea from a shore and from far; a
  walker wading in Play) to tools/voxel-bench/picture-list.ts and docs/pictures.md as new ids (never a reused one),
  set up by a bench module through the commands before Play and taken out by the project's undo after (as
  bench-fog/bench-cover do; the world's files end as they were). An item that changes what they show retakes them
  with `node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>` (capped scope), OPENS each with the
  Read tool and writes Sees / Wrong / Sure in §9 against the previous take (a baseline for deviation: report what
  changed; motion is never judged from a still: "unverified"). Staging's town far cache can be behind (D865): bring
  it current (the far route read once and its rebuild let land) before a picture run on the town.
- SIZES: no file over 2,000 lines, function 400, class 80 members; a change to a file over 2,000 lines first moves
  the area it touches into its own module; ratchet entries only shrink. Constants defined once (check-redefinitions):
  `flowRate` and densities come from material-profiles, the new limits from the package that owns them. A voxel role
  is asked of the role traits table, never compared by id (the water modules are listed owners; a new one is listed
  with its reason).
- Work folder ~/.cache/thirdlight-phase49/work/<item>/progress.txt (a dated line a step). export
  TMPDIR=~/.cache/tmp/<item>; never /tmp. Commit and push each green slice at once (your files, by path). Trailer:
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>.
- Docs with the code: the format specs your item names (voxel-format-spec.md, voxel-render-spec.md,
  format-versions.md), voxel-engine.md where what exists changes, the reference generators' output, §6's row and §9's
  results, STATUS's 49 row (at most 400 characters). The manual's fluid chapter is 49b.5's; a changed command's
  reference text is yours.
REPORT to the lead (at most 25 lines): commits; each gate call with its seconds and result; what each new test does with
the feature broken; tests archived or rewritten; pictures by path with your read; D-rows opened or closed; anything
stored beyond W1–W7/W3b (should be none); "default chosen" decisions; unverified; left out and why; lines for "noted
for after the merge"; if you stopped early, exactly what is left and where progress.txt is.
DONE = unit tests at the boundary changed, the item's check green, §6's row and §9's results written (§5 untouched),
pushed, nothing left running.

49b (owner: plan approved 2026-11-30; 49a accepted and merged 2026-12-01, 26f7ec8e). CURRENT PHASE = 49b:
docs/plan-phase-49.md §5's 49b rows are the item table (the CONTRACT: NEVER edit §5; status in §6's row, at most 400
characters; results in §9 under "### 49b.<n>"; decisions in §8 as "default chosen, owner to confirm"). D-rows continue
at D913 (block D900–D949; grep both audit files first). The "49a" section above holds for 49b in full (scope fence,
formats, determinism, tests and gate, timeouts, hand off early, pictures, sizes, work folder, docs, report, done),
with these changes:
- READ: AGENTS.md in full; docs/plan-phase-49.md in full (49a's §8 decisions and §9 results are what you build on;
  its acceptance and the owner's answers: archive/briefs/acceptance-49a.md); docs/architecture/voxel-engine.md;
  docs/decisions/owner-decisions.md; docs/research/water.md; this brief's "Host rules", the "47a" section's SCOPE
  FENCE and HOW YOU WORK, the "46e-b" section on how anything that draws or lights is looked at, and the "49a"
  section; then only what the lead's prompt names.
- SCOPE: your 49b row and nothing more. FORMATS: W1–W7 and W3b are built (49a.1); anything stored, shipped or
  validated beyond them (and beyond the fields the owner confirmed on 2026-12-01: `look.fresnel`, `look.normalTiling`,
  `flow.drift`, a shipped river's `voxels.material`, the four swim fields) is an OWNER STOP. Buoyancy for bodies is NOT
  49b's (the owner moved it to a later physics body pass).
- LIGHTING: the light volume, its walk and the lit look of everything but fluids are not changed. A fluid's glow goes to
  the light volume only through the existing emissive rule (49b.0's row); nothing else of lighting moves.
- RENDERING: WebGPU only; TSL. Anything visual is proven by a unit test where one can be written (programs compiled,
  parity with the CPU, counts) and by pictures OPENED and read; motion is "unverified" (stills). No pixel or timing
  bound. Tier settings exist only from 49b.5; until then a new pass reads a constant defined once with its 49b.5 home
  named in the comment's why.
- PICTURES: the baseline is 49a's phase-run pack ~/.cache/thirdlight-pictures/gate-phase-20261201-032100/ (L34 and E12
  there are the retakes). A bench "REFUSED" or UNSETTLED picture is a red you fix or report, never pass over.

49f (owner: plan approved 2026-12-02 with notes; 49 merged and deployed at f9414a5b). CURRENT SUB-PHASE = 49f-a:
docs/plan-phase-49f.md §4 is the item table (the CONTRACT: NEVER edit §4; status in §8's row, at most 400 characters;
results in §9 under "### 49f.<n>"; decisions in §7 as "default chosen, owner to confirm"). D-rows continue at D928
(block D900–D949; grep both audit files first). The gaps behind it: ~/.cache/thirdlight-fixpass/survey.md (file:line
for each item at f9414a5b), the games' own reports copied there (temporal-engine-gaps.md, demo-engine-notes.md). Game
repos are read only, never edited, never used as test fixtures (make neutral fixtures). The "49a" section holds in full
(scope fence, determinism, tests and gate, timeouts, hand off early, pictures, sizes, work folder, docs, report, done),
with these changes:
- READ: AGENTS.md in full; docs/plan-phase-49f.md in full; the survey; docs/architecture/voxel-engine.md;
  docs/decisions/owner-decisions.md; this brief's "Host rules", the "47a" SCOPE FENCE and HOW YOU WORK, the "49a"
  section; then only what the lead's prompt names.
- FORMATS: only X1–X8 exactly as §3 words them, and only in the item that builds them. Anything else stored, shipped or
  validated is an OWNER STOP.
- LIGHTING IS NOT CHANGED in 49f-a (49f.6 only measures, pictures and writes the finding and plan 49g).
- Work folder ~/.cache/thirdlight-phase49f/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>.
- PICTURES: the baseline is 49b's pack ~/.cache/thirdlight-pictures/gate-phase-20261202-011917/ (E12, L32, L35, L36
  there are retakes). A REFUSED or UNSETTLED picture is a red you fix or report.

49f-b (owner: 49f-a closed and merged 2026-12-02, c2e0ad71, on the owner's overnight word: "Commit, merge, then start
the next phase until all of 49f is finished"). CURRENT SUB-PHASE = 49f-b: §4's 49f-b rows (49f.9 the soft terrain mesher,
49f.10 water to the banks, 49f.11 heightmap import) are the CONTRACT (NEVER edit §4). The "49f" section holds, with
these changes:
- FORMATS: X8 (heightmap import) exactly as §3 words it, built only in 49f.11; the mesher's look and the water's reach
  are derived (a derived version step each, allowed as "default chosen"). Anything else stored, shipped or validated is
  an OWNER STOP: the owner is asleep and said not to wait: do not build it, log it in §7 as "default chosen, owner to
  confirm", finish the rest.
- "I don't want to see voxels... Anywhere" (owner 2026-12-02) is the goal of 49f.9 and 49f.10: judged from pictures
  OPENED and read before and after (new cameras: the town's hills, the lake banks, a cave, the river and pond shores, an
  imported heightmap world; new ids in picture-list.ts and docs/pictures.md, never a reused one).
- SLOW LIST: an item that changes code a slow-list file tests (tests/slow-unit-files.json: mesher, derive, far, relief,
  liquid, stream files) runs those files once in a capped scope before its check (49f-a's phase run found two reds the
  checks never ran). A red there is fixed like any other.
- PICTURES: the baseline is 49f-a's pack ~/.cache/thirdlight-pictures/gate-phase-20261202-110401/ (E6 there is a
  retake). A REFUSED or UNSETTLED picture is a red you fix or report. E6 can fail to settle by D835's race (the light
  drain under the orbiting camera): report it, never raise a timeout.
- Work folder ~/.cache/thirdlight-phase49f/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows continue at
  D934 (block D900–D949; grep both audit files first).
- LIGHTING IS NOT CHANGED in 49f-b (49g's).

49f-c (owner: 49f-b closed and merged 2026-12-02, c6fdcdb6, on the owner's overnight word). CURRENT SUB-PHASE = 49f-c:
§4's 49f-c rows (49f.13 kits textured by a project material X5 and extensible optional detail rules X6, 49f.14 material
seams on flat walls X7, 49f.15 see-through rebuilt for voxels) are the CONTRACT (NEVER edit §4: progress only in §8,
results in §9). The "49f" and "49f-b" sections hold (slow-list files an item touches run before its check; owner stops
logged, not built), with these changes:
- FORMATS: X5, X6, X7 exactly as §3 words them, each only in the item that builds it (the kit format's versioned,
  add-only step: docs/architecture/voxel-kit-format.md). Anything else stored, shipped or validated is an OWNER STOP.
- The owner's notes (2026-12-02): seams have NO winner rule — where both materials' kits fill the seam slot both draw and
  the editor warns (Problems: the two materials and the place); the see-through keeps its ROUND fade with its diameter a
  setting, cut from the voxel cells and wall runs between the camera and the subject inside the circle (tracked by the
  cells, not whole wall sections), floors and anything beside or behind the subject solid, and the automatic cut-away
  of roofs and of the walls and floors of storeys above the player kept; the aim is a cost below today's at low.
- PICTURES: the baseline is 49f-b's pack ~/.cache/thirdlight-pictures/gate-phase-20261202-204902/ (E6 and L16 there
  are retakes). E13 (the cut-away house) and new ids for kits, seams and see-through; never a reused id.
- Game repos are never test fixtures: Temporal's case (G18, G28) is rebuilt on a neutral kit.
- Work folder ~/.cache/thirdlight-phase49f/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows continue at the
  next free number (grep both audit files; block D900–D949).
- LIGHTING IS NOT CHANGED in 49f-c (49g's).

49g (owner: plan approved 2026-12-04, "All of the defaults are acceptable"; 49f merged and deployed at 3d81468c).
CURRENT PHASE = 49g: docs/plan-phase-49g.md §4 is the item table (the CONTRACT: NEVER edit §4, nor §3, §5, §6; status
in §8's row, at most 400 characters; results in §9 under "### 49g.<n>"; decisions in §7 as "default chosen, owner to
confirm"). Paths chosen (§6): A (the volume fixed) at medium and high, B (direct light and shadows only) at low, the
indoor term the sun field's cover at the tier's `indoorShare` 0.2; no bake (D), no screen-space hybrid (C). The
owner's note, item 49g.4b: "make sure voxels are properly loaded and being waited for that flag so loading screens
work correctly". The diagnosis behind it: docs/research/lighting-diagnosis-49f.md (raw output
~/.cache/thirdlight-phase49f/work/49f.6/, its bench switches `?voxelLight=`, `?surfaceRead=`, `?voxelVolume=`). The
"49f", "49f-b" and "49a" sections hold (scope fence, determinism, tests and gate, slow list before the check,
timeouts, hand off early, pictures, sizes, docs, report, done), with these changes:
- READ: AGENTS.md in full; docs/plan-phase-49g.md in full; the diagnosis; docs/architecture/voxel-engine.md (§3 the
  light volume); docs/decisions/owner-decisions.md (2026-11-16 the light volume as the store, 2026-11-18 no minimum
  brightness, 2026-11-25 D692/D808, 2026-12-04); docs/plan-phase-46e.md and docs/plan-phase-47l.md where your item
  touches what they built; this brief's "Host rules", the "47a" SCOPE FENCE and HOW YOU WORK, the "46e-b" section on
  how anything that lights is measured and looked at, the "49a" and "49f" sections; then only what the lead's prompt
  names.
- LIGHTING IS THIS PHASE'S SUBJECT; the rest of the engine is not changed (no mesher, far, fluid, kit, see-through,
  editor-layout or physics work beyond what your row names). Anything that comes up is one line for
  docs/roadmap.md's "noted for after" list (report it; do not build it).
- FORMATS: only L1 exactly as §3 words it (a quality level's optional `voxelLight`: `volume` | `off`; absent, the
  tier's; add-only), built only in 49g.5. L2 (a baked light file) is NOT approved. Tier table entries and derived,
  run-time state are allowed as "default chosen". Anything else stored, shipped or validated is an OWNER STOP: do not
  build it, report what you need and why, finish the rest.
- THE LIGHT WALK AND ITS WGSL/TSL TWIN change together, in one commit, with the test that pairs them (CPU twin equal to
  the GPU's on a real world's bricks). The estimator's change (49g.2, 49g.3) is proven first in the update's Node model
  against the path-traced reference on the bench room (neighbours' spread, mean error, no light across a wall).
- MEASURING (the 46e-b rules): low, WebGPU, 1280 × 720, the tier's own cap (30 Hz at low, 60 Hz at medium and high),
  never uncapped; each run alone in a capped systemd-run scope; a claimed difference only from same-hour A B A B runs
  beyond the run-to-run spread; medium and high are shares and scaling, their frame times "unverified on target
  hardware". Settle and cost tables are recorded in §9, NEVER a test bound. An open-ended perf hunt is bounded: if a
  number does not move as expected after two measured attempts (or 45 minutes of measuring), stop, write what was
  measured in §9 and report; do not hunt further (49f's D950 hunt ran two hours and found nothing).
- PICTURES: the baseline is 49f-c's pack ~/.cache/thirdlight-pictures/gate-phase-20261203-050829/ (L6–L8 there are
  retakes). An item that changes the look retakes the lighting cameras (L1–L8 and E6; the room, night and lamps-room
  cameras among them) with `node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>`, OPENS each with
  the Read tool and writes Sees / Wrong / Sure in §9 against the baseline. The settle is shown as a time sequence of
  stills (the bench's arrival shots); motion is "unverified". Staging's town far cache must be current first
  (cache/voxel-far/far/far.json revision = voxels/far/world.json revision). A REFUSED or UNSETTLED picture is a red
  you fix or report; E6's settle race (D835, the light drain under the orbiting camera) is this phase's to fix.
- Work folder ~/.cache/thirdlight-phase49g/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows from D1000
  (block D1000–D1049 reserved for phase-49g; grep both audit files first).

49h (owner: plan approved 2026-12-05 with every default; 49g merged and deployed at 7f4c8625).
CURRENT SUB-PHASE = 49h-a (items 49h.0, 49h.1, 49h.1r, 49h.3, 49h.4, 49h.7a, 49h.11), then 49h-s (49h.2a, the slot
pool) and 49h-b (49h.5–49h.10), each on its own branch from main after the one before is merged. CHANGED BY THE OWNER
2026-12-05 (D-A to D-F): read docs/briefs/49h-plan-changes-2026-12-05.md in full; it decides over anything older in
this section or the plan's text before the change notes. docs/plan-phase-49h.md §4 is the item table (the CONTRACT: NEVER edit §4, nor §3, §5, §6; status in §8's row,
at most 400 characters; results in §9 under "### 49h.<n>"; decisions in §7 as "default chosen, owner to confirm").
Answers (§6, as changed): q1 textures virtualized by material (§2f with its change note: KTX2 only and never encoded,
4,095 materials, no thumbnail atlas, no packing, the pool keyed by (map, texture)); q2 yes (H2, H3); q3 replaced by
the explicit flag H4; q4 far glow yes in 49h-b, curved construction not in 49h; q5 yes. The "49g", "49f", "49f-b" and "49a" sections hold (scope fence, determinism, tests and gate, slow list before
the check, timeouts, hand off early, pictures, sizes, docs, report, done), with these changes:
- READ: AGENTS.md in full; docs/plan-phase-49h.md in full (§2f is the texture design); the surveys
  ~/.cache/thirdlight-fixpass-2/survey-textures.md and survey-other.md (the blocks your item names, with their
  file:line evidence; the games' report copies beside them are read only, never fixtures);
  docs/architecture/voxel-engine.md (§6 the shared foundations, and the sections your item touches);
  docs/decisions/owner-decisions.md (2026-12-05 rows); docs/manual/features/voxel/materials.md and
  docs/manual/features/assets.md (texture sets, arrays, streaming, mip parts); docs/pictures.md; this brief's "Host
  rules", the "47a" SCOPE FENCE and HOW YOU WORK, the "49a", "49f" and "49g" sections; then only what the lead's
  prompt names.
- SCOPE: your row only. Lighting is not changed. Anything that comes up is one line for docs/roadmap.md's "noted for
  after" list (report it; do not build it).
- FORMATS: only the §3 entries, exactly as worded: H1 (a build ships each voxel material's own KTX2 a map, as
  stored, listed in the build manifest with sizes and levels; stored texture assets unchanged), built in 49h.1, and
  H1 as changed by D-A (a voxel surface set binds only single-image KTX2 with a full mip chain, refused otherwise with
  the reason; the engine never encodes a voxel texture), built in 49h.1r; H2 (a dressing species' optional `piece`)
  and H3 (its optional `area` boxes), built only in 49h.9; H4 (a stamped object's optional "cells do not collide"
  boolean, off by default), built only in 49h.10. Tier table
  entries (slot counts, the texture budget's split) and derived, run-time or cache state are allowed as "default
  chosen". Anything else stored, shipped or validated is an OWNER STOP: do not build it, report what you need and why,
  finish the rest.
- NO NEW CAPS: the slot pool is bounded by the tier's texture budget and the device's layers (256 an array), never by
  a material count; a full pool draws mean colours with a diagnostics count and a Problems note, never a failure. The
  scale target is 4,095 materials a world (MATERIAL_ID_MAX). No
  per-project count limits anywhere (AGENTS.md).
- BENCH DATA: the 4,095-material world (49h-s) is a neutral bench project made by a generator (in tools/voxel-bench, its sets
  generated, small sizes where the test allows); never a game's sets or files. Each game's case is rebuilt as a neutral
  fixture. Game repos are read only, never edited, never a fixture.
- TEXTURE UNITS: the count test of 49h.0 builds the WGSL with no GPU (test-wgsl.ts) under the worst scene (sun with
  contact shadows, clusters, the sun field, the volume, decals, AO/SSR, the see-through mask). In 49h-a it records
  counts; 49h.3 makes it a bound (<= 16, no over-list) for every voxel program, from the moves D-D names (no packing).
- MEASURING: low, WebGPU, 1280 x 720, the tier's cap (30 Hz at low), never uncapped; each run alone in a capped
  systemd-run scope; numbers in §9, NEVER a test bound (counts and ratios only in tests). A perf hunt stops after two
  measured attempts (or 45 minutes of measuring): write what was measured and report. A 150 m/s travel run is
  recorded, never a gate. Medium and high: shares and scaling, "unverified on target hardware".
- PICTURES: the baseline is 49g's pack ~/.cache/thirdlight-pictures/gate-phase-20261205-050956/ (E5 there is a
  retake). An item that changes the look retakes the affected ids with `node tools/voxel-bench/run.mjs pictures --only
  <ids> --out <work folder>`, OPENS each with the Read tool and writes Sees / Wrong / Sure in §9 against the baseline
  (deviations only: docs/pictures.md). New ids in 49h-a: a see-through camera on the town (textured), the far field
  textured, Static props in Play; in 49h-s: the 4,095-material world near and at 200 m, a streaming-in sequence of
  stills (motion unverified). Staging's town far cache must be current first (cache/voxel-far/far/far.json
  revision = voxels/far/world.json revision). A REFUSED or UNSETTLED picture is a red you fix or report.
- 49h-a IS LARGE: commit and push at every green build (gate.sh check green, or the build, lint and your item's tests
  green for an intermediate commit named as such); keep progress.txt current; hand off EARLY (by about 2 hours of work
  or when your context grows heavy) to a fresh agent through progress.txt: what is done, what is next, the commits,
  the open questions.
- TIMEOUTS: every command one blocking call under 10 minutes (`timeout 540 ...`, the tool's timeout 600000); never
  run_in_background; no timers.
- Work folder ~/.cache/thirdlight-phase49h/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows from D1050
  (block D1050–D1099 reserved for phase-49h-a and phase-49h-b; grep both audit files first).

49h-s (49h-a merged and deployed at fef9467b on 2026-12-06; the "49h" section above holds, with these changes):
- CURRENT SUB-PHASE = 49h-s: item 49h.2a only (plan §4's 49h-s table). Branch `phase-49h-s` from main fef9467b. The
  first agent's pool work (16bb16b9 residency policy and tier budget, 76c6d49b the pool) is kept on branch
  `phase-49h-s-start`, made BEFORE 49h-a's rework: bring it over by cherry-pick or by hand, reworked to the plan's
  49h-s row (keyed by (map, texture), not material id; KTX2 files as stored; mean colour when not resident, no
  thumbnails; smallest mips first with a per-slot detail limit; the ready flag; 4,095 materials). 49h-a's page
  assembly (voxel-map-arrays.ts, one size a map, flat layers counted) is what the pool replaces: one path left.
- PLAN ROWS: §4 and §8 both have a row named "49h.2a" and "49h-s close": write status ONLY in §8's row (after
  "## 8. Progress"); §4 is the contract, NEVER edited (a 49h-a agent wrote into §4's close row by mistake).
- PICTURES: the baseline is 49h-a's pack ~/.cache/thirdlight-pictures/gate-phase-20261205-235012/ (its read.md names
  what is expected there). New ids: the 4,095-material world near and at 200 m, a streaming-in sequence of stills.
- Work folder ~/.cache/thirdlight-phase49h/work/<item>/progress.txt (49h-s items as named); D-rows from D1052.

49h-b (49h-s merged and deployed at f002b0b9 on 2026-12-06; the "49h" and "49h-s" sections above hold, with these
changes):
- CURRENT SUB-PHASE = 49h-b: items 49h.5, 49h.6, 49h.7, 49h.8, 49h.9, 49h.10 (plan §4's 49h-b table). Branch
  `phase-49h-b` from main f002b0b9. Acceptance 49h-a's defaults stand (not answered): D1051 (a Static prop reached by
  a decal binds 17–18 textures) is fixed in 49h-b beside 49h.6.
- FORMATS: H2 and H3 in 49h.9, H4 in 49h.10, exactly as §3 words them; nothing else stored, shipped or validated
  (OWNER STOP).
- PLAN ROWS — READ THIS: §4 (the contract) and §8 (progress) have rows with the SAME first cell ("| 49h.5 |", …,
  "| 49h-b close |"). A search-and-replace on the first match edits §4. Edit ONLY the row that comes AFTER the line
  "## 8. Progress"; after editing, diff §3–§6 against commit 906fce14 (`git show 906fce14:docs/plan-phase-49h.md`):
  it must be identical. Two agents broke this in 49h-a and 49h-s.
- PICTURES: the baseline is 49h-s's pack ~/.cache/thirdlight-pictures/gate-phase-20261206-083413/ (its read.md names
  what is expected). L49–L53 need staging's `bench-sets-4095` (keep it). New ids as §5 names (a far glowing structure
  at night, a card-kit dressing kept off a box, fires in Play, a lit kit strip, day and burnt roof edges).
- Work folder ~/.cache/thirdlight-phase49h/work/<item>/progress.txt; D-rows from D1053.

53 (owner: plan 53 approved 2026-12-06 with its five §6 defaults; 49h merged and deployed at af0d04ef). The order is
53.0 now, as the baseline; then phases 50, 51, 52; the rest of 53 (53.1–53.8, the close) last.
CURRENT ITEM = 53.0 "Measure first" only, on branch `phase-53-0` from main af0d04ef. docs/plan-phase-53.md §4 is the
item table (the CONTRACT: NEVER edit §3, §4, §5 or §6; status in §8's row, at most 400 characters; results in §9
under "### 53.0"; decisions in §7 as "default chosen, owner to confirm"). The "49h", "49g", "49f" and "49a" sections
hold (scope fence, determinism, tests and gate, slow list before the check, timeouts, hand off early, sizes, docs,
report, done), with these changes:
- READ: AGENTS.md in full; docs/plan-phase-53.md in full; its survey
  ~/.cache/thirdlight-plans-50-53/survey-53-performance.md (§1 the numbers and where they came from, §3 the
  foundations with file:line); docs/perf-recommendations.md (rows 50, 56, 57 and the rows your part names);
  docs/architecture/voxel-engine.md §5 (measuring) and §6 row 7 (budget table, profiler, frame arbiter);
  docs/decisions/owner-decisions.md (2026-11-10, 2026-11-11, 2026-12-06 rows); this brief's "Host rules", the "47a"
  SCOPE FENCE and HOW YOU WORK, the "49g" MEASURING line and the "49h" section; then only what the lead's prompt names.
- SCOPE: 53.0's row only: the three.js check (assess against docs/three-upgrade-checklist.md, record it in the plan,
  NEVER update); `df`; the slow list run once; the simulation thread's 77 ms traced to its cause (bounded to 90
  minutes; a fix lands inside 53.0 only if it is small, otherwise it is written up as its own item for the owner);
  the post stack made readable (D661: measured without the hide costing more than the stack itself); the phase
  report run in rounds with the spread shown; a 150 m/s travel run and a Play start recorded as the before; a fresh
  memory table by entry, with 49h's new costs (the slot pool's near pass, perf row 56; the far glow, row 57; the
  pool's bytes per tier). No tuning of anything else: what comes up is one line for docs/roadmap.md's "noted for
  after" list (report it; do not build it).
- FOUNDATIONS: the profiler and its spans, the GPU pass list and its hides (`gpu-pass-hides.ts`, `gpu-measure.ts`),
  the budget and memory tables (`quality-levels.ts`), the frame arbiter. A new reading extends these (a span, a
  registered pass hide, a memory entry, a report column); no item adds a measure of its own beside them.
- FORMATS: plan 53 has NO format entries. Anything stored, shipped or validated is an OWNER STOP: do not build it,
  report what you need and why, finish the rest. Bench tools, report scripts and run-time diagnostics are allowed.
- MEASURING: WebGPU, 1280 × 720; low at its 30 Hz cap, medium and high at 60 Hz, NEVER uncapped; each run alone in a
  capped systemd-run scope, one bench at a time on this host. Rounds with their spread; a result inside the spread is
  "no change measured", never a gain. A claimed difference counts only from same-hour A B A B runs. Medium and high
  are pass shares and scaling, their frame times "unverified on target hardware". A perf hunt stops after two
  measured attempts: write what was measured in §9 and report. Numbers go in §9, NEVER into a test (tests assert
  counts, bytes or ratios).
- PICTURES: 53.0 changes no look. If a code change could touch a picture (the post hide does not draw a shipped
  frame), retake only the ids it touches against 49h-b's pack ~/.cache/thirdlight-pictures/gate-phase-20261206-143200/,
  OPEN each and write Sees / Wrong / Sure in §9 (deviations only: docs/pictures.md).
- PLAN ROWS — READ THIS: §4 (the contract) and §8 (progress) both have a row whose first cell is "| 53.0 |". A
  search-and-replace on the first match edits §4. Edit ONLY the row that comes AFTER the line "## 8. Progress"; after
  editing, diff §3–§6 against the approval commit (the lead names it): it must be identical.
- TIMEOUTS: every command one blocking call under 10 minutes (`timeout 540 ...`, the tool's timeout 600000); never
  run_in_background; no timers. Commit and push at every green build; keep progress.txt current; hand off EARLY (by
  about 2 hours of work or when your context grows heavy) through progress.txt.
- Work folder ~/.cache/thirdlight-phase53/work/<part>/progress.txt; TMPDIR ~/.cache/tmp/<part>. D-rows from D1100
  (block D1100–D1149 reserved for phase-53-0; grep both audit files first).

50 (owner: plan 50 approved 2026-12-06 with every §6 default, "Continue with phase 50"; 53.0 merged and deployed at
d0cd9c0e). Branch `phase-50` from main d0cd9c0e.
CURRENT PHASE = 50: docs/plan-phase-50.md §4 is the item table (the CONTRACT: NEVER edit §3, §4, §5 or §6; §2f says
what 49h changed and is read WITH §4; status in §8's row, at most 400 characters; results in §9 under "### 50.<n>";
decisions in §7 as "default chosen, owner to confirm"). Answers (§6 defaults): q1 50 makes levels, shadows and
impostors selectable, budgeted and pictured, 52 carries models past the detail ring and fades the cut; q2 impostors
opt-in, 50.4 built only if 50.1's pictures show cells failing at 100–300 m; q3 large-plant shadows a species switch,
off, near only, no cover shadows; q4 the neutral bench forest decides now; q5 no hierarchical tree wind. The "53",
"49h", "49g", "49f" and "49a" sections hold (scope fence, determinism, tests and gate, slow list before the check,
timeouts, hand off early, sizes, docs, report, done), with these changes:
- READ: AGENTS.md in full; docs/plan-phase-50.md in full; its survey
  ~/.cache/thirdlight-plans-50-53/survey-50-vegetation.md (the blocks your item names, with their file:line evidence
  at 7f4c8625: lines have moved, read the code); docs/architecture/voxel-engine.md §2 and §3 on ground cover, large
  plants and the prop overlay, and §6 (rows 6 and 7: the culled table and its copy rows, the budget table and frame
  arbiter); docs/decisions/owner-decisions.md (2026-11-12 vegetation, 2026-11-26, 2026-11-27 dressing, 2026-12-06);
  docs/plan-phase-53.md §9 "53.0" (the before table: the baseline); docs/pictures.md; this brief's "Host rules", the
  "47a" SCOPE FENCE and HOW YOU WORK, the "49h" and "53" sections; then only what the lead's prompt names.
- SCOPE: your row only. Plants past the detail ring, the soft cut and draw rings are 52's; edit-time costs of plants are
  53.7's; lighting is not changed. Anything that comes up is one line for docs/roadmap.md's "noted for after" list.
- FORMATS: V1 (a species' optional drawing fields, plan §3) APPROVED 2026-12-07 (decision-50.1), built ONLY in 50.2,
  exactly as §3 words it, add-only in dressing format 1 as H2 and H3 were; V2 only on the owner's word (an owner stop). Bench generators, tier and budget table entries, and derived, run-time or
  cache state are allowed as "default chosen". Anything else stored, shipped or validated is an OWNER STOP: do not
  build it, report what you need and why, finish the rest.
- NO NEW CAPS: no per-project or per-species count limits (AGENTS.md); budgets come from the tier's memory and frame
  tables.
- BENCH DATA: the bench forest is neutral (the Basic Kit's woodland models, or models made by code), made by a
  generator in tools/voxel-bench with seed and density as arguments; never a game's or the demo's files. Game repos are
  read only, never fixtures.
- MEASURING: as "53": WebGPU, 1280 × 720, low at its 30 Hz cap, medium at 60 Hz, never uncapped, each run alone in a
  capped systemd-run scope (medium needs 7G, high 9G); rounds with their spread; a difference only from same-hour
  A B A B runs; medium and high shares and scaling, "unverified on target hardware"; two measured attempts per hunt;
  numbers in §9, NEVER in a test.
- PICTURES: the baseline is 49h-b's pack ~/.cache/thirdlight-pictures/gate-phase-20261206-143200/ (its read.md says
  what is expected). New ids for the bench forest at its four distances (never a reused id). Take with
  `node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>`, OPEN each with the Read tool and write
  Sees / Wrong / Sure in §9 (deviations only: docs/pictures.md). Staging's town far cache must be current first.
- PLAN ROWS — READ THIS: §4 (the contract) and §8 (progress) have rows with the SAME first cell ("| 50.0 |", …,
  "| 50 close |"). A search-and-replace on the first match edits §4. Edit ONLY the row that comes AFTER the line
  "## 8. Progress"; after editing, diff §1–§6 against the approval commit the lead names: they must be identical.
- TIMEOUTS: every command one blocking call under 10 minutes (`timeout 540 ...`, the tool's timeout 600000); never
  run_in_background; no timers. Commit and push at every green build; keep progress.txt current; hand off EARLY (by
  about 2 hours of work or when your context grows heavy).
- Work folder ~/.cache/thirdlight-phase50/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows from D1150
  (block D1150–D1199 reserved for phase-50; grep both audit files first).
- 50.2–50.7 (owner 2026-12-07, decision-50.1 "Defaults are fine. Continue until the phase is complete"): q2's condition
  met, so 50.4 is built (impostors opt-in by `impostorSize`) and fixes D1150 (white impostors on the voxel page); a
  species collision switch is NOT built. The comparison switch `?plantsFar=` (50.1) stays a bench switch, never a
  setting. The phase run takes the forest pictures L57–L61.

51 (owner: plan 51 approved 2026-12-07 with every §6 default; F1–F5 approved as §3 words them; 50 merged and deployed
at e880c2e5). Branch `phase-51` from main 3827208a.
CURRENT PHASE = 51: docs/plan-phase-51.md §4 is the item table (the CONTRACT: NEVER edit §1–§6; §2d says what 49h,
53.0 and 50 changed and is read WITH §4; status in §8's row, at most 400 characters; results in §9 under
"### 51.<n>"; decisions in §7 as "default chosen, owner to confirm"). Answers (§6 defaults): q1 the small set of gas
fields (scatter, glow, detail noise scale, `interactive` with a regrow time); q2 far fog in the far cache (format 5,
every far cache rebuilt once); q3 low gets lit fog and the march at reduced resolution, interactive fog only if its
measured cost fits, no shafts, no froxels; q4 fog volumes kept, lit and script-writable (G15); q5 froxels built last
and cut if the march carries the look. The "50", "53", "49h", "49g", "49f" and "49a" sections hold (scope fence,
determinism, tests and gate, slow list before the check, timeouts, hand off early, sizes, docs, report, done), with
these changes:
- READ: AGENTS.md in full; docs/plan-phase-51.md in full; its survey
  ~/.cache/thirdlight-plans-50-53/survey-51-fog.md (the blocks your item names; file:line at 7f4c8625: lines have
  moved, read the code); docs/architecture/voxel-engine.md §2 on gas, §3 *Gas*, *Liquid past the detail ring* and the
  far field, and §6 (rows 1, 3, 4, 7: derived fields, far side channels, the camera window, the budget table and
  frame arbiter); docs/decisions/owner-decisions.md (2026-11-12 fog rows, "froxels last", 2026-11-27, 2026-11-29 fog
  body, 2026-12-07 plan 51); docs/research/fog.md; docs/plan-phase-53.md §9 "53.0" (the before table: the baseline);
  docs/pictures.md; this brief's "Host rules", the "47a" SCOPE FENCE and HOW YOU WORK, the "49h", "53" and "50"
  sections; then only what the lead's prompt names.
- FOUNDATIONS (design page §6, named before building): the camera window and region texture (`camera-window.ts`,
  `region-texture.ts`), the interaction field, the far cache's liquid channel as the pattern of the gas channel, the
  sun field's cover and the light volume's read, the budget table, GPU pass hides and frame arbiter, the quality tier
  table, `TSL_SCALAR_OPS` / `ScalarOps` for one arithmetic on nodes and numbers. Fog builds no window, far channel,
  budget or march helper of its own beside these.
- SCOPE: your row only. Plant rings and LODs are 52's; performance tuning past fog's own is 53's; the lighting model is
  not changed (fog reads it). Anything that comes up is one line for docs/roadmap.md's "noted for after" list.
- FORMATS: F1–F6 as docs/briefs/formats-51.1.md words them, its "The verdict" section overriding (owner 2026-12-07, decided by the reviewer; F6 added). Before that: F1–F5 APPROVED as plan §3 words them, built ONLY after 51.1's owner stop (the entries' text on one page,
  approved by the owner), exactly as approved. Tier and budget table entries, derived versions (F3), and run-time or
  cache state are allowed as "default chosen". Anything else stored, shipped or validated is an OWNER STOP: do not
  build it, report what you need and why, finish the rest.
- NO NEW CAPS: no per-project or per-scene count limits (AGENTS.md); `MAX_FOG_VOLUMES` is not grown or copied, and
  budgets come from the tier's memory and frame tables.
- TEXTURE UNITS: every voxel program stays within 16 (the ratchet test `voxel-texture-units.test.ts`); the far shade is
  full at 16: nothing adds a texture to it. Light and density reads go through storage buffers or fog's own program,
  and a changed count is recorded in that test.
- MEASURING: as "53": WebGPU, 1280 × 720, low at its 30 Hz cap, medium and high at 60 Hz (7G and 9G scopes), never
  uncapped, each run alone in a capped systemd-run scope; rounds with their spread; a difference only from same-hour
  A B A B runs; medium and high shares and scaling, "unverified on target hardware"; two measured attempts per hunt;
  numbers in §9, NEVER in a test (tests assert counts, bytes or ratios; no pixel or timing bounds).
- PICTURES: the baseline is phase 50's pack ~/.cache/thirdlight-pictures/gate-phase-20261207-081117/ (its read.md
  says what is expected). New ids for a bank's edge, a wake, a bank at 300 m and 2 km, a lamp in mist (never a reused
  id). A look feature is taken from TWO camera angles (50's mirrored impostor passed its own take from one diagonal
  camera). Take with `node tools/voxel-bench/run.mjs pictures --only <ids> --out <work folder>`, OPEN each with the
  Read tool and write Sees / Wrong / Sure in §9 (deviations only: docs/pictures.md). Motion (the wake, shafts under
  a moving sun) is the owner's: write "motion unverified".
- CHECK: one `tools/gate.sh check` an item. Before it, run the generators, `npm run build` and `npm run lint` by hand;
  gen-reference can move anchors between manual pages, so run `node tools/check-docs.mjs` (alone, never piped or
  chained) after it. If your item touches code a slow-list file tests, run that file once first. A red is fixed or
  the test goes; never rerun to see if it passes; `check --failed` reruns only the last check's failures, so also
  run the touched helper's own test.
- PLAN ROWS — READ THIS: §4 (the contract) and §8 (progress) have rows with the SAME first cell ("| 51.0 |", …,
  "| 51 close |"). A search-and-replace on the first match edits §4. Edit ONLY the row that comes AFTER the line
  "## 8. Progress"; after editing, diff §1–§6 against the approval commit the lead names: they must be identical.
- TIMEOUTS: every command one blocking call under 10 minutes: `timeout 540 ...` AND the Bash tool's timeout set to
  600000 (in 50 an agent forgot the tool timeout and the harness backgrounded its check); never run_in_background;
  no timers, no Monitor. Commit and push at every green build; keep progress.txt current; hand off EARLY (by about
  2 hours of work or when your context grows heavy).
- Work folder ~/.cache/thirdlight-phase51/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows from D1200
  (block D1200–D1249 reserved for phase-51; grep both audit files first).

51b (owner's acceptance-51 answers, 2026-12-08: fog lit by every light type; a structure grid's fog is its own, as its
props; plan 51b approved the same day by the owner's delegate, the independent reviewer, with its changes; 51 merged
and deployed at 1f7f5617). Branch `phase-51b` from main 1f7f5617.
CURRENT PHASE = 51b: docs/plan-phase-51b.md §4 is the item table (the CONTRACT: NEVER edit §1–§6; status in §8's row,
at most 400 characters; results in §9 under "### 51b.<n>"; decisions in §7 as "default chosen, owner to confirm").
The "51" section holds (READ list, foundations, scope, texture units, measuring, pictures, check, plan rows,
timeouts), and with it the sections it names, with these changes:
- READ: AGENTS.md in full; docs/plan-phase-51b.md in full and its survey
  ~/.cache/thirdlight-phase51b/work/plan/survey.md (file:line at 1f7f5617: read the code); docs/plan-phase-51.md §7
  and the §9 blocks of the items your code touches (51.2 the fog term, 51.3 the window, 51.4 the march, 51.6 the far
  fog); docs/architecture/voxel-engine.md §3 *Gas* and *Fog past the density window*, the structure grids and prop
  overlay paragraphs of §2, §6 rows 3, 4, 5, 7; docs/decisions/owner-decisions.md (the 2026-12-07 and 2026-12-08 rows);
  docs/pictures.md; then only what the lead's prompt names.
- FOUNDATIONS (named before building): item 1 the clustered light grid and its shadow atlas (`cluster-*.ts`) through
  fog-light.ts's one term over `ScalarOps` (no second light list or lamp loop of fog's own beside a CPU reference);
  item 2 the one density window and its fill (`fog-density-window.ts`, `gas-window.ts`), the grid frame and resample
  (voxel `grid-place.ts`, `grid-resample.ts`), the props' lattice rule (workspace `voxel-props.ts`) and the fog body
  writer (voxel `fog/body.ts`, workspace `voxel-fog.ts`). No second window, march, resample or lattice rule.
- FORMATS: S1–S3 as plan §3 words them (the reviewer's text). Tier and budget entries and run-time state are allowed as
  "default chosen". Anything else stored, shipped or validated is a STOP: report what you need and why, finish the
  rest.
- PICTURES: the baseline is 51's pack ~/.cache/thirdlight-pictures/gate-phase-20261208-085447/ (its read.md says what
  is expected). New ids (never a reused id): L67 a lamp in mist at night, L68 a structure with indoor fog beside
  different outdoor fog; every look feature from TWO angles. A whole frame brighter or darker: retake at fixed exposure
  first (staging's camera uses auto-exposure: 51's L23). Motion: "motion unverified".
- STAGING is shared bench data: every bench placement is undone by its own steps; after a cut run, remove what it left
  by commands and prove the cells match the generated world (the pattern: ~/.cache/thirdlight-phase51/work/51.4/fix/).
  Never take the medium way in a light-shots run (it crashed in 51.4).
- MEASURING: as "51"; the baseline is 51's phase run (GPU 10.8 ms at low, 8.08–11.05, three rounds).
- CHECK: one `tools/gate.sh check` an item; before it, the generators, `npm run build`, `npm run lint`, then `node
  tools/check-docs.mjs` alone (never piped or chained), and the test files you touched. Code a slow-list file tests:
  run that file once first. A red is fixed or the test goes; never rerun to see whether it passes.
- PLAN ROWS: §4 and §8 share first cells ("| 51b.0 |" …): edit ONLY the row after "## 8. Progress"; then diff §1–§6
  against the approval commit the lead names: identical.
- TIMEOUTS: every command `timeout 540 …` AND the Bash tool's timeout 600000; never run_in_background, no timers, no
  Monitor. Commit and push at every green build; keep progress.txt current; hand off EARLY.
- Work folder ~/.cache/thirdlight-phase51b/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item>. D-rows from D1250
  (block D1250–D1299 reserved for phase-51b; grep both audit files first).

52 (draw rings and LODs, roadmap item 12; plan 52 approved 2026-12-09 by the owner's delegate, the independent
reviewer, with its changes; the owner answers no plan question this phase; 51b merged and deployed, main 5e20e6ac).
Branch `phase-52` from main 5e20e6ac.
CURRENT PHASE = 52: docs/plan-phase-52.md §4 is the item table (the CONTRACT: NEVER edit §1–§6; §2d says what 49h,
53.0, 50, 51 and 51b changed and is read WITH §4; status in §8's row, at most 400 characters; results in §9 under
"### 52.<n>"; decisions in §7 as "default chosen, owner to confirm"). The "51b" and "51" sections hold (and the
sections they name), with these changes:
- READ: AGENTS.md in full; docs/plan-phase-52.md in full, its survey ~/.cache/thirdlight-plans-50-53/survey-52-rings.md
  (file:line at 7f4c8625: read the code), the re-read ~/.cache/thirdlight-phase52/work/plan/reread.md (lines at
  5e20e6ac) and the reviewer's verdict ~/.cache/thirdlight-phase52/work/plan/review-verdict.md (its part 1, the
  mechanism, and part 4, the checks before building); docs/plan-phase-50.md §7 and the §9 blocks of 50.1, 50.4, 50.5
  (plants, impostors, crowns); docs/architecture/voxel-engine.md §3 (the band table, the cut note, *Ground cover*) and
  §6 rows 1, 3, 6, 7; docs/decisions/owner-decisions.md (2026-11-11 to 11-13 rings and bake rows, 11-26 rings,
  12-06/12-07 plan 50 rows, the 2026-12-09 rows); docs/pictures.md; then only what the lead's prompt names.
- FOUNDATIONS (named before building): the level resolver (`resolveVoxelWorld`, `worldLevelRings`; constants owned by
  voxel `stream-ring.ts`), the chunk batch's near cover mask (`chunk-batch.ts`, `FarCover`: one mask, never a second
  "where is the ring" channel), the derive and the role traits table (a role is asked of `role-traits.ts`, never by
  id), the culled-instance table and copy rows with their level rule and cross-fade (`copy-rows*.ts`,
  `stored-scatter.ts`, `lodLevelStep`), the shared `dither-fade.ts`, the far cache and its bake runner (52.7 only),
  `gpu-measure.ts` / `gpu-pass-hides.ts`, the budget table and frame arbiter. No new window, budget, instance path,
  dither pattern or mask.
- FORMATS: R1, R2 and V2 as plan §3 words them (the reviewer's text; V2 in 52.7 only, with its stop rule). Tier,
  budget and derived-version entries and run-time state are allowed as "default chosen". Anything else stored,
  shipped or validated is a STOP: report what you need and why, finish the rest (the lead asks the reviewer).
- SCOPE: your row only. 52.4 is not built. Anything that comes up is one line for docs/roadmap.md's "noted for after".
- TEXTURE UNITS: every voxel program stays within 16 (`voxel-texture-units.test.ts`); the far shade is full at 16.
  A changed program retakes its stored digests (an isolated kind).
- THE DEMO (~/projects/thirdlight-demo) is the look's test scene, used IN PLACE (no copy): read, open and play it;
  every bench placement on it undone by its own steps and its cells proven unchanged (region files byte-identical);
  NOTHING committed to its repo, no file in it edited by hand, its bake level never changed. Other game repos and
  ~/thirdlight are never touched.
- STAGING is shared bench data: as "51b" (every placement undone, a cut run's leftovers removed by commands, cells
  proven). Never take the medium way in a light-shots run.
- MEASURING: as "51": WebGPU, 1280 × 720, low at its 30 Hz cap, medium at 60 Hz in a 7G scope, never uncapped, each
  run alone in a capped scope; rounds with their spread; medium and high "unverified on target hardware". The
  baseline is 51b's phase run (low GPU categories near 4.25, far 3.11, shadows 1.83, post 1.13 ms; its intercept
  17.4 ms was host noise, 51's 10.8 ms). An intercept that jumps while the categories hold is noise: say so, do not
  chase it. Numbers in §9, NEVER in a test.
- PICTURES: the town's baseline is 51b's pack ~/.cache/thirdlight-pictures/gate-phase-20261208-194207/ (its read.md
  says what is expected); the demo's baseline is 52.0's own demo takes. New ids only (never a reused id); every look
  feature from TWO angles; hand-over pictures at each ring edge on the town and the demo. A picture flagged worse is
  retaken alone at the branch head before anyone hunts a cause. A whole frame brighter or darker: retake at fixed
  exposure first. Motion: "motion unverified". Open every take with the Read tool and write Sees / Wrong / Sure.
- CHECK: one `tools/gate.sh check` an item (52.0 with 52.0b, 52.5 with 52.6: plan §5). Before it, the generators,
  `npm run build`, `npm run lint`, then `node tools/check-docs.mjs` alone (never piped or chained), and the test
  files you touched. Code a slow-list file tests: run that file once first. A red is fixed or the test goes; never
  rerun to see whether it passes.
- PLAN ROWS: §4 and §8 share first cells ("| 52.0 |" …): edit ONLY the row after "## 8. Progress"; then diff §1–§6
  against the approval commit the lead names: identical.
- TIMEOUTS: every command `timeout 540 …` AND the Bash tool's timeout 600000; never run_in_background, no timers, no
  Monitor. Commit and push at every green build; keep progress.txt current; hand off EARLY (by about 2 hours of work
  or when your context grows heavy).
- Work folder ~/.cache/thirdlight-phase52/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item> (never /tmp). D-rows
  from D1300 (block D1300–D1349 reserved for phase-52; grep both audit files first).

53 (the rest) (the performance pass, roadmap item 13; plan 53 re-approved 2026-12-10 by the owner's delegate, the
independent reviewer, with its changes; the owner answers no plan question this phase; 52 merged and deployed, main
38f60d95). Branch `phase-53` from main 38f60d95.
CURRENT PHASE = 53: docs/plan-phase-53.md §4 is the item table (the CONTRACT: NEVER edit §1–§6; §2e says what 50,
51, 51b and 52 changed and is read WITH §4; status in §8's row, at most 400 characters; results in §9 under
"### 53.<n>"; decisions in §7 as "default chosen, owner to confirm"). Item order: 53.0c, 53.0d, 53.0e, 53.1, 53.5,
53.2, 53.3, 53.4, 53.8, 53.7, 53.6, close. The "52" and "51b" sections hold (and the sections they name), with these
changes:
- READ: AGENTS.md in full; docs/plan-phase-53.md in full (§9 "53.0" is the before table); the re-read
  ~/.cache/thirdlight-phase53/work/plan/reread.md (lines at 38f60d95) and the reviewer's verdict
  ~/.cache/thirdlight-phase53/work/plan/review-verdict.md (its part 4, the checks before building); the survey
  ~/.cache/thirdlight-plans-50-53/survey-53-performance.md (older lines: read the code); docs/plan-phase-52.md §9
  "52 after the deploy: the demo"; docs/architecture/voxel-engine.md §5 and §6; docs/perf-recommendations.md (the
  rows your item cites); docs/pictures.md; then only what the lead's prompt names.
- FOUNDATIONS (named before building, plan §5): the profiler, its pass list with the rings, the budget table and
  the frame arbiter's slices (a new reading is a row of the pass list, never a timer of its own); the resolved draw
  block `resolveVoxelWorld(c, level).draw` (every distance, band and fade); the culled-instance table and copy rows
  with their fade; the far cache (read only, format 6); the level resolver and near cover mask; `dither-fade.ts`;
  the workspace's one write path and `file-stamps.ts`; for 53.0d the bench's `codeDigest`, `world-cache.ts`'s folder
  rules, the one picture list and `tools/staging.sh`. 53.0c's own-target draw helper is the one new shared piece.
- FORMATS: none (plan §3). `FAR_CACHE_FORMAT` stays 6; no voxel record, region file, edit command or scene field
  changes. Tier table values, budget rows and run-time state are allowed as "default chosen". Anything stored,
  shipped or validated beyond that is a STOP: report what you need and why, finish the rest (the lead asks the
  reviewer).
- SCOPE: your row only. Anything that comes up is one line for docs/roadmap.md's "noted for after".
- THE DEMO (~/projects/thirdlight-demo) is used IN PLACE (no copy) for 53.0c, 53.0e, 53.1, 53.5 and the close: the
  lead checks its ownership (`.thirdlight/ownership.json` must say `released`) before you open it; open it on a fresh
  staging root; every bench object removed by its own commands; its 1,775 voxels region files proven byte-identical
  (sha256 before and after); NOTHING committed to its repo, no file in it edited by hand, its bake level and assets
  never changed. A cause in its assets goes to `docs/requests/demo-<date>.md`. Its baseline takes and cameras:
  ~/.cache/thirdlight-phase52/work/52.0/demo-baseline/ (`cameras.json`; `run.mjs scene-shots` takes at most 8
  cameras a run). Other game repos and ~/thirdlight are never touched.
- STAGING is shared bench data: every placement undone, a cut run's leftovers removed by commands, its region files
  proven against their sha list. Never take the medium way in a light-shots run. 53.0d's cached bench projects live
  beside it and never write `voxel-slice`.
- MEASURING: WebGPU, 1280 × 720, low at its 30 Hz cap (6 G scope), medium at 60 Hz in a 7G scope (high 9 G), never
  uncapped, each run alone in a capped scope (`sudo -n systemd-run`), waited on with bounded calls; rounds with their
  spread; medium and high "unverified on target hardware". A bench that names a tier sets it. The baseline is 52's
  phase run (low GPU frame 10.15 ms; near 4.34, far 3.44, shadows 1.22, post 1.13 ms) and 53.0's before table; the
  demo's is plan-52 §9's after-deploy table, retaken by 53.0c. An intercept that jumps while the categories hold is
  noise: say so, do not chase it. A result inside the spread is "no change measured". `post` and `fog` overlap where
  gas draws; `≥` readings are lower bounds. Numbers in §9, NEVER in a test.
- PICTURES: the town's baseline is 52's pack ~/.cache/thirdlight-pictures/gate-phase-20261209-175457/ (its read.md
  says what is expected; this host starts at low since 52.0b, so editor screens draw at low). No new picture ids
  (demo takes are bench takes in the work folder). Every look change from TWO angles. A picture flagged worse is
  retaken alone at the branch head before anyone hunts a cause; a whole frame brighter or darker is retaken at fixed
  exposure first. Motion: "motion unverified". Open every take with the Read tool and write Sees / Wrong / Sure.
- DISK: about 10 G free and other projects can take it to zero. `df -h /` before heavy runs; keep work folders small;
  delete raw takes once recorded. A red whose log says ENOSPC is the host's disk: free your own leftovers, say so,
  never call it green.
- CHECK: one `tools/gate.sh check` an item (53.0e with 53.1, 53.5 with 53.2, 53.7 with 53.6: plan §5). Before it, the
  generators, `npm run build`, `npm run lint`, then `node tools/check-docs.mjs` alone (never piped or chained), and
  the test files you touched. A red is fixed or the test goes (archived with git mv); never rerun to see whether it
  passes. No pixel or timing bounds in tests.
- PLAN ROWS: §4 and §8 share first cells ("| 53.0c |" …): edit ONLY the row after "## 8. Progress"; then diff §1–§6
  against the approval commit the lead names: identical.
- TIMEOUTS: every command `timeout 540 …` AND the Bash tool's timeout 600000; never run_in_background, no timers, no
  Monitor, no background agents. Commit and push at every green build; keep progress.txt current; hand off EARLY (by
  about 2 hours of work or when your context grows heavy).
- Work folder ~/.cache/thirdlight-phase53/work/<item>/progress.txt; TMPDIR ~/.cache/tmp/<item> (never /tmp). D-rows
  from D1350 (block D1350–D1399 reserved for phase-53; grep both audit files first).
