# 49f-b — no voxels seen: soft ground, water to the banks, heightmaps

Plan `docs/plan-phase-49f.md` (§4's 49f-b rows, §7 decisions and the review, §9 results). Run through without stopping
for approval on the owner's word of 2026-12-02 night: the defaults below stand, merged and deployed at this close; an
answer later changes them in a later item.

## What changed
- **Soft natural ground**: terrain (fill-role) surfaces are meshed soft (no crease split, a blurred fit, soft normals; steep ground over about 39° soft too), so caves are round tubes and banks, cliffs and pits have no cell steps (L3, L37, L39); buildings keep their sharp edges. A swimmer climbs out onto a soft bank; a body is lifted out of soft ground at load.
- **Water to the banks**: a liquid's top runs on under the soft ground (up to 3 cells), so lakes, ponds and the sea meet the ground in a curve with foam along the real waterline (L29, L38, L41); rivers are written 0.25 m under their course with a sloped bank (river writer 3); an older river is listed in Problems and `rewriteSplines` rewrites it; far water reaches under its bank only where the ground there is under the water.
- **The far ground matched**: far bricks' shading normals are smoothed across bricks and open slopes' baked occlusion reads open, so the contour bands of D830 are mostly gone (L5, L14, L17, E19).
- **Heightmap import** (X8): `createVoxelWorld {start: heightmap}` and `importHeightmap` read PNG 8/16, TIFF/GeoTIFF, JPEG, WebP, BMP, PGM/PFM, raw 16-bit and EXR, in metres per pixel, written a 256 m tile at a time (a 4 km image holds at most 258 rows), one undo step; "Import heightmap…" in the world object's Inspector (E20), the manual's first workflow for large worlds (E19, E21).
- **A sea's far cache builds 2.7 times faster** (138 s → 51 s on the test world, the same files): the downsample works out identical eight-cell groups once.

## What is wrong
- The phase run at 6f2758e7 was RED: one unit case timed out (`voxel-fluid-formats`' export case; it had run 170–179 s of its 180 s for three phases, the far build with a sea: fixed by the speedup above, 87 s after) and E6 did not settle (D835's light-drain race, unchanged since 49f-a; retaken, settled at 71.4 s). Its read found one regression, L16's ponds from 250 m as square plates (D943), fixed in 2c5763e2 and retaken. Not rerun.
- Cells still show at material edges (D942: rock against soil in the cave mouth, a lane's edge on grass, a lake bed's materials), on the river's new bank band (D944), down a fall (D936: one flat water top a cell), on beaches gentler than 3 cells (D935), as a tint step between the near ring and the far field (D937), and as the rock texture's 2 m tiles on smooth ground (D946).
- Also open: D938 (undoing a new world leaves its cache folders), D945 (dotted specks across L37's grass, there before 49f-b).
- Nobody has used the Import heightmap form by hand, walked a heightmap world, or seen the banks, foam and climb-out with the water moving.

## Numbers
- Pictures (62, eight new: L37–L41, E19–E21): 19 as before, 30 changed as expected, 12 wrong (all named above); E6 and L16 in the pack are retakes.
- Perf (town, low, 720p, 30 Hz cap): 30 fps, frame p50/p95 33.7/36.8 ms, GPU frame 15.48 ms (49f-a 22.96), near 5.6, far 3.21 ms (49f-a 2.35: the smoothed normal reads 13 texels a hit, +0.4–0.9 ms), lighting 5.0 ms, page heap 620 MiB, GPU memory 1,073 MiB.
- Mesher: 15–30 % more µs a section with ground (town p50 251 → 291 µs), the caves' vertices 909 k → 699 k.
- Test time about 140 min against about 60 planned: 12 checks (about 59 min), the slow list at the opening (378 s, 29/29 green) and the slow files items touched (about 20 min), the phase run 3,406 s (10.9 GB).

## Questions
1. All natural ground has one softness: cliffs, rock faces and cave mouths are rounded like grass hills (a per-material softness would be a stored field). Default: one softness; a per-material setting only if you ask for it. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
2. Cells still show at material edges, the river's bank band, falls, gentle beaches, the near/far tint step and the 2 m texture tiles (the rows above). The far bands' last trace and the tint need the far cache's samples baked to the smooth surface (a rebake in today's format). Default: none of these in 49f-c (kits and see-through); they go on the list after 49f, material edges first. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
3. Rivers written before this phase keep their flat banks until rewritten: Problems lists them and `rewriteSplines` (no editor button yet) rewrites them, hand edits kept; nothing is rewritten on open. Default: kept. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
4. The heightmap import as built: the image is a project-folder file named by its path (not an asset record); an import closes the world's undo history before it and does not refill water, fog, props or plants; images over 8192² must be TIFF, PGM, PFM, BMP or raw. Default: kept. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
5. The phase run was RED (above); each red was fixed and proven alone, two pictures retaken, and the run was not repeated. Default: accepted as recorded; 49f-b merged and deployed on your overnight word, and 49f-c started. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
