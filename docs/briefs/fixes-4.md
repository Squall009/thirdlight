# Fix batch 4: sea to the horizon, far water depth, pad keyboard, tall-ring collision (owner, 2026-12-12)

From `docs/briefs/gap-triage-2026-12-12.md`. Runs after fix batch 3 is merged. Lean run
(`docs/briefs/lean-agent-brief.md`): each fix with its unit tests, one `tools/gate.sh check` before the merge, merge,
deploy. These are week-sized: each row starts with a short design note in this file's calls (what it sits on, from
`docs/architecture/voxel-engine.md` §6), format questions to the independent reviewer. Each row: state, one line,
commit.

| # | Fix | From | State |
|---|---|---|---|
| W2 | A world-level sea drawn to the horizon past the region files: the world's sea level and fluid drawn as one far plane beyond the last region (and in gaps no region covers), meeting the far liquid without a seam; it reads no region file | TOP W2 | open |
| W4 | Far water tinted by depth: each far liquid rect keeps a bed height (far cache, add-only, rebuilt once), and far water blends the fluid's shallow to deep colour by it, as near water does | TOP W4; Temporal G51 depth bands | open |
| U1 | An on-screen keyboard for pads in UI `input` fields: opens on focus from a pad, moves by stick or d-pad, glyphs from the last-used device; a password field keeps N14's guarantees (its keys never in recordings, logs or diagnostics) | TOP U1 | open |
| G41 | Under a tall far ring, the coarse floor hands over to fine collision without a drop: a body standing on coarse collision stays up while the fine chunk arrives, at 150 m/s too | Temporal G41 | open |
| A1 | Answers in `docs/requests/top-reborn-client-<date>.md` (W2, W4, U1) and `temporal-<date>.md` (G41, G51's depth part) | — | open |

Not in the batch (listed so they are not lost; noted for after in the roadmap): G37 the km-wide cloud deck, effects
spawned on the voxel surface, reverb and default fluid sounds, the rest of G51 (rims in 0.5 m cells, a river inside a
lake's reach becoming lake).

Internal calls:
- W2: past the last region the sea is flat at the world's sea level (no waves far out beyond what the far liquid
  draws today), fogged by the far fog; a world with no sea level draws nothing new.
- W4: the depth is the far rect's liquid top minus its bed, taken when the far cache is built; one far cache
  rebuild on the first open, as format steps do.
- U1: the keyboard is the engine's (no game UI needed), styled from the UI theme; a game may turn it off per field.
