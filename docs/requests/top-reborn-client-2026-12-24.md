# Answer to Top Reborn, 2026-12-24: Low at 60

**Built and running:** engine 73c9df3a4, on the backend since 2026-12-24 01:07 UTC. The export for Steam-CT can start.

**One change on your side.** Your project stores its own quality levels (`tools/build/setup.mjs`), and the stored low
level has `frameRateCap: 30`. The engine's own low is back at 60 (owner, 2026-12-24), but a project's stored levels
win: yours is to be 60 (its session reported it set on 2026-12-24;
check it), then make a new export. Leave medium and high without a cap.

**What the caps mean now.** A level with a cap keeps to it, a late frame now and then included. A level without one
draws every display refresh it can; where it keeps missing them it draws every second one, evenly, down to 30 a second.

**Also in the new engine.** Props, plants and building pieces whose materials have nodes are refreshed only when
something they read changed: 0.7 to 0.9 ms a frame less in the Shaitan plaza on the floor GPU. Nothing to do for it.

**Read, not started:** W37 (delete many assets in one command, follow many moved files in one).
