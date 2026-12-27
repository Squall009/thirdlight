# Which tool for which job

Thirdlight offers several ways to put things in a level and to make them
behave. This page tells you which to pick. Each choice links the guide that
walks through it.

## Level geometry

A level is built as a voxel world. Block layers, heightfield terrain and
generated architecture were removed: a project that still holds them opens
without them ([Retired level systems](../features/migration.md#retired-level-systems)).

| You want | Use | Why |
|---|---|---|
| Ground, cliffs, caves, buildings, a whole world you can dig and build in | A [voxel world](../features/voxel/index.md) (looks from [voxel kits](../features/voxel/make-a-kit.md); scripts: [voxel scripts](../features/voxel/scripting.md)) | One grid of 0.5 m voxels for terrain and construction: streamed around the camera, edited by stroke commands in the editor and by `ctx.voxels` in a game, far field to the horizon |
| Floors, walls, storeys and roofs of a building | [Structures](../features/voxel/structures.md) in a voxel world | A footprint, storeys, a roof and openings written as voxels; one undo with the scene |
| A road, a path, a river, a fence along a curve | A [spline](../features/voxel/splines.md) | Writes a road or river into the voxel world, makes its own mesh and pieces |
| Interiors seen from a follow camera: walls in front out of the way | See-through ([Rendering](../features/rendering.md#see-through)) and the world's cut-aways ([the map and views](../features/voxel/map-and-views.md#cut-aways-and-voxel-views)) | See-through dithers what is between the camera and the player, never floors; a cut-away hides the storeys above |
| The ground of a side-view (2D) level | A voxel world played on the scene's plane ([2D and 3D](../concepts/2d-and-3d.md)) | The character on the plane walks on its 3D collision |

## Things placed in a level

| You want | Use | Why |
|---|---|---|
| Something the player uses, a script drives, or that moves | An object (box, model, prefab copy) | Each has an id, components, a collider and scripts |
| The same object many times, each with its own behaviour | A [prefab](prefabs.md) | One definition; placed copies follow its edits except what they override, and every spawn uses its latest contents |
| A flat figure drawn frame by frame: a person, a creature, a flame, a sign | A [sprite](../features/sprites.md) | Lit and shadowed in the 3D world; pictures from a sheet, no model |
| Birds overhead, a school of fish: life that moves by itself and changes nothing in the game | A flock, which is an [effect](effects.md#birds-and-fish) | Hundreds or thousands for one draw and no scripts; they keep together, stay in their area and flee characters |
| Many copies placed by hand: rocks, crates, grass patches | An [instance set](instance-sets.md) | Up to 65,536 copies of one model in a few draws; no ids or colliders |
| Plants laid by rules over the ground: grass, flowers, bushes, trees | A material's [scatter](../features/voxel/scatter.md) in a voxel world | Ground cover made near the camera from the voxel material it grows on; large plants placed by rule in the editor and stamped |

## Behaviour

| You want | Use | Why |
|---|---|---|
| Game rules, AI, anything with logic you want to read and diff | A [script](scripts.md) (TypeScript) | A full language and shared libraries |
| Small wiring: open a door on a signal, play a sound on a trigger | A [visual script](visual-scripts.md) | Nodes in the editor, compiled to the same kind of script |
| A door that opens on a signal, a platform that moves, a pickup | The engine's gameplay components (mover, switch, trigger, collectible) | No script at all |
| People who live in a level: a village, a market, a camp | The pack [Townspeople](townspeople.md) | Each has a day in a line of text; they find their way, talk, work, go home, and react to the player and to noises. No script |
| Enemies who shoot, or somebody who fights beside the player | The pack [Guards](guards.md) | They see, hear, take cover, take turns and come round your side in any level with colliders. No script |
| A cutscene: cameras, a character walking to a mark, fades, sounds | A [timeline](timelines.md) (its Character track walks a player character) | Timed on a ruler and previewed in the editor; scripts play it, and `ctx.character` walks a character without one |
| The next level, a title, a restart | A director script with [`ctx.scenes`](game-flow.md) | Your game owns its flow; the engine only loads, unloads and picks the active look |

Scripts and visual scripts run the same way (see
[the step model](../concepts/scripts-and-the-step-model.md)). Pick by who
edits them: a programmer reads a script in a diff; a designer reads a
graph.

## Editor or API

Every tool above is the same set of commands in the editor and through the
API (the HTTP commands, or MCP for AI tools). Use the editor for what you
judge by eye — sculpting, painting, lighting, looks. Use the API for what
should be repeatable — generated layouts, imported data, setup applied to
many scenes. See [The editor and the API](../concepts/editor-and-api.md).
