# Objects and components

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

An object (entity) is a node of a scene: its own fields below, and components that give it a look, physics, gameplay and scripts. Components are set with the `setComponent` op (or the Inspector).

<a id="entity"></a>
## Object fields

An object in a scene.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `id` | string, id, 1–64 chars |  |  | **Id.** The stable object id. (required; written by a tool; scripts read; format id) |
| `name` | string, name, 1–128 chars |  |  | **Name.** The name shown in the Hierarchy. (scripts read; format name) |
| `parentId` | object id | `null` |  | **Parent.** The parent object (none: a scene root). (may be null; scripts read) |
| `parentPart` | string |  |  | **Parent part.** Under a linked copy: the path of the copy's part this object hangs from (none: the copy's root). (written by a tool) |
| `active` | bool | `true` |  | **Active.** Inactive objects are not in the game (an object a script switches off stays loaded but is not drawn, collides with nothing, fires no trigger and does not tick). (stored only when not the default; scripts read and write) |
| `visible` | bool | `true` |  | **Visible.** Drawn (with its children, their lights and effects). Off: the object starts hidden until a script or a timeline shows it; it still collides, triggers and ticks while hidden. (stored only when not the default; scripts read and write) |
| `locked` | bool | `false` |  | **Locked.** Cannot be selected in the Scene view. (stored only when not the default) |
| `static` | bool | `false` |  | **Static.** Never moves (baked lighting, cheaper rendering). (stored only when not the default; scripts read) |
| `keepLoaded` | bool | `false` |  | **Keep loaded.** Survives scene changes (with its children and scripts): loading, unloading or reloading its scene, or loading a save, never destroys it. On a root object (or one in folders). (stored only when not the default; scripts read and write) |
| `tags` | int | `0` | 0 – 4294967295, step 1 | **Tags.** The tag bits (a 32-bit mask of the project's tags). (stored only when not the default; scripts read) |
| `components` | components (57 kinds) |  |  | **Components.** What the object is and does. (required; allowed: `transform`, `model`, `box`, `sprite`, `materials`, `materialParams`, `effect`, `surface`, `instances`, `fogVolume`, `probeVolume`, `decal`, `vertexPaint`, `windZone`, `interactor`, `collider`, `physicsBody`, `controller`, `characterBody`, `walker`, `senses`, `virtualCamera`, `cameraPath`, `cameraRegion`, `socketAttach`, `viewAttach`, `light`, `playerSpawn`, `mover`, `trigger`, `switch`, `health`, `collectible`, `patrol`, `hitbox`, `climbVolume`, `climbable`, `ledge`, `gravity`, `audioSource`, `animator`, `parts`, `faceMovement`, `modelAnimation`, `behavior`, `prefab`, `folder`, `behaviorGroup`, `sharing`, `netObject`, `netTransform`, `spline`, `voxelWorld`, `voxelStructure`, `waterBody`, `fogBody`, `voxelPortal`) |

<a id="component-index"></a>
## Components

Every component, in "+ Add component" order within its category.

| Component | Name | Category | What it does |
|---|---|---|---|
| [`transform`](components-object.md#component-transform) | Transform | Object | Where the object is, how it is turned and how big it is (relative to its parent). |
| [`model`](components-rendering-1.md#component-model) | Model | Rendering | Shows an imported 3D model (a whole file or one named piece of it). |
| [`box`](components-rendering-1.md#component-box) | Box | Rendering | A simple coloured box (blocking out a level, placeholders). |
| [`sprite`](components-rendering-1.md#component-sprite) | Sprite | Rendering | Shows a flat figure from a sprite sheet, standing in the 3D world on this object's place, and plays its animations. Scripts drive it with ctx.sprite. |
| [`materials`](components-rendering-1.md#component-materials) | Materials | Rendering | Which project material each of the object's materials uses ("*": all of them). |
| [`materialParams`](components-rendering-1.md#component-materialParams) | Material parameters | Rendering | This object's values for the public parameters of its graph materials (the materials keep their own values elsewhere). |
| [`effect`](components-rendering-1.md#component-effect) | Effect | Rendering | Plays a visual effect (particles) from this object. Visual only: it never changes the game simulation. |
| [`surface`](components-rendering-1.md#component-surface) | Surface | Rendering | Simple look overrides for a box or model: colour, roughness, metalness and glow. |
| [`instances`](components-rendering-1.md#component-instances) | Instance set | Rendering | One model placed many times (grass, rocks, trees), stored as a binary transform buffer. |
| [`fogVolume`](components-rendering-1.md#component-fogVolume) | Fog volume | Rendering | A box of fog (mist in a valley, smoke in a room). |
| [`probeVolume`](components-rendering-1.md#component-probeVolume) | Probe volume | Rendering | A box the earlier probe bake filled with light probes. Not read now: the live probes, and what Bake lighting saves of them, stand where the scene's geometry and rooms put them. |
| [`decal`](components-rendering-1.md#component-decal) | Decal | Rendering | A box that marks the surfaces inside it with a decal material (dirt, cracks, stains, signs), projected along the object's −Z. |
| [`vertexPaint`](components-rendering-1.md#component-vertexPaint) | Vertex paint | Rendering | Paint on the object's vertices, 4 bytes (R, G, B, A) each, beside the mesh: its materials read it (colour, wetness, blend weights). Painted with paintVertices. |
| [`windZone`](components-rendering-1.md#component-windZone) | Wind zone | Rendering | A box or sphere where the wind differs from the scene's: any value it sets replaces the wind around it, fading in over its blend distance inside the edge. Read from above (its height is ignored). |
| [`interactor`](components-rendering-1.md#component-interactor) | Interactor | Rendering | Presses into what this object moves through: foliage bends away round it and stands up again behind it, curtains are pushed aside and swing back, for any number of objects. The camera's target (or objects a script names with ctx.camera.setSeeThrough({subjects})) presses with the defaults without it. |
| [`collider`](components-physics.md#component-collider) | Collider | Physics | A solid shape the player stands on and bumps into (a box, a sphere, a capsule, a cylinder, a convex hull, a triangle mesh, or a 2D box or polygon given its depth), placed anywhere in the object's frame; several shapes as a compound, or the convex parts of its model's _COL node. |
| [`physicsBody`](components-physics.md#component-physicsBody) | Physics body | Physics | Lets this object fall, roll, stack and be pushed: characters knock it over by their weight and shove it by their strength (Player controller, Pushing). Its shape is its collider's, with those of the colliders on its children. |
| [`controller`](components-physics.md#component-controller) | Player controller | Physics | Makes this object the player: it runs, jumps and collides with a capsule. |
| [`characterBody`](components-physics.md#component-characterBody) | Character body | Physics | Makes this object a person or an animal that can be bumped into: players and other characters push it aside, it staggers when the bump was hard, and it goes back to where it was. It may stand, walk a patrol or be moved by a script all the same. |
| [`walker`](components-gameplay.md#component-walker) | Walker | Gameplay | Walks to places by itself: a script sends it somewhere (ctx.walker.go), or a patrol on the same object to its waypoints, and it finds the way round walls, through doors and up stairs, keeps out of other people's way and turns to where it goes. Its character body says how wide and tall it is. |
| [`senses`](components-gameplay.md#component-senses) | Senses | Gameplay | Notices others by itself: it sees who comes into its view and is not behind anything, hears the noises scripts make, and remembers for a while where they were. A script reads what it knows (ctx.senses) and decides what it does about it. |
| [`virtualCamera`](components-camera.md#component-virtualCamera) | Virtual camera | Camera | A camera shot the game cuts or blends to: follow/orbit a target, orbit a point in snapped turns, top-down, fixed/look-at, along a rail, track a target with a dead zone and bounds, or through a character's eyes. The live one is the enabled camera with the highest priority (on a tie the one activated last); it is what the game shows (without one the view holds a default pose and Play warns). |
| [`cameraPath`](components-camera.md#component-cameraPath) | Camera path | Camera | A path rail cameras ride (points as offsets from where this object is placed). |
| [`cameraRegion`](components-camera.md#component-cameraRegion) | Camera region | Camera | While a track camera's target is inside this box, the camera uses the region's dead zone, bounds and distance (each absent: the camera's own); entering or leaving blends between them. A room, a corridor, an arena, a vista: any place that frames differently. |
| [`socketAttach`](components-object.md#component-socketAttach) | Socket | Object | Rides on a named node (a bone or any node) of another object's model, with an offset: equipment in a hand, a rider on a mount, a pilot in a cockpit. The simulation places it every step, following the target's animation; scripts attach and detach at run time (ctx.sockets). |
| [`viewAttach`](components-object.md#component-viewAttach) | Held in the view | Object | Goes wherever a camera looks, at a fixed place in its picture: a tool or a weapon in front of a first person camera, a cockpit, a lantern. It never trails behind the view, is drawn in front of everything that is not held (so it never cuts into a wall) and casts no shadow. Its own position in the scene is not used. |
| [`light`](components-lighting.md#component-light) | Light | Lighting | A light: directional (the sun), ambient, point, spot, hemisphere (sky and ground) or area (a panel or strip with a size, shining toward the object's local −Y: unrotated, a ceiling panel shining down). |
| [`playerSpawn`](components-gameplay.md#component-playerSpawn) | Player spawn | Gameplay | Where the player starts (a level names its spawn). |
| [`mover`](components-gameplay.md#component-mover) | Mover | Gameplay | Moves the object along waypoints (a moving platform, a door); with a collider it carries the player. |
| [`trigger`](components-gameplay.md#component-trigger) | Trigger | Gameplay | Sends a signal when the player enters an area (a box, a sphere or a capsule; a [w, h] box is as deep as it is wide, a circle a sphere). |
| [`switch`](components-gameplay.md#component-switch) | Switch | Gameplay | A lever or button (interact) or a pressure plate (stand) that sends a signal. |
| [`health`](components-gameplay.md#component-health) | Health | Gameplay | The object's health (any object): scripts damage and heal it and hear when it is damaged or reaches 0; a hitbox with damage takes some on contact. |
| [`collectible`](components-gameplay.md#component-collectible) | Collectible | Gameplay | The character touching it adds an amount to a named counter; it hides, sends a signal and may come back after a while. |
| [`patrol`](components-gameplay.md#component-patrol) | Patrol | Gameplay | Walks by itself: along waypoints, or straight ahead turning around at walls and ledges. |
| [`hitbox`](components-gameplay.md#component-hitbox) | Hitbox | Gameplay | An area whose contacts with other hitboxes and the character are events for scripts (the other object and the contact normal); may take health on contact. |
| [`climbVolume`](components-gameplay.md#component-climbVolume) | Climb volume | Gameplay | A box the character climbs in (a ladder, a vine, a net, a climbing wall): up/down moves it along the box's up axis, sideways across it, at its climb speed and without gravity; jump or moving out leaves. |
| [`climbable`](components-gameplay.md#component-climbable) | Climbable | Gameplay | What a character may do with the colliders of this object and of the objects under it: hang from their edges, climb their sides, jump over them. The player controller says what it takes: marked things (the default), anything that fits, or nothing. With all three off the object is left alone even by a character that takes anything. |
| [`ledge`](components-gameplay.md#component-ledge) | Ledge | Gameplay | One edge placed by hand that a character can grab and hang from, for what has no edge of its own to find: a sill carved in a mesh, a pipe, a rope. It lies along the object's X and is held from the object's front (+Z); it moves with the object. |
| [`gravity`](components-gameplay.md#component-gravity) | Gravity | Gameplay | The object (not a character: a patroller, an item) falls under the project's gravity until its body rests on a collider below it, and falls again when the floor goes. |
| [`audioSource`](components-audio.md#component-audioSource) | Audio source | Audio | A looping sound here, louder as the player comes near (along X), or panned around the camera (the project's Audio sources setting; 3D projects). |
| [`animator`](components-animation.md#component-animator) | Animator | Animation | Plays the animations of the object's model or sprite with an animator controller (a state machine). |
| [`parts`](components-animation.md#component-parts) | Parts | Animation | Parts the model wears (a chest, boots, a weapon): skinned meshes made for its rig, bound to its bones and moved by its animator. Scripts swap them with ctx.parts. |
| [`faceMovement`](components-animation.md#component-faceMovement) | Face movement | Animation | Turns this model to face where its parent (or, at the top, itself) is going: to one of two yaws by the side it moves to, or toward its motion in any direction. |
| [`modelAnimation`](components-animation.md#component-modelAnimation) | Model animation (old) | Animation | The old idle/run/airborne clip roles. Projects are moved to an animator when opened; this stays only where the clips could not be measured. |
| [`behavior`](components-scripting.md#component-behavior) | Script | Scripting | Runs a published behavior (script) on this object with per-object property values. |
| [`prefab`](components-organisation.md#component-prefab) | Prefab link | Organisation | Which prefab this object is a copy of: a linked copy (its parts made from the prefab and its overrides), or one part of a placed copy. |
| [`folder`](components-organisation.md#component-folder) | Folder | Organisation | Organises objects in the Hierarchy; carries nothing else. |
| [`behaviorGroup`](components-scripting.md#component-behaviorGroup) | Behavior group | Scripting | The group this object's behavior belongs to. A game mode lists the groups that tick while it is active; the others pause (their scripts do not run). |
| [`sharing`](components-scripting.md#component-sharing) | Online sharing | Scripting | Who decides this object, and what is below it, in an online game. Without it an object is shared when the game turns on it (it moves by itself, has health, can be collected, notices others, a player drives it) and is each machine's own otherwise. Add it to share an object only a script moves, or to leave one out. |
| [`netObject`](components-scripting.md#component-netObject) | Network object | Scripting | The object's network identity: an id the game's server knows it by, inside a space (an endpoint, or a set of objects the game names). Scripts find it by the pair (ctx.net.objects.find). |
| [`netTransform`](components-scripting.md#component-netTransform) | Network transform | Scripting | The engine moves the object from its server: snapshots drawn a little behind the server's clock, or a path followed at a speed from a start time (ctx.net.objects.snapshots / paths). |
| [`spline`](components-rendering-1.md#component-spline) | Spline | Rendering | A curve through points, each with its own width and roll: roads, paths and rivers written as voxels, meshes and models along it, and a path scripts read (ctx.splines). |
| [`voxelWorld`](components-rendering-2.md#component-voxelWorld) | Voxel world | Rendering | Streams one of the project's voxel worlds (voxels/<world>/) round the camera while this scene is loaded. |
| [`voxelStructure`](components-rendering-2.md#component-voxelStructure) | Voxel structure | Rendering | A building that writes its own grid of a voxel world: change a field and the backend writes its voxels again (one undo with the change), keeping your hand edits where they still fit. Move and turn it as any object; it never tilts. |
| [`waterBody`](components-rendering-2.md#component-waterBody) | Water body | Rendering | A lake or pond whose water the editor writes as liquid voxels: from the object (the seed, inside the basin) through the open cells under the level, bounded by the ground and the reach. Dig or build inside its reach and the shore follows in the same undo step; a leak is flagged, never spilled. |
| [`fogBody`](components-rendering-2.md#component-fogBody) | Fog body | Rendering | A bank of fog as a box standing on the object: the editor writes its gas into the open cells inside the box, thinning toward its sides and top. Dig or build inside the box and the fog follows in the same undo step; it is never contained, so it never leaks. |
| [`voxelPortal`](components-rendering-2.md#component-voxelPortal) | Portal | Rendering | Open or shut state of a prop standing in an opening of a voxel structure (a door, a pane, a shutter). Shut, it closes its opening exactly for what it stops, whatever the prop's thickness; the opening's voxels never change. A script flips Open; how a door swings is the game's. |

<a id="handle-kinds"></a>
## Scene-view handle kinds

The handles the Scene view draws and drags, and the field roles each binds (alternative sets).

| Kind | Roles |
|---|---|
| box2 | size or halfX + halfY or halfX + halfY + halfZ |
| box3 | size |
| radius | radius |
| capsule | radius + height + offset or radius + height |
| cone | direction + angle + range |
| direction | direction |
| path | points |
| polygon | vertices |
| point | point |
| height | height |
| bounds | min + max |
| spline | points |
| length | length |
| view | range + angle |
