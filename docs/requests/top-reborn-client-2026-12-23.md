# Answer to Top Reborn, 2026-12-23: rigs, effect pictures, the ground on medium

Read against the open rows of `docs/engine-gap.md`. **All of this needs a new export of the game.**

**Fixed.**

- **The ground on medium (found here, not asked for).** Four of the pooled ground's programs passed one value too many
  between their stages and the graphics card refused them: white holes in the ground on medium. All fit now, on medium and
  high.
- **W35, C2.** A rig carries every clip a body has (the limit was 64 a file and 262,144 numbers a model; now 1,024 and
  4,194,304 after packing). Nothing to choose or name: wings follow the back in all 101 to 245 clips.
- **W32, the memory that remained.** The rigs were 707 MB of JSON in `r72863`, all read at the start and copied to the
  simulation. They are packed now and a clip is read when it first moves a socket: 82 MB for the same models (more with
  the clips W35 adds). On the floor GPU's machine the simulation's heap went from 669 to 208 MB, the page's from 446 to
  241 MB, and the login screen opens at 8.6 s, not 13.5 s. No leak was found in five and a half minutes of play.
- **W34.** A billboard's picture and a flipbook's rows are upright and in order, for PNG and KTX2 alike (the 2 × 2 digits
  sheet, looked at). **Turn the nine flipped sheets back.** Every PNG sprite was upside down as well, so one that looks
  wrong after this was drawn to suit the fault.

**Done earlier, close them:** W25, W26, W28, W18, W23, U16, U17.

**Open, in the order planned:** W33 (one draw for a character's outfit; what it can save is measured first), W30 (exports
that block the backend), W31 (one draw group for single static models), W29, W24 (needs a Windows machine), U14, D1, W11,
W12, W15. W16 waits for the owner; W27 is put off by the owner.

**Please check on your side and close if gone:** N3, N4, N12, N15, W4, P5, W10, W13, W14.
