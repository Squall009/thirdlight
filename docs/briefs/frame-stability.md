# Brief: no late frames at low, medium and high

What the frame review of 2026-12-24 found, what was changed for it and what still has to be measured. The owner asked
for all ten causes to be fixed (`docs/decisions/owner-decisions.md`, 2026-12-24). The review ran without a GPU and
without the test machine: its figures are simulations with the engine's own code, or page times in Chrome with software
graphics. **No frame time on real hardware is claimed here.**

| # | Cause | State |
|---|---|---|
| 1 | Shadow and lighting programs stop the GPU while they are built (D1902) | fixed |
| 2 | Zone crossings and new kinds of lamp hold the picture (D1904: lamps; D1905: sun, ambient and sky light; D1906: objects; D1907: fog; D1908: block worlds; D1909, D1916: picture effects) | fixed |
| 3 | Lamp shadows are limited by area, not by the number of views (D1903) | fixed |
| 4 | The frame-rate control accepts a steady judder; high cannot lower its resolution (D1901) | fixed |
| 5 | The sun's cached shadow map is thrown away half-drawn (D1900) | fixed |
| 6 | Sky light is rebuilt in one frame (D1915) | fixed |
| 7 | Page work is limited per job, not per frame (D1910) | fixed |
| 8 | Big stores are copied whole when they grow (D1918: terrain; D1919: the light's blocks; D1920: ground cover) | fixed |
| 9 | A step of dynamic resolution is itself a hitch (D1911) | fixed |
| 10 | High's fog does twelve times medium's work (D1914) | fixed |

Found on the way and fixed: a light that casts shadows, coming into a scene that draws shadows, ended the picture
(D1912); lamps lit from another frame's place where nothing lit moved (D1913); coming into a look with ambient
occlusion from one without it ended the picture (D1916); and, all in the light on static models at medium and high, its
lists made anew at each change (D1921), light read where it lay before (D1922), a sun that changes at once shown as a
mix of two (D1923), bounce points left dark (D1924) and every surface's colour written in one frame (D1925). So is what
the shading reads the bounce points from, made and sent in one frame after each placement in scenes without a block
world (D1927), and a wall a bake saved between two bounce points, at times not sent (D1931). In zones with baked light:
all of it copied and sent again at low whenever a zone came or went (D1928), lamps lit live going out for some frames
at medium and high (D1934), a zone's bake read on the page (D1936), and its light given to all static models in one
or two frames at medium and high (D1929). In the lamps' shadows: boxes, copies and figures shown a moment late had none
(D1939), and an object set down elsewhere at once left its own behind (D1940). A sun, sky or window size that changed
before a still camera left stepped edges (D1941). Faults that came with the fix of cause 1 and are gone: props that
had just joined vanished for a frame (D1926), or for some where two waited for one program (D1932); at low the first
zone's props lost their baked light when another zone came or went (D1933); frames refused where the live light's
textures are made anew (D1935). One that came with the fix of cause 2 and is gone: a look with other picture effects
coming in up to half a minute late where the driver needs over three seconds for a program (D1938); one with the fix
of cause 6: every lit program built twice as a game started, its first pictures black but for a few draws (D2184); one
with the fix of cause 7: changes of the world piling up on pages far below 12 frames a second, as in software graphics
(D1937). And a block world's ground, gone for a second when its pieces were first drawn together (D2185), and whatever got
another look, gone while the driver still made that (D2186). What cause 1 had left out is done too: a start made nine
programs at once, one of them for seconds with the page standing still (D2188), and effects prepared ahead made theirs
that way when pictures were scarce (D2189); the player's character and the far landscape are in the first picture now
(D2187).
Left open: a sky picture's colours step at both ends of a fade in a look without effects
(D1917); three smaller single steps (D1930).

## To measure on hardware

- **A start** (all tiers; D2187, D2188): a game with a block world, grass and a character, first with the browser's
  shader cache empty, then with it filled. The time to the first picture and to the second, the longest gap between two
  in the first ten seconds, and what the first one shows: whether sky and character are seen before the ground near by.
- **1, programs built beside the frames** (all tiers): the first walk through a town after a cold start, and the first
  lamp, reflection, ripple and step into fog. The longest gap between two frames, `programsAfterReady`, and whether a
  shadow or a light is seen to come late (a few frames is what the change allows).
- **2, crossing between zones** (all tiers): walk from one scene into the next and back, the next one loaded without
  `unload` and the old one unloaded behind, with a new kind of lamp, a look with other fog and other picture effects in
  it. The longest gap between two frames, `programsAfterReady`, the marks `tl:post-stack` (none after the first
  picture where the looks share anti-aliasing, tone mapping and ambient occlusion), and whether the lamps are seen to
  come late. A scene that takes another's place still holds the picture, on purpose.
- **2, looks with other picture effects** (medium, high): cross into a zone whose look has ambient occlusion, another
  anti-aliasing or another tone mapping, and back. The longest gap between two frames, how long after the crossing the
  new look comes in (the programs of everything in view are built first), and whether that is seen.
- **6, the sky's light** (all tiers): a day that runs in 20 minutes and in 2, and fades between a physical sky, a
  gradient and pictures 4,096 and 8,192 wide. GPU `lighting` and the page's time while a light is made, late frames,
  whether the light is seen to step as it comes, and a picture's upload (one frame, as before).
- **3, the lamps' shadows** (all tiers): a street or a room with many shadowed lamps and people walking by them. The
  shadow passes' page time, `renderer.clusters.atlas` (`drawn` at most 4, 6 and 10, `longestWait`), and whether a
  shadow in a lesser lamp is seen to lag the one who casts it, or a carried lamp's to step.
- **7, what arrives beside the drawing** (all tiers; 60, 120 and 144 Hz): walk fast into land and props not seen
  yet, and across a zone border. The page's own time a frame (Profiler, page lane), late frames, the time the page's
  slices share (Budget), how long the last of a zone takes to come, and whether holes in the land are seen.
- **10, fog** (all tiers): a street in mist with several shadowed lamps, by night and by day. GPU `fog` at high and
  medium, and the look close to: railings and branches before a lamp, the light round a lamp while standing still.
- **8, stores that grow** (all tiers): walk a long way into land not seen yet, jump across the map in the editor and
  back, and enter a zone full of grass. GPU and page time of the frames in which the far atlas (the memory table's `farGpu`), the
  light's blocks (`voxelWalk`) and the cover's rows grow, GPU memory while two sizes are held, and how long the grass of a
  zone takes to stand.
- **The light on static models** (medium, high; D1921 to D1927): `node tools/perf/run.mjs relight --scenes
  village,props`, then a scene with many static props of its own: walk past them, let a zone full of them join and
  leave, switch the sun from dim to bright. Page time a frame (`lighting`), GPU `lighting` and `near`, late frames,
  how long new props stand without their light (a second is what the change allows), and whether the sun's change is
  seen as one. In a scene without a block world also the frame in which its bounce points are placed again.
- **Zones with baked light** (all tiers; D1928, D1929, D1933 to D1936): walk from one baked zone into the next and back, with
  lamps lit live in both. The longest gap between two frames, page time (`lighting`), how long after its objects a
  zone's light stands, and whether anything in either zone goes dark or bright meanwhile.
- **9, steps of the render scale** (all tiers): `?slowFrames=5`, then on, in a view with many objects, water and
  far terrain. The frame at a step against its neighbours (page and GPU), GPU memory (it holds the largest scale's
  textures throughout), and whether a step is seen.
- **5, the sun's shadows** (medium, high): stand still while a 20-minute day runs, then a 2-minute one. GPU `shadows`,
  late frames, and whether the shadows' steps show (0.25° at medium, 0.1° at high).
- **4, the frame rate** (medium, high; 60, 120 and 144 Hz): stand where the GPU is just over a refresh. The pacing's
  `steadyEvery` and `waitedFrames`, dynamic resolution's `unseenMs` and `scale` (Play diagnostics, `renderer.render`),
  and whether the scale settles. At high also the look at 80 % against full resolution.
