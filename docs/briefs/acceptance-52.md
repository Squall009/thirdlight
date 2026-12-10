# 52 — draw rings and LODs

Plan `docs/plan-phase-52.md` (§4 the items, §7 decisions, §9 results). Every plan question was decided by the
independent reviewer at your word; it also judged one look during the phase (the ground's colour past the grass).
The merge into main and the deploy follow this close; the defaults below stand until you answer otherwise.

## What changed
- **Trees and props past 45 m stay models** (or flat impostors where a species asks for one) out to the mesh rings' end, about 190–235 m at low, then their far cells; the band where a prop was drawn by neither model nor cells is gone (L57, L58, L61, L69).
- **Forests past 200 m read as a wood** (D1151): far crowns are kept from their leaves' coverage, not dropped (far cache format 6, every world's far cache rebuilt once on first open); L59, L28.
- **Ends fade instead of popping**: a prop swapping to its cells, a plant at its end by size and the kit trims at 41–45 m dither out (L73, L11); grass shrinks to nothing at its reach and the ground past it takes the grass's colour at shallow view angles only (L72, L25).
- **Intel integrated graphics start at low** (the Iris Xe is the floor GPU), Apple and AMD integrated at medium.
- One table now holds every draw distance a world uses at a tier; the profiler splits the GPU time by ring (level 0, mesh rings, pieces, fine and coarse bricks, plants, cover).

## What is wrong
- **The demo at low draws a flat grey-green sheet in the middle distance** (D1305, pictures D3–D6): past the trees' models, where the mesh rings' ground should be, a sheet with square holes and grey walls; one material's shader fails to compile at low and a render pass is dropped every frame. Whether 52 caused it is unknown: production held the demo all phase, so it was first pictured after the deploy. Its frame here is 28 fps at low, GPU-bound (post 23 ms, plants 24 ms: D1304); your ~3 fps did not reproduce.
- **At low, shallow water shows its bed's colour** (E17, E18: the yard's lake reads green, D1301): this host's editor now draws at low (the Intel rule), and low's water draws no tint over the bed.
- Far crowns draw paler than their models, impostors darker; a mesh-ring roof row glows redder with black gaps at night when the take catches it streaming (L55, D1302); a cut-out leaf texture thins with distance (D1300).
- Kit trims are not drawn past the detail ring (log fronts at 60–150 m lose their window trims: L11, L14, L41); a fading prop casts no shadow while it fades.
- Motion is unverified: every fade (stipple under the upscale), plants entering and leaving the band while walking. Medium and high frame times are unverified on target hardware.

## Numbers
- Phase run at 727d1ebc: 1,120 unit files, boot 5, perf, 104 pictures (8 forest and far-fog ones retaken alone: the forest run passed its 30-minute limit; fixed, 45 min); 5,565 s. Read: 75 as before, 15 changed as expected, 8 better, 1 worse (L55), 5 new ids that hold (L69–L73).
- Perf (town, low, 720p, 30 Hz cap): GPU frame 10.15 ms (9.8–14.4, three rounds; 51b's 17.4 was host noise, 51's 10.8); near 4.34, far 3.44, shadows 1.22, post 1.13 ms (51b: 4.25, 3.11, 1.83, 1.13); page heap 563 MiB (600), GPU 1,033 MiB (1,049).
- Bench forest at low: plants 0.6–1.3 ms with trees drawn to the band's end (before: none past 45 m); 20 m tree forest frame GPU 9–11 ms against the 33.3 ms cap. Medium: frame GPU 23.4 ms (unverified on target hardware).
- Test time about 3.2 h against the hour: 7 checks (about 6.5 min each; one hit the host's full disk), 4 `--failed`, the phase run 93 min, the pictures' retakes about 55 min. Why the phase run is 90 min and the fix: roadmap "noted for after", first line.

## Questions
1. **Trees and props as models to the mesh rings' end** (then their far cells), dither fades at every hand-over, impostors only where a species asks. Default: kept as built (fly it by hand: motion unverified).
   Answer: default approved (owner, 2026-12-10).
2. **Far forests kept from their leaves' coverage** (D1151): woods read as woods at 300 m, crowns paler than the models in front. Default: kept; the colour step goes to the lighting revisit.
   Answer: default approved (owner, 2026-12-10).
3. **Grass ends at the detail ring** (no plants past it), the ground taking its colour at shallow angles only; kit trims end at about 45 m with a dither. Default: kept.
   Answer: default approved (owner, 2026-12-10).
4. **Intel integrated graphics start at low**, so on the Iris Xe shallow water shows its bed's colour (the green lake, D1301). Default: kept; low's water over a coloured bed goes to the water/lighting revisit after the merge.
   Answer: default approved (owner, 2026-12-10).
5. **The demo's middle-distance sheet and its frame** (D1305, D1304) were found only after the deploy. Default: D1305 is the first fix after this phase (trace the failing material, then the sheet), before the rest of 53; D1304's post and plant cost go to 53. The close (the review's MUST and six SHOULDs fixed) accepted as recorded.
   Answer: default approved (owner, 2026-12-10).
