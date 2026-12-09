# 51 — fog

Plan `docs/plan-phase-51.md` (§4 the items, §7 decisions and the independent review, §9 results), approved 2026-12-07
with every default; the format questions were decided by an independent reviewer at your word (2026-12-07), who also
added patchy fog bodies at your request. The merge into main and the deploy follow this close; the defaults below
stand until you answer otherwise, and an answer changes them in a later item.

## What changed
- **Fog is lit and drawn as a soft volume**: the sun and the sky light it (greyer by day, dark at night); banks thin toward their edges and end in the air, no more cell steps or square cards (D841 fixed; L23, L24, L62, E8, E10). A gas material can set how lit it is, a glow, and a wisp size.
- **Patchy fog bodies**: a fog body's Patchiness and Patch size leave clear lanes and thin places between banks, like real ground mist (the fog brush also paints through the noise mask).
- **Walking through fog leaves a lane** that drifts with the wind and fills back over the gas's regrow time, at medium and high (`interactive` on a gas material; E31).
- **Fog is seen far away**: a bank stays visible at 300 m and at 2 km, joined to the near fog with no seam (L64–L66); every world's far cache rebuilds once on first open (about 40 min for the 8 km test town).
- **Scripts can change a fog box's colour and thickness** while the game runs, and a save keeps it.

## What is wrong
- **Fog inside a structure's own grid** (fog painted inside a house or ship that is its own grid) is no longer drawn (D1200): fog bodies and world fog are. A grid can turn by any angle, so it needs its own resample.
- **The far bank at 2 km reads as a small pale patch with straight edges** (D1202), and at 300 m from one side as soft rounded boxes (L64); from the other side it reads as a cloud bank.
- **Lamps do not light fog** (froxels were cut by your q5 default: the march carries the look); fog at night is near black outside sunlight.
- A large lit bank is greyer than the old flat white, so auto-exposure brightens the whole view a little (L23, L12). Two bench screens changed for reasons outside fog (E11's plant pick, D1203; E20 shot before the view drew, D1204).
- Motion is unverified: the wake in E31, light shafts under a moving sun at medium and high, the near/far hand-over while moving. Medium and high frame times are unverified on target hardware.

## Numbers
- Phase run at 29fdf0e8: 1,099 unit files GREEN, boot 5, 96 of 96 pictures settled, 5,065 s, memory peak 11.0 GB. Read: 76 as before, 12 expected, 1 better (E8), 5 new ids that hold, 2 unexplained bench changes (not fog).
- Perf (town, low, 720p, 30 Hz cap, three rounds): GPU frame 10.8 ms (8.08–11.05) against 53.0's 10.81 and 50's 11.31; near 4.18, far 3.19, shadows 1.73, post 1.01 ms (0.99 in 53.0); page heap 573 MiB, GPU 1,074 MiB. The town has no fog, so this is the cost with fog absent: none.
- Fog's own cost at low on the stand-alone bench: the march at half resolution 0.31 / 0.46 ms (32 / 64 steps, whole view); the wake's pass 0.36 ms (why low leaves it off). In Play the fog's cost read below this shared host's noise.
- Test time about 3 h 20 min against the hour's budget: 13 checks and 5 `--failed` runs (about 95 min, several on a host at load 20–50), slow-list runs (about 22 min), the phase run 84 min (the fog pictures add about 10 min).

## Questions
1. **Fog is lit by default**: every fog now takes the sun and sky (greyer by day, dark at night); a gas set to Lit 0 keeps the old flat colour. Default: kept; lamps lighting fog comes after the merge (noted for after).
2. **Fog inside a structure's own grid is not drawn** (D1200). Default: fixed in a later phase, after the performance pass, unless a game needs it sooner.
3. **The walking wake is off at the low tier** (its pass costs about 0.36 ms on this GPU). Default: off at low, on at medium and high; please walk through a bank by hand at medium to judge it.
4. **Far fog at 2 km is a pale patch** (D1202). Default: accepted for now; revisited with 52's draw rings.
5. **The close**: the review's two MUST items fixed (the far fog's rebuild after any edit, hull data nothing drew), D1200 left open as above, three later findings explained without code changes. Default: accepted as recorded; merged and deployed.
