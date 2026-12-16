# Fix batches 8a and 8 — TOP Reborn W19, W17, S1, W20-A

Owner 2026-12-16 (register row; `gap-triage-2026-12-16.md`). The reviewer's rules T1–T10 in the triage page are binding.
8a ships alone first; 8 follows on a fresh branch. Lean: one `tools/gate.sh check` before each merge.

| Row | Request | Builds (rules) | State |
|---|---|---|---|
| 8a.1 | W19 (P0): script part writes refused in Play and exports | T1, T2: `partFor` on v5 model fact rows; test through the real builder, validator and page path | done — fact rows carry `partFor`; page's part table from facts only (`partRigsOf`); real-export test, fails without the fix; browser unverified, ef4343f21 |
| 8.1 | W17: part LODs at first import | T3, T4: `importAssets {…, partFor}`; per-file reject; new files only | done — new models parts before conversion (skinned levels in v1); bone misses rejected alone; known file with another rig `part_for_differs`; HTTP tests; editor dialog has no rig picker, f24b3decc |
| 8.2 | S1: coarse browser/OS on `ctx` | T5, T6: `ctx.system`, shared classifier, "other" in every Play, "desktop" in desktop exports, recording header | done — `classifySystem` (shared), start argument to worker/host/runtime, Play reads other, recording header + replay digests tested; export in a real browser and the desktop build unverified, 23720029b |
| 8.3 | W20-A: instance sets cost only what is in view | T7 profile + counts first, then T8–T10 in the profile's order | not started |

Internal calls (one line each):
- 8a.1: `partRigsOf(content)` moved to `game-host` `runtime-content.ts` and exported, so the test runs the page's own function; it reads `facts` only (v4 builds' facts are their asset rows, which carry `partFor`).
- 8.1: `partBonesRefusal` exported from commands and re-exported by workspace (the backend imports no command code), so the folder import runs the command's own check per file.
- 8.1: a known file whose record names another rig is reported `part_for_differs` in `folderImport.rejected` (a report code, not a command error); the editor's folder import sends no `partFor` (MCP and scripts of the command only).
- 8.2: a recording file is `{start: {system}, frames}` (a bare list from before still reads); `recordingFileParts` in project-model (backend reads it through the limits subpath), `parseRecording` in runtime.
- 8.2: `ctx.system` is non-optional in the typings: a host that gives no families reads `other` (the runtime's fallback); graph nodes Browser and Operating system (string outputs).
- 8.2: ChromeOS reads os `other`; Opera, Samsung Internet, Yandex, UC and Vivaldi read browser `other` (Chromium-based, not Chrome).
- 8.2: "every Play" is proven on the game host Play composes (both threading modes, no families given); the Play page passes none.
