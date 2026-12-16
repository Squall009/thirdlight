# Fix batch 9 — building a large world fast (TOP garner)

Owner 2026-12-16 (register row). TOP's 4 × 4 km map took ~3.5 h of tile builds plus ~70 min of checks: each tile's
`importHeightmap` closes the world, re-floods the whole sea and starts a whole far build; materials are applied as one
import or masked paint fill per material; the check asks 262k columns as 256 queries of 1,024 points. A whole map in one
import is already supported (8192² pixels). This batch makes ground and materials one command and the check fast.
Lean: one `tools/gate.sh check` before the merge. The independent reviewer's verdict below is binding.

| Row | What | State |
|---|---|---|
| 9.1 | B: per-column materials in the same import (`importHeightmap`, and the heightmap start of `createVoxelWorld`) | not started |
| 9.2 | C: a fast whole-world check (column heights/materials over a box in bulk) | not started |

Declined: W21 (sea past region files: no voxels, no bed, no collision). Not now: import without closing the world.

Internal calls (one line each):
