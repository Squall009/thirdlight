# Thirdlight manual

Thirdlight is a game editor and engine that runs in your browser. A server
holds your projects; the editor, scripts and AI tools all edit them through
it. A finished game is exported as a folder of static files that runs on any
web server, without Thirdlight.

This manual has four parts:

- **Getting started** takes you from an install to an exported game.
- **Concepts** explains the ideas the rest of the manual builds on. Read it
  once before you build something larger than the starter scene.
- **Guides** walk through one task each, in the editor and through the API.
- **Reference** lists what the engine offers: every component, field,
  command, script call, graph node and limit. It is generated from the
  engine's source, so it always matches the engine it came with.

Running the server itself (a service, a reverse proxy, the access token,
backups, the MCP connection) is described in
[Deployment](../deployment.md).

## Getting started

1. [Install and start Thirdlight](getting-started/install.md)
2. [Your first project](getting-started/first-project.md)
3. [Your first Play](getting-started/first-play.md)
4. [Your first export](getting-started/first-export.md)
5. [Working with an AI agent](getting-started/agents.md)

## Concepts

- [Projects and scenes](concepts/projects-and-scenes.md)
- [Objects and components](concepts/objects-and-components.md)
- [Prefabs](concepts/prefabs.md)
- [Assets](concepts/assets.md)
- [Scripts and the step model](concepts/scripts-and-the-step-model.md)
- [The game shell](concepts/game-shell.md)
- [Game flow belongs to your game](concepts/game-flow.md)
- [2D and 3D: planes, not project kinds](concepts/2d-and-3d.md)
- [Existing projects keep their look](concepts/existing-projects.md)
- [The editor and the API](concepts/editor-and-api.md)
- [Streaming and budgets](concepts/streaming-and-budgets.md)

## Guides

Each guide gives the editor path and the API path, and says which one to
use and why.

- [Which tool for which job](guides/which-tool.md)
- Building worlds
  - [Voxel worlds: the chapter, in order (cells and materials, kits, creating a world, the world editor, structures, water, fog, splines, props and plants, scatter, the map and views, streaming, edits and undo, exports and saves, scripting, agents, limits)](features/voxel/index.md)
  - [Level editors: the voxel world editor, vertex paint, decals and their keys](guides/level-editors.md)
  - [Brushes: settings, cursor and keys](guides/brushes.md)
  - [Dress a scene with instance sets](guides/instance-sets.md)
  - [Moving from block layers, terrain and generated architecture](features/migration.md#retired-level-systems)
  - [Lighting and baking](guides/lighting.md)
  - [Sky, fog and environment presets](guides/environment.md)
- Objects and look
  - [Plan and make a game's assets](guides/game-assets.md)
  - [Thirdlight Studio in the editor: saved assets added ready to use, updated with one click, and their settings changed in the scene](features/studio.md)
  - [Make and spawn a prefab](guides/prefabs.md)
  - [Material graphs](guides/material-graphs.md)
  - [Trim sheet spec: authoring a sheet for models](guides/trim-sheet-spec.md)
  - [Height in alpha: layers that blend along their stones](guides/height-in-alpha.md)
  - [Decals](guides/decals.md)
  - [Vertex paint](guides/vertex-paint.md)
  - [Effects](guides/effects.md)
  - [The animator](guides/animator.md)
  - [Motion matching: steps picked from recorded motion](guides/motion-matching.md)
  - [Sprites: flat, frame-animated figures in the 3D world](features/sprites.md)
  - [Cameras](guides/cameras.md)
- Game logic
  - [Write a script and a shared library](guides/scripts.md)
  - [Visual scripts](guides/visual-scripts.md)
  - [Title, new game, restart and scene changes](guides/game-flow.md)
  - [Game modes](guides/game-modes.md)
  - [Switching to a plane and back (a side-view stretch in a 3D level)](guides/switching-to-a-plane.md)
  - [Saves](guides/saves.md)
  - [Characters that walk by themselves: sent by a script or a patrol](features/walkers.md)
  - [Characters that notice others: sight, hearing, memory](features/senses.md)
  - [Ways through a level and places to go to, for scripts: `ctx.nav`](features/navigation.md)
  - [Climbing and parkour: ledges, walls, obstacles](features/climbing.md)
  - [A level to climb](guides/climbing.md)
  - [People with a day of their own: they work, shop, talk, go home at night, and run from a bang](guides/townspeople.md)
  - [A street full of people: who is bumped into and how they show it](guides/street.md)
  - [Enemies and allies who fight from cover, for any project](guides/guards.md)
  - [A first person shooter: the Shooter starter, how it works, how to change it](guides/first-person-shooter.md)
  - [Input and rebinding](guides/input.md)
  - [Local co-op players](guides/co-op.md)
  - [Several players: settings, devices, joining, scripts](features/players.md)
  - [Put your game online: friends join from their own machines](guides/online-coop.md)
  - [Playing together online: what everybody shares, hosting and joining, scripts, saves](features/playing-online.md)
  - [Online games with a server of their own: a connection, messages in the step, networked objects, testing without a server](features/online.md)
- Presentation
  - [A HUD and menus with UI documents](guides/ui-documents.md)
  - [Graphics settings for players: presets, every setting by itself, and the menu for them](features/graphics-settings.md)
  - [Dialogue](guides/dialogue.md)
  - [A cutscene with a timeline](guides/timelines.md)
  - [Audio](guides/audio.md)
- Shipping
  - [Play-test with the headless runner](guides/playtesting.md)
  - [Measure and budget performance](guides/performance.md)
  - [What a game has to do to run fast: scripts, draws, loading, light, large maps](guides/fast-large-games.md)
  - [Export](guides/export.md)
  - [Desktop export: Windows, Linux, Steam Deck](guides/desktop-export.md)
  - [A dedicated server: settings, commands, browsers, saves](guides/dedicated-server.md)
  - [Limits](guides/limits.md)

## Features

[Features](features/index.md) holds the full description of each feature
area, one page per area: everything a feature does, its settings and its
edge cases. New: [Graphics settings for players](features/graphics-settings.md), [Thirdlight Studio in the editor](features/studio.md), [Several players](features/players.md), [Playing together online](features/playing-online.md), [Characters that walk by themselves](features/walkers.md), [Characters that notice others](features/senses.md), [Ways through a level](features/navigation.md), [Climbing and parkour](features/climbing.md), [Online games](features/online.md), [Voxel worlds](features/voxel/index.md), [Occlusion culling](features/occlusion.md). Growing now: [Sprites](features/sprites.md), [Decals](features/decals.md) and
[Vertex paint](features/vertex-paint.md) (painted in the Scene view or over
MCP and drawn; the phase's acceptance follows).

## Reference

[The engine reference](reference/index.md): objects and components, content
documents, command ops, the script API, node graphs, limits and defaults.
