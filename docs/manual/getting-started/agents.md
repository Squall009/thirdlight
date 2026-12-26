# Working with an AI agent

An AI coding agent (Claude Code, or any client that speaks MCP) can build
and play-test your game through the same commands as the editor. It learns
the engine from the engine itself, never from reading Thirdlight's source:

- **The MCP tools** answer *what exists*. `tl_docs` serves this manual and
  the generated reference of the running build: every op, component, script
  call, graph node and limit.
- **The Thirdlight skill** answers *how to work*: the workflow, where game
  rules go, game flow, play-testing, performance habits and common traps.
  It keeps no list of ops or fields; it points into `tl_docs`.
- **Thirdlight Studio's tools**, where they are connected, make the assets
  (materials, effects, characters, pictures, sound). They are an MCP server
  of their own, set up from the Studio; the skill says when to use them, the
  Studio's own guide how
  ([Plan and make a game's assets](../guides/game-assets.md)). The engine's
  own `tl_studio` lists what is saved in the Studio and brings one in, set up
  and placed; it says which of a game's assets are out of date, brings them up
  to date, and makes one by other settings
  ([Thirdlight Studio in the editor](../features/studio.md)).

## Set up a game folder for an agent

1. Start the backend and register the MCP server once for your user, as in
   [Deployment: MCP](../../deployment.md#mcp-coding-harness).
2. Create the project in the game's folder with the project tool (or from
   the editor's project picker with **Folder on the server**):
   ```sh
   node tools/project.mjs create ~/projects/my-game --id my-game --name "My game" --template starter
   ```
   Besides `thirdlight.json` and `thirdlight/`, this installs the skill into
   `~/projects/my-game/.claude/skills/thirdlight/`. Commit it with the rest.
   For a folder that already holds a project, run
   `node tools/project.mjs register ~/projects/my-game` and then
   `node tools/project.mjs skill ~/projects/my-game`.
3. Start the agent in the folder (`cd ~/projects/my-game && claude`). The
   MCP server finds the project from the folder's `thirdlight.json`; Claude
   Code finds the skill in `.claude/skills/` and loads it when the work is
   about the game. The server's instructions send the agent to `tl_docs`
   first.

To check the connection, ask the agent to call `tl_inspect` with
`target="engine"`: it answers the engine version, the build and the manual
it serves.

## Keep the skill current

The install stamps the skill with the engine it came from (its `metadata`
in `SKILL.md`: the engine version and the first 12 characters of the skill's
digest, such as `0.1.0+3fa2c1d9e0ab`, so the stamp changes whenever the
skill does) and keeps a record of every file it wrote
(`.thirdlight-skill.json` beside them).

- Opening the project brings it up to date by itself: in the editor, or when
  an agent starts in the game's folder. A copy an older engine installed and
  nobody edited is replaced by the one this engine ships, and the agent's
  first answer says so. Commit the change with the game's next one.
- A copy someone edited, or a folder without one, is left as it is. The MCP
  server says so at the end of the first answer of a session.
- `node tools/project.mjs check <folder>` warns when the folder has no
  skill, when the installed copy differs from the one this engine ships, and
  when someone edited it.
- The install writes only inside `.claude/skills/thirdlight/` and refuses
  (changing nothing, `--force` included) when a folder or file on that path
  is a symbolic link; a name in the record that points outside the folder is
  ignored.
- `node tools/project.mjs skill <folder>` installs or updates it by hand. It never
  overwrites a copy you edited: it names the edited files and changes
  nothing. `--force` replaces it with the engine's. Keep your own notes for
  agents in the game's `CLAUDE.md` instead, so updates stay automatic.
- After an engine upgrade: rebuild and restart the backend (so `tl_docs`
  matches it), then `check --repin` once you have checked the game. The skill
  follows when the project is next opened.

A project in the data root has no game folder: set `THIRDLIGHT_PROJECT_ID`
for the MCP server and run `project.mjs skill` on the folder the agent works
in.

`tl_docs` and `tl_inspect target="engine"` answer without a project: an
agent started outside a project folder (or in one not yet registered) reads
the manual first; the other tools say which project is missing and how to
open it.

Next: [concepts](../index.md#concepts), or the
[play-testing guide](../guides/playtesting.md) an agent follows to test.
