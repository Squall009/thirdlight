# Keeping a Thirdlight game fast

The reasons and numbers are in `guides/performance` (read "Build it cheap
from the start" before you plan a level) and `features/performance`. This
file says how to work.

## While you plan

- Name the slowest machine and the frame rate with the owner: 60 Hz leaves
  16.7 ms a frame for everything, 30 Hz leaves 33.3 ms.
- Level geometry is a voxel world. Repeated things are instance sets,
  scatter or stamped props. Only what is used, scripted or moves is an
  object (`guides/which-tool`).
- Plan the shared materials of an area before its props ([assets.md](assets.md)).
- Mark what never moves **Static**.
- Put a range on every light and shadows on few.

## While you build

- Many equal objects draw together only while they stay equal: the same
  model, material and shadow flags. A tint, a fade or a parameter of its
  own takes an object out of its group.
- Prefer cut-out to transparent. Keep large see-through layers few.
- Spawn and load ahead of need: show a loading moment once, not a stall in
  a fight.
- In scripts, react to events; do not search all objects every step.

## When something is slow

1. **Measure Play or the export** on real hardware, at the display's cap.
   The Scene view and the headless editor say little about speed.
2. **Which side?** CPU and GPU time are separate numbers. Fewer draws do not
   help a slow GPU; smaller shadows do not help a slow CPU.
3. **Hide the suspect and measure again.** What that saves is the most any
   optimisation of it can bring. Props are often far cheaper than they look;
   characters, ground and shadows dearer.
4. **Change one thing**, then compare old and new in turns, several runs
   each. One run proves nothing.
5. **Keep it only if it helped**, with no new errors and a picture you
   looked at.
6. Look at late frames as well as the average: walking, turning, fights,
   effects seen for the first time, and changing areas.

Do not start merging, atlasing or lowering quality on a guess. If the cost
is inside the engine, write it down for the engine owner with the numbers
and the steps that show it.
