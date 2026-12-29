# Trial: a frame of the engine drawn by a native program

An experiment, not part of the engine and not meant to be merged. It answers how fast a native, multi-core render loop
draws what the engine's page draws, with the same shaders.

- `capture/`: a window (Electron) with an exported game in it. `record.js` notes every WebGPU object and the commands of one
  settled frame, reads the buffers and textures back, and keeps them in a folder. That folder holds the game's content.
- `src/`: a Rust program (wgpu, Vulkan) that makes the same objects from that folder and draws the frame: once as captured
  (`=`), once with a loop of its own that finds what each view sees, orders it and records the draws on several cores.
- `run.mjs`: both steps on a Windows PC.
- `windows/`: the program built from `src/` (`cargo build --release --target x86_64-pc-windows-gnu`).

What it leaves out, and what a frame of the engine also does: animation, cloth, effects' simulation on the processor,
streaming, choosing levels of detail, and taking over the simulation's state. The bytes these wrote in the captured frame are
written again, unchanged. The card's own work (its visibility lists, light, post effects) is all there.

The engine's own figure for the card (`gpuMs`) holds the draw passes that three.js times and no compute passes, so it is not
comparable with a whole frame. `record.js` therefore times every pass of the page's running frames (`passes.json`) and the
program does the same with `--passes`, side by side. `--unchecked` leaves out the checks the library adds to shaders,
`--plain` gives resources no more usages than the page did, `--api dx12` uses the interface the browser uses on Windows.
`run.mjs` takes these as `"runs": [["--passes", "--unchecked"], ...]`.
