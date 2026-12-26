# Play-test with the headless runner

**Goal:** play your game start to finish without anyone at the keyboard —
from the title, through New game, to collecting an item — twice, and check
that both runs agree. What the play tools do in full:
[Play tools](../features/play-tools.md).

The runner plays from the game's start with an **input script**: a list
of `tl_input_exercise` frames counted from the run's first step. It
observes the fields you name at the steps you name and prints JSON with
each run's **digest** (a fingerprint of the whole simulation state). A
deterministic game gives the same digests every run. With no editor open,
the backend plays in its own headless editor.

## Through the API

There is no editor path: the runner is a command-line and MCP tool.

1. Write the input script, `walk.json`:
   ```json
   [
     { "stepOffset": 30, "ui": ["submit"] },
     { "stepOffset": 400, "steps": 60, "actions": { "move": { "v": -1, "p": "none" } } },
     { "stepOffset": 600 }
   ]
   ```
   Step 30 presses the focused title button; from step 400 the player
   walks left for 60 steps (half a second at 120 steps a second); the last
   frame only makes the run last to step 600.
2. Run it against the running backend:
   ```sh
   node tools/playtest.mjs ~/projects/my-game --input walk.json \
     --fields mode.current,counters,scenes.loaded --at 300,599 --runs 2
   ```
   (`--project <id>` instead of the folder for a project in the data root;
   `--origin` and `--token-file` when the backend is not the default one;
   `--players 2` starts with [two players](../features/players.md#trying-it), and a
   frame's `players` says what the second does.)
   The output lists, per run, the observations at steps 300 and 599 and
   at the end, and at the top `"deterministic": true` with no
   `mismatches`. The exit status is 0 when every run finished and they
   agreed, 1 otherwise.
3. Useful options: `--threads both` plays each run in the simulation
   worker and on one thread; `--scene` and `--mode` start somewhere else;
   `--variables vars.json` gives scripts `ctx.save` values at the start;
   `--out result.json` keeps the result.
4. **From an AI tool**: `tl_playtest {frames, observe: {fields, atSteps, uiValues}, runs, threads}`
   does the same.
5. **A bot that decides as it plays**: `--driver bot.mjs`, a module in the
   game folder whose default export `async (game) => result` calls
   `game.step(frames)` (returns the observation after them), `game.wait(n)`,
   `game.observe()` and `game.log(text)`. Drivers run from the command
   line only, and they are game code: keep them in the game's repository.
6. **A large UI view model**: an observation carries `ui.values` only while
   the whole view model fits 4 KiB (else only its key names in
   `ui.valueKeys`). Name the keys you check: `observe: {uiValues: ["inv",
   "hub"]}` in the spec (`--ui-values inv,hub`) puts them in every
   observation whatever the model's size, and a driver asks per call with
   `game.observe({uiValues: [...]})` or `game.wait(n, {uiValues: [...]})`
   (instead of the spec's). The limits are `tl_game_observe`'s: 1–16
   top-level keys of 1–64 characters; a key not returned is named in
   `ui.valuesLeftOut`.

7. **Typing into a form**: a frame's `text` (1–256 characters) is typed at
   the end of the focused UI text input on the frame's first step, after its
   click, as typing writes it (the pad keyboard's field, else the field a
   click focused, else the focused document's focused input): `[{ "stepOffset":
   0, "text": "pilot" }, { "stepOffset": 10, "ui": ["down"] }, { "stepOffset":
   20, "text": "hunter2" }]`. The input's change events follow, and a
   recording holds only those (a password's by length), never the text; the
   exercise's result and each run report `typed` (the characters typed). With
   no input focused nothing is typed and the play's Problems says so. A
   replay never types: it replays the events.

**Step by step by hand.** In a running Play, `tl_input_exercise` with
`restart: true` starts the run over and applies its frames from the first
step; `hold: true` holds the game after the last step until the next
exercise, so you can observe, decide and go on exactly where you left off.
`tl_game_observe`'s `run.lastInput.digest` is the digest after the last
exercised step.

## Which to use

Use the runner (or `tl_playtest`) for anything you will check again:
before a commit, after an engine upgrade, in an agent's loop. Use
step-by-step exercises to explore a problem, and the editor's Play to look
and listen.

## Pitfalls

- **Frames count from the run's first step** and must be strictly
  ascending by `stepOffset`; steps no frame covers are neutral.
- **A test frame's action needs `p`** (`"none"`, `"pressed"`,
  `"released"`).
- **The runs disagree?** Something in your game depends on more than its
  input: wall-clock time, `Math.random` instead of `ctx.random`, or state a
  script keeps outside its `state`. The `mismatches` say at which step the
  digests first differ; observe more fields there.
- **A script that throws is switched off; the game runs on.** That script
  on that object stops for the rest of the run (the rest of the game keeps
  stepping). `tl_diagnostics`' `runtime.errors` lists the error once, with
  its object (`entityId`), step and source line; the project's Problems
  name the script (one line per different error); a play-test's run lists
  it among its `errors`. A run
  still ends with `state: "failed"` (and a play-test with
  `playtest_game_failed`) when the engine itself fails, such as the
  physics, or a script's `prepare` or `instantiate` at the start.
- **A long test keeps its play alive by using it.** A play ends after 30
  minutes with no observe, input or other call ([how long a play
  lives](../features/play-tools.md#how-long-a-play-lives)); while it lives,
  a scene loaded again late in the test is still served.
- **`ctx.log` lines are listed among the run's `errors`** (code
  `behavior_log`); look at `code` before you treat one as a failure.
- **Copies are one row.** The same error from 16 copies of an object, or
  the same line logged every step, is one row with `count`, `firstStep`
  (`stepIndex` is the newest) and the first few objects in `entityIds`; the
  Console shows it as `×16` with the objects. The play log keeps 32 rows, and log lines
  never take more than half of them while errors need the room.
- **A big scene's answer is trimmed, never refused.** `tl_diagnostics` and
  `tl_game_observe` fit 16 KiB. Over it, copies are folded first, then the
  other lists lose their oldest rows (longest first), then `runtime.errors`
  its oldest log lines, then whole parts go (largest first); errors go
  last, and an observation's header (ids, step, `state`, `error`) never.
  The answer's `trimmed` note says what went, by path, with counts
  (`lists`, `omitted`, `merged`, `logEntries`, `errorEntries`).
- **Ask for only what you need** with `sections`: `tl_diagnostics
  {playSessionId, sections: ["runtime"]}` (the errors and logs), or
  `tl_game_observe {playSessionId, sections: ["player", "mode", "scenes"]}`
  (the header always comes too). An unknown name is refused with the list
  of valid ones.

Related: [title, new game, restart and scene changes](game-flow.md),
[input and rebinding](input.md), [export](export.md).
