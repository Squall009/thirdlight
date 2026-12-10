# 51b — fog lit by lamps, and a structure's own fog

Plan `docs/plan-phase-51b.md` (§4 the items, §7 decisions, §9 results), from your two acceptance-51 answers
(2026-12-08); its internal questions were decided by the independent reviewer at your word, who also added 51b.4b (a
fog body as a house's child). The merge into main and the deploy follow this close; the defaults below stand until
you answer otherwise.

## What changed
- **Lamps light fog**: point, spot and area lights light the mist, fog volumes and far fog round them as a soft glow; a shadowed lamp does not light mist through a wall, an unshadowed one does (as it lights the ground); L67.
- **A structure's fog is its own**: street fog stops at a house's box and the house shows only fog placed in its own grid, so a room can hold smoke beside outdoor mist (D1200 fixed; L68).
- **Placing fog in a house**: the Structure editor paints, erases, smooths and fills fog on the house's grid; a fog body inside a house writes the house's fog, and moves with it when it is the house's child, as a table does (E32).
- The editor shows a fog body's box on the house's axes and says which fog it writes; a world fog stroke that reaches into a house says it will not show there.
- A lamp-lit fog box no longer shows its far face (D1250), a lamp's beam edge in mist is smooth (D1252), a duplicated house's fog stays its own (D1253, D1254).

## What is wrong
- **Indoor smoke reads near-black by day at low** (D1251): a room's fog gets only the dim indoor light, darker than its sunlit walls.
- At low, lamp-lit mist has a fine grain in a still frame (lamps are read every 4th step); a fog box lit by a lamp still shows a faint outline, as by day.
- World fog is cut to a house's whole box: in an L-shaped or winged house's yard (29–38 % of such a box is open air) outdoor fog does not show; indoor fog is not seen from past about 32–64 m.
- L54 (fires at night) caught its fires unlit once: a fire's light blinks off on some frames (D1256, the effects code, not 51b).
- Motion is unverified: lamps moving through fog, a house moved with its fog body, the grain settling. Medium and high frame times are unverified on target hardware.

## Numbers
- Phase run at 3b990b06: GREEN, 1,106 unit files, boot 5, 99 of 99 pictures settled, 5,321 s. Read: 86 as before, 9 expected, 3 new ids that hold (L67, L68, E32), L54 a flake (D1256).
- Perf (town, low, 720p, 30 Hz cap; the town has no fog): GPU categories as in 51 (near 4.25, far 3.11, shadows 1.83, post 1.13 ms; 51: 4.18, 3.19, 1.73, 1.01); the frame's intercept read 17.4 ms on a loaded host (13.1–21.8, two rounds) against 10.8: noise, not a cost.
- Lamps in the march at low (stand-alone, the whole view, every lamp listed: an upper bound): no lamps 0.31 ms; 4 lamps 0.52 ms and 16 lamps 1.1 ms at every 4th step (3.6 ms at every step).
- Test time about 3 h against the hour: 12 checks (about 7 min each on a loaded host), one `--failed`, the phase run 89 min.

## Questions
1. **Lamps light fog by default**, every lamp type; an unshadowed lamp lights mist through walls as it lights the ground, a shadowed one does not; at low a fine grain in still frames. Default: kept as built.
   Answer: default approved (owner, 2026-12-09).
2. **Street fog stops at a house's whole box** (the box props use), so a house's yard inside its box shows no street fog; indoor fog is painted in the Structure editor or laid as a fog body inside the house. Default: kept.
   Answer: default approved (owner, 2026-12-09).
3. **A fog body moves with its house only when it is the house's child** (as a table); a copied house keeps only its child bodies' fog. Default: kept.
   Answer: default approved (owner, 2026-12-09).
4. **Indoor smoke is near-black by day at low** (D1251). Default: left for the lighting revisit after the merge.
   Answer: default approved (owner, 2026-12-09).
5. **The close**: the review's three MUST items fixed, D1250, D1252–D1255 fixed, L54's dark take not caused by 51b (D1256 open). Default: accepted as recorded; merged and deployed.
   Answer: default approved (owner, 2026-12-09).
