# Triage of TOP Reborn's requests W17–W20, S1 (2026-12-16)

TOP Reborn filed these on 2026-12-15/16 in `top-reborn-client/docs/engine-gap.md`; none was in fix batch 7 or plan 59.
Read from main `6490d6a9` by two read-only investigations; the independent reviewer's verdict (binding, rules T1–T15)
is below. **Approved by the owner 2026-12-16 with both defaults** (the game picks stamped, impostors or nothing per set; correction: hand-placed instance sets had no `impostorSize` — only scatter rules and large plants do — so phase 60 adds it, reviewer P8–P11); 8a, 8 and phase 60 to be built through, then hold before 61.

## What each request is

| Row | Ask | Finding | Fit | Size |
|---|---|---|---|---|
| W19 (P0, bug) | Scripts' `ctx.parts.set` refused in every Play and export | Confirmed, a phase 57 defect: the v5 manifest's model fact rows (`manifest-v5.ts` `factRowOf`) drop `partFor`, and the page builds the runtime's part table from them (`game-page.ts` `partRigsOf`), so only parts a start scene names are known. 57's tests used a hand-made part table | fixes-8a, alone, first | 0.3 day |
| W17 (P2) | A part's generated LODs at its first import | `importAssets` has no `partFor`; LODs skip skinned meshes unless the record is already a part | fixes-8 | 1 day |
| S1 (P2) | A coarse browser and OS name on `ctx` | Nothing like it exists | fixes-8 | 1 day |
| W20 (P0 for the whole map) | Instance sets cost and stay loaded by the scene's total (5,877 copies: 27 ms page render a frame at low) | Every set draws every pass even when nothing of it is in view (meshes not frustum-culled, blocks' "seen" not checked, no draw end by size, shadows everywhere), and every set's model and buffer stay loaded from the scene's load. The cost per set is inferred, not profiled; TOP's numbers do not scale cleanly per set | A (page cost, no format change): fixes-8, after a profile. B (residency by 256 m tile): phase 60 | A 1–1.5 days; B 2–3 days |
| W18 (P1) | Worn parts drawn instanced across characters | Possible through public TSL inside hooks already listed; it is the roadmap's crowd-drawing phase | phase 61, after 60 | 3–5 days |

## Reviewer's verdict (binding)

- **W19, approved.** T1 `partFor` on the model fact row, add-only, manifest stays v5; old exports are re-exported.
  T2 the fact rows stay the page's one source (no lazy catalog reads). Test: a real v5 build (rig, two parts, a prefab
  wearing the first, the second named by no scene) through the real builder, validator and page path; `ctx.parts.set`
  returns true with no warning.
- **W17, shape (a) approved; sidecars and `setAssetOptions` making levels refused.** T3 `importAssets {…, partFor}`
  sets it before conversion, so version 1 has the skinned LODs. T4 sidecars and hidden publishes refused. A file
  missing bones is rejected alone (never imported as a non-part); only new files take the command's `partFor`; a known
  file with a different one is rejected unchanged. Tests over HTTP.
- **S1, approved with changes.** T5 `ctx.system = {browser, os}`, frozen, family names only; the user agent never reaches
  scripts, logs or recordings. T6 one classifier in `@thirdlight/shared`, read once at boot, passed to the sim worker at
  start; regex only (no `userAgentData`). Desktop exports read `browser: "desktop"`; nothing added to the shell's URL.
  Out of the step digest, recorded in a recording's header. Every Play (editor, MCP, playtest, headless) reads a fixed
  `{other, other}`; real values in exports only.
- **W20-A, approved with changes: profile first.** T7 one profile and counts on a generated bench of about 300 sets at
  the display cap before building; items built in the order it shows, any shown free dropped. T8 a set's draws hidden
  when no block is seen by that pass's camera nor within the existing shadow distance. T9 sets take the plants'
  size-based draw end (`objectDrawEndM`); the culler's tiles use `PLANT_TILE_M`. T10 per-frame page work only for
  shown sets. Tests by counts (300 sets, 10 seen → draws and selection follow the 10; a shadow caster behind the
  camera still casts; past its end, zero draws).
- **W20-B, a phase (60), plan first.** T11 on the plant-tile reader and `residentBytes` (generalised in its own commit
  if needed, never copied); sets never hold ready. T12 an add-only `instances.bounds` written by the backend,
  canonicalized field by field; a set without bounds or under a moving parent loads whole, as today. A set is held
  while its tile is within its own draw end plus the 32 m read-ahead (no project radius, no per-set reach). No merging
  of sets unless a profile after A and B still shows per-set cost.
- **W18, a phase (61), plan first.** T13 public TSL only, inside the hooks on `three-upgrade-checklist.md` (edited in
  the same commit); no compute skinning. T14 one palette storage buffer, one upload a frame, a character's base fixed
  for its life. T15 characters culled per pass on the CPU, so draws are at most the distinct (part, level, material,
  shadow) in view; rigs' own skins admitted when they share a material and have no per-entity state. Motion vectors
  match today's skinned draw.

## Proposed order

1. **fixes-8a: W19 alone**, checked, merged and deployed the same day (TOP's outfits from scripts are broken today).
2. **fixes-8: W17, S1, then W20-A** (its profile first).
3. **Phase 60: W20-B** (instance sets loaded by tile), plan to the owner first.
4. **Phase 61: W18** (the crowd-drawing phase), plan to the owner first; the three.js check at its start.

## For the owner (what he would notice in a game)

1. **W20: what is seen past a prop's draw distance?** Default: it fades out and nothing is drawn there; far landmarks
   the game wants seen from afar are stamped into the voxels (as large plants are), so the far field shows them.
   Alternative: impostors (flat stand-ins) for far props, a later phase.
2. **S1: in editor Play a game's device list reads "other on other"**; real browser and system names appear only in
   exports. Default stands unless he objects.

Everything else above is a logged default.
