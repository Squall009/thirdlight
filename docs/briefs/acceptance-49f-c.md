# 49f-c — kits and see-through on voxels

Plan `docs/plan-phase-49f.md` (§4's 49f-c rows, §7 decisions and the review, §9 results). Run through without stopping
for approval on the owner's word of 2026-12-02 night: the defaults below stand, merged and deployed at this close; an
answer later changes them in a later item. This closes 49f; 49g (lighting) waits for you to read its proposed plan.

## What changed
- **Kits textured by a project material** (X5): a kit names a material (`material`) whose colour, normal and ORM maps its pieces draw, so an image-free GLB gets a real sheet (E22); the kit section has a material picker and Play and exports ship it. A kit is written at format 2 only when it names one.
- **Open, optional detail rules** (X6): the kit's slots are an open table whose rows name their finders; an unfilled slot draws plain, a slot the engine does not know is kept and warned about in Problems, and a new slot is a row plus its finder with no kit rewritten.
- **Seams on flat walls** (X7): a rail where two wall materials of one role meet on a plane, horizontal and vertical (E23), from each material's kit that fills the slot; where both do, both draw and Problems names the two kits, materials and a place (no winner).
- **See-through on voxel cells**: the round dithered hole (its diameter the existing radius setting) is cut only from the cells between the camera and the subject inside the circle, floors and anything beside or behind solid (E24–E26); the cut-away takes the room's columns from the head up, every storey above, roofs and the placed models standing there (E13); the room-shell boxes are gone (D730, D866 fixed).
- **A streaming hang fixed** (D955, older than 49f-c, 3 runs in 19): a second edit under one drawn level-1 node could never swap in, leaving a coarse floor and missing kit pieces (L6, L7 in this run, retaken).

## What is wrong
- **D950**: with see-through on, the near pass costs 3.4–4.9 ms more on the L-room camera at low (16.0–16.7 → 20.0–21.0 ms; the house camera no change); not the cell read, the arming or the selection, cause not found. Your aim was a lower cost.
- The see-through and cut-away are seen only in stills: nobody has seen them follow a walking player or an orbiting camera. A room wider than 64 m is cut a little past its edge (a texel covers several columns).
- E22 now frames the stairwell from the upper storey (the yard's earlier screens move its start view), so the roof-edge pieces are not judged in it.
- Lighting noticed but not filed (your rule): L27's shade under the tree crowns and L2's bright wall patch are gone.

## Numbers
- The phase run at c9f763a9 was GREEN: units 1,037 files, boot 5, pictures 67 of 67 settled, 3,165 s, 10.6 GB. Read: 56 as before, 9 changed as expected, 2 wrong (L6, L7: D955, fixed and retaken; none wrong in the pack now).
- Perf (town, low, 720p, 30 Hz cap): 30 fps, frame p50/p95 33.2/41 ms, GPU frame 18.96 ms (49f-b 15.48), near 5.91, far 3.19, lighting 5.58, fluids 0.48 ms, page heap 660 MiB, GPU memory 1,026 MiB.
- See-through's cell choice: 2,594 reads (steep camera) and 727 (level) a subject on the town house, bounded at 65,536; a move uploads only the mask's changed box (780–798 bytes against 507,904).
- Test time about 102 min: 8 checks (about 37 min), the slow list at the opening (375 s, 29/29 green), the phase run 3,165 s.

## Questions
1. D950: see-through on voxel cells costs up to about 4 ms more on one camera at low than the old wall sections did, cause not found. Default: kept as built (it is right where the old one was not: D730, D866), the cost on the performance list (row 54) for the pass after the lighting phase; the alternative is the old shell boxes for the thinning and cells only for the cut. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
2. The cut-away as built: whole columns from the head up over the room and its walls, every storey above, the placed models there cut too, a straight cut edge; a model's own bounds still thin it in see-through. Default: kept. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
3. Seams: walls only (no floor seams), none where a face looks into an opening or the ground; an overlap is found from the cells a stroke changed and warned about in Problems, never refused. Default: kept; floor seams are a later row and finder. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
4. A kit naming a missing material is a kit-check error (its pieces fall back to their models' own looks), and deleting a material a kit names is never refused; only the colour, normal and ORM maps are read (no graph, no emissive). Default: kept. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
5. 49f is finished (a, b, c merged on your overnight word). Plan 49g (lighting, `docs/plan-phase-49g.md`) is PROPOSED with four paths and five questions of its own. Default: nothing of 49g starts until you have read it and answered. Answer: the default stands (owner, 2026-12-04: "All of the defaults are acceptable").
