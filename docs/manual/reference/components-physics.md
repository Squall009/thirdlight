# Components: Physics

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Physics components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-collider"></a>
## collider — Collider

A solid shape the player stands on and bumps into (a box, a sphere, a capsule, a cylinder, a convex hull, a triangle mesh, or a 2D box or polygon given its depth), placed anywhere in the object's frame; several shapes as a compound, or the convex parts of its model's _COL node.

- Category: Physics
- Added: from "+ Add component", starting as `{"shape":{"type":"box","hx":0.5,"hy":0.5}}`
- On prefab objects: yes
- Cannot share an object with [`socketAttach`](components-object.md#component-socketAttach): a socket poses the object every step; a physics body is posed by physics
- Cannot share an object with [`viewAttach`](components-object.md#component-viewAttach): the view places a held object every step; a physics body is posed by physics
- Cannot share an object with [`controller`](#component-controller): the player controller has its own capsule
- Cannot share an object with [`playerSpawn`](components-gameplay.md#component-playerSpawn): a player spawn is a marker
- Cannot share an object with [`instances`](components-rendering-1.md#component-instances): an instance set is scenery without its own body
- Cannot share an object with [`patrol`](components-gameplay.md#component-patrol): a patroller takes no collider along: give it a hitbox, or a Character body first
- Cannot share an object with [`gravity`](components-gameplay.md#component-gravity): a gravity body takes no collider along: give it a hitbox, or a Character body first
- Rule: A collider takes any rotation and the scale its shape can (a sphere, capsule or cylinder a uniform one); the player controller stays at unit scale and upright; the player controller and a mover are root objects; a collider on a child follows its parent.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `shape` | object |  |  | **Shape.** A box (half extents), a sphere, a capsule, a cylinder, a convex hull or a triangle mesh; a compound of several; or the model's _COL parts. (required; scripts read; rules: A polygon is convex, counter-clockwise, has no repeated corner, an area of at least 1e-6 m² and stays within 64 m of the origin.; A mesh is static level geometry (not on a mover).; A box without hz and a polygon (a prism) are the collider's depth deep.; A model shape needs a model on the same object; a build makes one convex hull of each mesh part of its _COL node.) |
| `shape.type` | enum: `box`, `polygon`, `sphere`, `capsule`, `cylinder`, `convex`, `mesh`, `compound`, `model` | `"box"` |  | **Shape.** Box, polygon (a prism the collider's depth deep), sphere, capsule, cylinder, convex hull or mesh; a compound of shapes; or the convex parts of the model's _COL node (read when the game is built). (required) |
| `shape.hx` | number | `0.5` | > 0, ≤ 1000000, step 0.05, m | **Half width.** Half the box width. (required; applies when `type` is `box`; Scene handle: box2) |
| `shape.hy` | number | `0.5` | > 0, ≤ 1000000, step 0.05, m | **Half height.** Half the box height. (required; applies when `type` is `box`; Scene handle: box2) |
| `shape.hz` | number |  | > 0, ≤ 1000000, step 0.05, m | **Half depth.** Half the box depth along Z (absent: a flat box, the collider's depth deep). (applies when `type` is `box`; Scene handle: box2) |
| `shape.vertices` | list of vec2 [x, y], 3–8 items |  |  | **Vertices.** 3–8 corners [x, y], counter-clockwise, convex. (required; applies when `type` is `polygon`; Scene handle: polygon) |
| `shape.radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The sphere's radius. (required; applies when `type` is `sphere`; Scene handle: radius) |
| `shape.radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The capsule's radius. (required; applies when `type` is `capsule`; Scene handle: capsule) |
| `shape.height` | number | `2` | > 0, ≤ 128, step 0.05, m | **Height.** The capsule's total height along the object's Y (end caps included; at least twice the radius). (required; applies when `type` is `capsule`; Scene handle: capsule) |
| `shape.radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The cylinder's radius. (required; applies when `type` is `cylinder`) |
| `shape.height` | number | `1` | > 0, ≤ 128, step 0.05, m | **Height.** The cylinder's full height along the object's Y. (required; applies when `type` is `cylinder`) |
| `shape.points` | list of vec3 [x, y, z], 4–64 items |  |  | **Hull points.** 4–64 points [x, y, z] whose convex hull is the shape (made from a model). (required; applies when `type` is `convex`; written by a tool) |
| `shape.vertices` | list of vec3 [x, y, z], 3–1024 items |  |  | **Mesh vertices.** 3–1024 vertices [x, y, z] (made from a model). (required; applies when `type` is `mesh`; written by a tool) |
| `shape.triangles` | list of vec3 [x, y, z], 1–2048 items |  |  | **Mesh triangles.** 1–2048 triangles [a, b, c] (vertex indices; made from a model). (required; applies when `type` is `mesh`; written by a tool) |
| `shape.center` | vec3 [x, y, z] |  | -64 – 64, step 0.05, m | **Center.** The shape's centre from the object origin (metres). (applies when `type` is `box` or `polygon` or `sphere` or `capsule` or `convex` or `mesh`) |
| `shape.rotation` | quat |  |  | **Rotation.** The shape's rotation in the object's frame (a unit quaternion; the Inspector shows degrees). (applies when `type` is `box` or `polygon` or `sphere` or `capsule` or `convex` or `mesh`) |
| `shape.shapes` | list of objects, ≥ 1 items |  |  | **Shapes.** The compound's shapes (one body), each with its own centre and rotation. (required; applies when `type` is `compound`) |
| `shape.shapes[].type` | enum: `box`, `polygon`, `sphere`, `capsule`, `cylinder`, `convex`, `mesh` | `"box"` |  | **Shape.** Box, polygon (a prism), sphere, capsule, cylinder, convex hull or mesh. (required) |
| `shape.shapes[].hx` | number | `0.5` | > 0, ≤ 1000000, step 0.05, m | **Half width.** Half the box width. (required; applies when `type` is `box`; Scene handle: box2) |
| `shape.shapes[].hy` | number | `0.5` | > 0, ≤ 1000000, step 0.05, m | **Half height.** Half the box height. (required; applies when `type` is `box`; Scene handle: box2) |
| `shape.shapes[].hz` | number |  | > 0, ≤ 1000000, step 0.05, m | **Half depth.** Half the box depth along Z (absent: a flat box, the collider's depth deep). (applies when `type` is `box`; Scene handle: box2) |
| `shape.shapes[].vertices` | list of vec2 [x, y], 3–8 items |  |  | **Vertices.** 3–8 corners [x, y], counter-clockwise, convex. (required; applies when `type` is `polygon`; Scene handle: polygon) |
| `shape.shapes[].radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The sphere's radius. (required; applies when `type` is `sphere`; Scene handle: radius) |
| `shape.shapes[].radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The capsule's radius. (required; applies when `type` is `capsule`; Scene handle: capsule) |
| `shape.shapes[].height` | number | `2` | > 0, ≤ 128, step 0.05, m | **Height.** The capsule's total height along the object's Y (end caps included; at least twice the radius). (required; applies when `type` is `capsule`; Scene handle: capsule) |
| `shape.shapes[].radius` | number | `0.5` | > 0, ≤ 64, step 0.05, m | **Radius.** The cylinder's radius. (required; applies when `type` is `cylinder`) |
| `shape.shapes[].height` | number | `1` | > 0, ≤ 128, step 0.05, m | **Height.** The cylinder's full height along the object's Y. (required; applies when `type` is `cylinder`) |
| `shape.shapes[].points` | list of vec3 [x, y, z], 4–64 items |  |  | **Hull points.** 4–64 points [x, y, z] whose convex hull is the shape (made from a model). (required; applies when `type` is `convex`; written by a tool) |
| `shape.shapes[].vertices` | list of vec3 [x, y, z], 3–1024 items |  |  | **Mesh vertices.** 3–1024 vertices [x, y, z] (made from a model). (required; applies when `type` is `mesh`; written by a tool) |
| `shape.shapes[].triangles` | list of vec3 [x, y, z], 1–2048 items |  |  | **Mesh triangles.** 1–2048 triangles [a, b, c] (vertex indices; made from a model). (required; applies when `type` is `mesh`; written by a tool) |
| `shape.shapes[].center` | vec3 [x, y, z] |  | -64 – 64, step 0.05, m | **Center.** The shape's centre from the object origin (metres). (applies when `type` is `box` or `polygon` or `sphere` or `capsule` or `convex` or `mesh`) |
| `shape.shapes[].rotation` | quat |  |  | **Rotation.** The shape's rotation in the object's frame (a unit quaternion; the Inspector shows degrees). (applies when `type` is `box` or `polygon` or `sphere` or `capsule` or `convex` or `mesh`) |
| `oneWay` | bool | `false` |  | **One-way.** The player can jump up through it and land on top (a platform): it holds only from the side its +Y faces. (stored only when not the default; scripts read) |
| `depth` | number | `1` | > 0, ≤ 128, step 0.1, m | **Depth.** How deep a box without hz or a polygon is on the 3D backend (absent: 1 m). (stored only when not the default; scripts read) |
| `layers` | list of string, identifier, 1–32 chars, 1–16 items, distinct |  |  | **Collision layers.** The collision layers it is in (3D; absent: "default"). Script queries filter by layer; name layers in the project's collision layers. (scripts read) |
| `camera` | enum: `stop`, `pass` |  |  | **Follow camera.** What a follow camera does when this comes between it and its target: stops in front of it, or looks past it and stays where it is. Absent: it looks past people, animals and loose objects (a physics body) and stops at everything else. (scripts read; choices: `stop` = Stops in front, `pass` = Looks past) |
| `sight` | enum: `stop`, `pass` |  |  | **Eyes.** Whether those who notice others (Senses) see through it: a pane of glass, a fence, a net. Absent: it hides who is behind it. (scripts read; choices: `stop` = Stop at it, `pass` = See through it) |
| `muffle` | number |  | 0 – 1, step 0.05 | **Muffles sound.** Share of sound lost behind it (0 fence, 1 silent; absent: by size or 0.5). (scripts read) |
| `echo` | number |  | 0 – 1, step 0.05 | **Echo.** Echo (0 soft, 1 bright; absent: 0.4). (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Box size | box2 | halfX → `shape/hx`, halfY → `shape/hy`, halfZ → `shape/hz` | local (follows rotationZ) | `shape/type` is `box` |
| Polygon | polygon | vertices → `shape/vertices` | local (follows rotationZ) | `shape/type` is `polygon` |
| Sphere radius | radius | radius → `shape/radius` | local (follows transform) | `shape/type` is `sphere` |
| Capsule | capsule | radius → `shape/radius`, height → `shape/height` | local (follows transform) | `shape/type` is `capsule` |

Presets:

- Flat box (depth): `{"shape":{"type":"box","hx":0.5,"hy":0.5}}`
- Polygon (prism): `{"shape":{"type":"polygon","vertices":[[-0.5,-0.5],[0.5,-0.5],[0,0.5]]}}`
- Box: `{"shape":{"type":"box","hx":0.5,"hy":0.5,"hz":0.5}}`
- Sphere: `{"shape":{"type":"sphere","radius":0.5}}`
- Capsule: `{"shape":{"type":"capsule","radius":0.5,"height":2}}`
- Cylinder: `{"shape":{"type":"cylinder","radius":0.5,"height":1}}`
- Convex hull: `{"shape":{"type":"convex","points":[[-0.5,-0.5,-0.5],[0.5,-0.5,-0.5],[0.5,0.5,-0.5],[-0.5,0.5,-0.5],[-0.5,-0.5,0.5],[0.5,-0.5,0.5],[0.5,0.5,0.5],[-0.5,0.5,0.5]]}}`
- Mesh: `{"shape":{"type":"mesh","vertices":[[-0.5,0,-0.5],[0.5,0,-0.5],[0.5,0,0.5],[-0.5,0,0.5]],"triangles":[[0,2,1],[0,3,2]]}}`
- Model's _COL parts (needs `model`): `{"shape":{"type":"model"}}`

GameObject menu: Gameplay → One-way platform

<a id="component-physicsBody"></a>
## physicsBody — Physics body

Lets this object fall, roll, stack and be pushed: characters knock it over by their weight and shove it by their strength (Player controller, Pushing). Its shape is its collider's, with those of the colliders on its children.

- Category: Physics
- Added: from "+ Add component", starting as `{}`
- On prefab objects: yes
- Needs one of [`collider`](#component-collider) on the same object: it moves the object's collision shape
- Cannot share an object with [`mover`](components-gameplay.md#component-mover): a mover follows its waypoints, whatever is in its way
- Cannot share an object with [`netTransform`](components-scripting.md#component-netTransform): its server moves it
- Cannot share an object with [`faceMovement`](components-animation.md#component-faceMovement): physics turns it
- Cannot share an object with [`characterBody`](#component-characterBody): physics moves it: a character body is a person or an animal who stands and walks
- Cannot share an object with [`walker`](components-gameplay.md#component-walker): physics moves it
- Rule: It needs a collider that is not a triangle mesh and not one-way.
- Rule: Colliders on its children become part of it, until they carry a physics body of their own.
- Rule: It may sit under a parent object, but only physics moves it: it does not follow its parent. An object a script or a timeline moves pushes what is in its way instead of being pushed.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `mass` | number |  | 0.001 – 1000000, step 1, kg | **Mass.** What it weighs (absent: its size times the density). (scripts read) |
| `density` | number | `100` | 1 – 25000, step 10, kg/m³ | **Density.** Its weight for its size, used while no mass is set: 100 a hollow crate, 700 solid wood, 2500 solid stone, 7850 solid metal, 2500 solid glass; water is 1000, and what is lighter floats. (scripts read) |
| `gravityScale` | number | `1` | -10 – 10, step 0.1, × | **Gravity scale.** Multiplies the project gravity for it (0: it hangs in the air; below 0: it rises like a balloon). (scripts read) |
| `friction` | number | `0.5` | 0 – 2, step 0.05 | **Friction.** How it grips what it lies on: 0 slides as on ice, 0.5 is wood, 1 rubber. Where two bodies touch, the lower one counts. (scripts read) |
| `bounce` | number | `0.1` | 0 – 1, step 0.05 | **Bounce.** The share of its speed it keeps when it hits something: 0 stops dead, 0.8 is a rubber ball. Where two bodies touch, the higher one counts. (scripts read) |
| `drag` | number | `0.05` | 0 – 100, step 0.05, /s | **Drag.** How quickly the air slows it down (10 makes it sink like a leaf). (scripts read) |
| `spinDrag` | number | `0.5` | 0 – 100, step 0.05, /s | **Spin drag.** How quickly its spin fades: what brings a rolling ball to rest. (scripts read) |
| `turn` | enum: `free`, `upright`, `fixed` | `"free"` |  | **Turns.** Any way; only about its upright axis (it never falls over); or not at all. (scripts read; choices: `free` = Any way, `upright` = Stays upright, `fixed` = Never) |
| `startAsleep` | bool | `false` |  | **Start asleep.** It stays exactly where it was placed until something touches it (a wall of bricks that waits, a rock on a ledge). (scripts read) |
| `buoyancy` | number | `1` | 0 – 10, step 0.1, × | **Buoyancy.** How strongly water lifts it: 1 by the weight of what it pushes aside (its density decides whether it floats, and how deep), 0 not at all, more for what holds more air than its collider says. (scripts read) |
| `fluidDrag` | number | `1` | 0 – 10, step 0.1, × | **Water drag.** How strongly water slows it down, and takes it along where it flows: 1 as a thing of its size and shape, 0 not at all. (scripts read) |
| `impactSpeed` | number | `1` | 0 – 100, step 0.1, m/s | **Impact speed.** A knock that changes its speed by at least this is heard, and sends the "impact" event (scripts, event sounds). (scripts read) |
| `impactSound` | asset id (audio) |  |  | **Impact sound.** What a knock sounds like: heard from where it hit, louder the harder it was. (scripts read) |
| `impactVolume` | number | `1` | 0 – 1, step 0.05 | **Impact volume.** How loud a hard knock is. (scripts read) |
| `impactFullSpeed` | number | `8` | 0.1 – 100, step 0.5, m/s | **Full volume at.** A knock that changes its speed by this much or more is at full volume, a softer one quieter in proportion (a drop of one metre ends at 4.4 m/s in Earth's gravity). (scripts read) |
| `impactRange` | number | `30` | 0.5 – 500, step 1, m | **Heard within.** How far away its knocks are heard. (scripts read) |

Presets:

- Hollow (a crate, a barrel): `{}`
- Solid wood: `{"density":700,"friction":0.6,"bounce":0.2}`
- Solid stone: `{"density":2500,"friction":0.7,"bounce":0.1}`
- Solid metal: `{"density":7850,"friction":0.4,"bounce":0.15}`
- Solid glass: `{"density":2500,"friction":0.3,"bounce":0.3}`
- Ball: `{"density":80,"friction":1,"bounce":0.8}`

GameObject menu: Gameplay → Crate to push

<a id="component-controller"></a>
## controller — Player controller

Makes this object the player: it runs, jumps and collides with a capsule.

- Category: Physics
- Added: from "+ Add component", starting as `{}`
- On prefab objects: yes
- Cannot share an object with [`socketAttach`](components-object.md#component-socketAttach): a socket poses the object every step; the player is moved by its controller
- Cannot share an object with [`viewAttach`](components-object.md#component-viewAttach): the view places a held object every step; the player is moved by its controller
- Cannot share an object with [`collider`](#component-collider): the player controller has its own capsule
- Cannot share an object with [`mover`](components-gameplay.md#component-mover): the player moves by input, not along waypoints
- Cannot share an object with [`playerSpawn`](components-gameplay.md#component-playerSpawn): the spawn marks where the player starts
- Cannot share an object with [`instances`](components-rendering-1.md#component-instances): an instance set is scenery
- Cannot share an object with [`collectible`](components-gameplay.md#component-collectible): the character collects; it is not collected
- Cannot share an object with [`patrol`](components-gameplay.md#component-patrol): the character moves by input, not by itself
- Cannot share an object with [`climbVolume`](components-gameplay.md#component-climbVolume): the character climbs in a climb volume; it is not one
- Cannot share an object with [`climbable`](components-gameplay.md#component-climbable): the character climbs; it is not climbed
- Cannot share an object with [`ledge`](components-gameplay.md#component-ledge): the character holds a ledge; it is not one
- Cannot share an object with [`gravity`](components-gameplay.md#component-gravity): the character falls under its own controller
- Cannot share an object with [`netTransform`](components-scripting.md#component-netTransform): the character moves by input, not by its server
- Cannot share an object with [`characterBody`](#component-characterBody): the controller says how big, heavy and strong the character is
- Cannot share an object with [`walker`](components-gameplay.md#component-walker): a player walks by input, not by itself
- Rule: A collider takes any rotation and the scale its shape can (a sphere, capsule or cylinder a uniform one); the player controller stays at unit scale and upright; the player controller and a mover are root objects; a collider on a child follows its parent.
- Rule: The steepest walkable slope is the project setting max_slope_climb_deg; run speed, jump speed and gravity are project settings too (a 3D character may override them).

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `capsule` | object |  |  | **Capsule.** The collision capsule every system uses: physics, spawns, triggers, collectibles and hitboxes (absent: 0.3 m radius, 1.8 m tall — an adult human). (scripts read; rules: height ≥ 2 × radius) |
| `capsule.radius` | number | `0.3` | 0.05 – 5, step 0.01, m | **Radius.** Half the capsule width. (required; Scene handle: capsule) |
| `capsule.height` | number | `1.8` | 0.1 – 20, step 0.01, m | **Height.** Total height, both end caps included (at least twice the radius). (required; Scene handle: capsule) |
| `capsule.offset` | vec3 [x, y, z] (last may be left out) | `[0,0]` | -5 – 5, step 0.01, m | **Offset.** The capsule centre from the object origin (z absent: 0). (Scene handle: capsule) |
| `acceleration` | number | `40` | 0.1 – 1000, step 1, m/s² | **Acceleration.** How fast it speeds up toward the run speed (40: a 4 m/s run in 0.1 s). (scripts read) |
| `deceleration` | number | `60` | 0.1 – 1000, step 1, m/s² | **Deceleration.** How fast it slows down when the input eases or stops. (scripts read) |
| `coyoteTime` | number | `0.05` | 0 – 1, step 0.01, s | **Coyote time.** A jump still starts this long after walking off an edge. (scripts read) |
| `jumpBuffer` | number | `0.06666666666666667` | 0 – 1, step 0.01, s | **Jump buffer.** A jump pressed this long before landing still happens on landing. (scripts read) |
| `jumpRelease` | number | `0.5` | 0 – 1, step 0.05, × | **Jump release.** Share of the upward speed kept when jump is released early (1: a fixed jump height). (scripts read) |
| `groundSnap` | number | `0.1` | 0 – 1, step 0.01, m | **Ground snap.** Pulls the character down onto ground this close below it (walking down slopes and bumps). (scripts read) |
| `skin` | number | `0.01` | 0.001 – 0.1, step 0.001, m | **Skin.** The small gap the character keeps from walls and floors. (scripts read) |
| `autostep` | bool | `false` |  | **Autostep.** Climb low steps without jumping (arcade profile; a character uses its step-up height). (scripts read) |
| `autostepHeight` | number | `0.25` | 0.01 – 2, step 0.01, m | **Step height.** The highest step it climbs. (applies when `autostep` is `true`; scripts read) |
| `walkSpeed` | number | `2` | 0 – 50, step 0.1, m/s | **Walk speed.** Speed with the move input fully pushed (2: a brisk walk). (scripts read) |
| `runSpeed` | number |  | 0 – 50, step 0.1, m/s | **Run speed.** Speed while the "run" input action is held (absent: the project run speed setting). (scripts read) |
| `airControl` | number | `0.5` | 0 – 1, step 0.05, × | **Air control.** Share of the acceleration it has in the air (0: no steering mid-jump, 1: as on the ground). (scripts read) |
| `gravityScale` | number | `1` | 0 – 10, step 0.1, × | **Gravity scale.** Multiplies the project gravity for this character. (scripts read) |
| `turnSpeed` | number | `720` | 0 – 36000, step 10, deg/s | **Turn speed.** How fast it turns to face where it moves, or where the view looks (0: at once). (scripts read) |
| `faceMovement` | bool | `true` |  | **Face movement.** Turn the object about its up axis to face the direction it moves (its +Z forward). (scripts read) |
| `faceView` | bool | `false` |  | **Face the view.** Face where the live camera looks, moving or not, while that camera follows it: it strafes and walks backwards, as in a first person or over-the-shoulder view. While another camera is live it faces its movement as set above. (scripts read) |
| `moveFrame` | enum: `view`, `world` | `"view"` |  | **Move relative to.** What the move input is read against: the live camera's heading (up walks away from the camera; world axes while no camera is live) or the world axes (up pushes along −Z, right along +X). (scripts read; choices: `view` = Camera, `world` = World axes) |
| `profile` | enum: `character`, `arcade` | `"character"` |  | **Movement profile.** A walking character (walk and run speeds, air control, step-up) or arcade (one run speed, autostep, a jump cut on release). Either works free or on a plane. (scripts read) |
| `jump` | bool | `true` |  | **Can jump.** The jump input makes it jump (off: a character that only walks). (scripts read) |
| `jumpSpeed` | number |  | 0 – 50, step 0.1, m/s | **Jump speed.** Upward speed at a jump (absent: the project jump velocity setting). (applies when `jump` is `true`; scripts read) |
| `slopeLimit` | number |  | 1 – 89, step 1, deg | **Slope limit.** The steepest slope it walks up (absent: the project max_slope_climb_deg setting). (scripts read) |
| `stepHeight` | number | `0.3` | 0 – 1, step 0.01, m | **Step-up height.** Steps up to this height are climbed without a jump (0.3: a stair riser; 0: off). The ground snap is at least this, so it walks down them too. (Scene handle: height; scripts read) |
| `ledgeClimb` | bool | `false` |  | **Ledge climb.** Pushing against a ledge higher than a step pulls the character up onto it. (scripts read) |
| `ledgeHeight` | number | `1.2` | 0.1 – 5, step 0.05, m | **Ledge height.** The highest ledge it climbs (above its feet). (applies when `ledgeClimb` is `true`; Scene handle: height; scripts read) |
| `ledgeClimbTime` | number | `0.6` | 0.05 – 5, step 0.05, s | **Climb time.** How long a ledge climb takes. (applies when `ledgeClimb` is `true`; scripts read) |
| `moveAction` | string, identifier, 1–32 chars | `"move"` |  | **Move action.** The input action (an axis) that moves it. (scripts read; format identifier) |
| `jumpAction` | string, identifier, 1–32 chars | `"jump"` |  | **Jump action.** The input action (a button) that makes it jump. (scripts read; format identifier) |
| `runAction` | string, identifier, 1–32 chars | `"run"` |  | **Run action.** The input action (a button) that makes it run while held. (scripts read; format identifier) |
| `runToggle` | bool | `false` |  | **Run switches.** A press of the run input switches the run on and off, and letting go of the move input ends it (off: it lasts while the input is held). (scripts read) |
| `player` | int | `1` | 1 – 64, step 1 | **Player.** The number of the player who drives it (1: the first). In a game of several players it waits outside the game until that player joins, and reads that player's devices. (scripts read) |
| `climbSpeed` | number | `2` | 0.1 – 50, step 0.1, m/s | **Climb speed.** How fast it moves inside a climb volume (up/down along it, sideways across it; jump leaves) and over a wall it climbs. (scripts read) |
| `climbAction` | string, identifier, 1–32 chars |  |  | **Climb action.** The input action (an axis) that climbs: its value, or a 2D axis' up/down (absent: the move action's up/down — a 2D project whose move is left/right only names another action here). (scripts read; format identifier) |
| `wallSlide` | bool | `false` |  | **Wall slide.** Falling while pushing into a wall, it slides down no faster than the wall slide speed. (scripts read) |
| `wallSlideSpeed` | number | `2` | 0 – 50, step 0.1, m/s | **Wall slide speed.** The fastest it slides down a wall. (applies when `wallSlide` is `true`; scripts read) |
| `wallJump` | bool | `false` |  | **Wall jump.** In the air, jump pushes it off a wall it touches (away from the wall and up). (scripts read) |
| `wallJumpAway` | number |  | 0 – 50, step 0.1, m/s | **Wall jump away.** Speed away from the wall at a wall jump (absent: its run speed). (applies when `wallJump` is `true`; scripts read) |
| `wallJumpUp` | number |  | 0 – 50, step 0.1, m/s | **Wall jump up.** Upward speed at a wall jump (absent: its jump speed). (applies when `wallJump` is `true`; scripts read) |
| `wallJumpLock` | number |  | 0 – 5, step 0.05, s | **Wall jump lock.** How long after a wall jump the input does not steer (absent: until the top of the jump; 0: steers at once; a landing always ends it). (applies when `wallJump` is `true`; scripts read) |
| `swimDepth` | number | `0.6` | 0.2 – 1, step 0.05, × | **Swim depth.** Swims where a fluid stands this share of its height over its feet (wades below it). (scripts read) |
| `swimFloat` | number | `0.75` | 0.2 – 1, step 0.05, × | **Float depth.** Share of its height under the surface while it floats. (scripts read) |
| `swimSpeed` | number | `2` | 0.1 – 50, step 0.1, m/s | **Swim speed.** How fast it swims (up with jump held, down with the climb action pushed down when one is named). (scripts read) |
| `swimClimbOut` | number | `1` | 0 – 5, step 0.05, m | **Climb-out height.** The highest bank over the surface it pulls itself out onto when it swims against it. (scripts read) |
| `crouch` | bool | `false` |  | **Can crouch.** The crouch input lowers it: it passes under what is over its head, moves slower, and gets up again where it has room. (scripts read) |
| `crouchHeight` | number | `1.2` | 0.1 – 20, step 0.01, m | **Crouched height.** Its whole height crouched, its feet staying where they are (never under twice its radius, never over its height). (applies when `crouch` is `true`; Scene handle: height; scripts read) |
| `crouchSpeed` | number | `1` | 0 – 50, step 0.1, m/s | **Crouched speed.** How fast it moves crouched (running makes no difference there). (applies when `crouch` is `true`; scripts read) |
| `crouchToggle` | bool | `false` |  | **Crouch switches.** A press of the crouch input switches the crouch on and off (off: it lasts while the input is held). (applies when `crouch` is `true`; scripts read) |
| `crouchAction` | string, identifier, 1–32 chars | `"crouch"` |  | **Crouch action.** The input action (a button) that crouches. (applies when `crouch` is `true`; scripts read; format identifier) |
| `prone` | bool | `false` |  | **Can lie down.** The prone input lays it down: lower and slower than a crouch, and it does not jump. (scripts read) |
| `proneHeight` | number | `0.6` | 0.1 – 20, step 0.01, m | **Lying height.** Its whole height lying down (never under twice its radius, never over its height). (applies when `prone` is `true`; Scene handle: height; scripts read) |
| `proneSpeed` | number | `0.5` | 0 – 50, step 0.1, m/s | **Crawl speed.** How fast it moves lying down. (applies when `prone` is `true`; scripts read) |
| `proneToggle` | bool | `true` |  | **Lying down switches.** A press of the prone input switches lying down on and off (off: it lasts while the input is held). (applies when `prone` is `true`; scripts read) |
| `proneAction` | string, identifier, 1–32 chars | `"prone"` |  | **Prone action.** The input action (a button) that lays it down. (applies when `prone` is `true`; scripts read; format identifier) |
| `stanceTime` | number | `0.25` | 0 – 5, step 0.05, s | **Stance time.** How long it takes from one stance to another (0: at once). (scripts read) |
| `ledgeGrab` | enum: `off`, `marked`, `any` | `"marked"` |  | **Grab ledges.** The edges it grabs in the air and hangs from: those of marked objects and voxel materials (and placed ledges), or any edge with a steep side and a top. (scripts read; choices: `off` = Never, `marked` = What is marked climbable, `any` = Anything that fits) |
| `wallClimb` | enum: `off`, `marked`, `any` | `"marked"` |  | **Climb walls.** The walls it climbs when it pushes into them: those marked for climbing, or any steep side. (scripts read; choices: `off` = Never, `marked` = What is marked climbable, `any` = Anything that fits) |
| `vault` | enum: `off`, `marked`, `any` | `"marked"` |  | **Vault.** What a jump in front of a low obstacle carries it over (or onto) with its hands: marked obstacles, or any. (scripts read; choices: `off` = Never, `marked` = What is marked climbable, `any` = Anything that fits) |
| `ledgeReach` | number | `0.25` | -1 – 3, step 0.05, m | **Reach.** How far over the top of its head its hands hold a ledge (below it: negative). (applies when `ledgeGrab` is `marked` or `any`; scripts read) |
| `ledgeSpeed` | number | `1.2` | 0.1 – 50, step 0.1, m/s | **Speed along a ledge.** How fast it moves along a ledge it hangs from. (applies when `ledgeGrab` is `marked` or `any`; scripts read) |
| `climbUpTime` | number | `0.9` | 0.05 – 10, step 0.05, s | **Pull-up time.** How long it takes to climb onto a ledge it hangs from. (applies when `ledgeGrab` is `marked` or `any`; scripts read) |
| `ledgeJump` | number | `3.5` | 0 – 50, step 0.1, m | **Jump up to a ledge.** The highest ledge over its feet it jumps up a wall to grab (0: none). (applies when `ledgeGrab` is `marked` or `any`; scripts read) |
| `ledgeLeap` | number | `2` | 0 – 50, step 0.1, m | **Leap.** The farthest it leaps from a ledge it hangs from to another one, to its side or above (0: none). (applies when `ledgeGrab` is `marked` or `any`; scripts read) |
| `vaultHeight` | number | `1.2` | 0.1 – 10, step 0.05, m | **Vault height.** The highest obstacle over its feet it jumps over or onto with its hands. (applies when `vault` is `marked` or `any`; scripts read) |
| `vaultDepth` | number | `1.2` | 0 – 20, step 0.05, m | **Vault depth.** The deepest obstacle it passes over; on a deeper one it ends up standing (0: it always ends up on it). (applies when `vault` is `marked` or `any`; scripts read) |
| `letGoAction` | string, identifier, 1–32 chars |  |  | **Let go action.** The input action (a button) that lets go of the ledge or wall it holds (absent: none; pulling away from a ledge lets go of it too). (scripts read; format identifier) |
| `weight` | number | `80` | 0.1 – 100000, step 1, kg | **Weight.** What it hits things with, what a rolling boulder has to move, and what presses on the raft it stands on. (scripts read) |
| `pushStrength` | number | `100` | 0 – 100000, step 5, kg | **Push strength.** The heaviest physics body it shoves along flat ground (one of half this goes along at speed; 0: it only bumps them). (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Capsule | capsule | radius → `capsule/radius`, height → `capsule/height`, offset → `capsule/offset` | local |  |
| Step-up height | height | height → `stepHeight` | local |  |
| Ledge height | height | height → `ledgeHeight` | local | `ledgeClimb` is `true` |
| Crouched height | height | height → `crouchHeight` | local | `crouch` is `true` |
| Lying height | height | height → `proneHeight` | local | `prone` is `true` |

<a id="component-characterBody"></a>
## characterBody — Character body

Makes this object a person or an animal that can be bumped into: players and other characters push it aside, it staggers when the bump was hard, and it goes back to where it was. It may stand, walk a patrol or be moved by a script all the same.

- Category: Physics
- Added: from "+ Add component", starting as `{}`
- On prefab objects: yes
- Cannot share an object with [`controller`](#component-controller): a player's size, weight and strength are its controller's
- Cannot share an object with [`physicsBody`](#component-physicsBody): physics moves it
- Cannot share an object with [`socketAttach`](components-object.md#component-socketAttach): a socket poses the object every step
- Cannot share an object with [`viewAttach`](components-object.md#component-viewAttach): what is held in the view is not pushed aside
- Rule: It needs no collider: players, other characters and loose objects push it aside with or without one. With one, rays hit it too.
- Rule: Characters that already overlap when the game starts (two people hugging, a rider) are left as they are until they have come apart.

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `capsule` | object |  |  | **Capsule.** How wide and how tall it is (absent: 0.3 m radius, 1.8 m tall round the object's origin — an adult human). (scripts read; rules: height ≥ 2 × radius) |
| `capsule.radius` | number | `0.3` | 0.05 – 5, step 0.01, m | **Radius.** Half its width. (required; Scene handle: capsule) |
| `capsule.height` | number | `1.8` | 0.1 – 20, step 0.01, m | **Height.** How tall it is (at least twice the radius). (required; Scene handle: capsule) |
| `capsule.offset` | vec3 [x, y, z] (last may be left out) | `[0,0]` | -5 – 5, step 0.01, m | **Offset.** Its middle from the object origin (a model that has its origin between its feet: half its height up; z absent: 0). (Scene handle: capsule) |
| `length` | number |  | 0.1 – 40, step 0.05, m | **Length.** How long it is along the object's Z axis, for what is longer than it is wide: a dog, a cow (absent: as long as it is wide). (scripts read) |
| `weight` | number | `75` | 0.1 – 100000, step 1, kg | **Weight.** What has to be moved. A player who can shove 100 kg (Player controller, Pushing) walks on at over half speed pushing an adult, and hardly moves a cow of 600 kg. (scripts read) |
| `givesWay` | bool | `true` |  | **Gives way.** A push moves it aside. Off: it stands like a post, and others go round it. (scripts read) |
| `balance` | number | `3` | 0 – 100, step 0.1, m/s | **Balance.** A bump faster than this throws it back and makes it stagger; a slower one only moves it aside (0: every bump throws it). (scripts read) |
| `sway` | number | `1` | 0 – 3, step 0.1, × | **Sway.** How far it leans and turns with a bump (0: it stays upright, 2: twice as far). Only the picture sways: rays, triggers and scripts find it upright. (scripts read) |
| `stepAside` | number | `0` | 0 – 3, step 0.05, s | **Steps aside.** How long before a player would run into it it starts to make room (0: it does not see them coming). (scripts read) |
| `returns` | bool | `true` |  | **Goes back.** It goes back to where it was pushed from, or to its way if it is walking one. Off: it stays where it was pushed to. (scripts read) |
| `returnDelay` | number | `0.8` | 0 – 600, step 0.1, s | **After.** How long after the last push it starts back (while it goes back at all). (scripts read) |
| `returnSpeed` | number | `1.2` | 0.05 – 50, step 0.1, m/s | **Speed.** How fast it goes back. (scripts read) |
| `animate` | bool | `true` |  | **Drives animators.** The animators on it and on what is below it get "speed", "velocityX", "velocityY", "velocityZ" and "grounded" as a player's do, and the trigger "bumped" with "bumpX" and "bumpZ" (where it was pushed to, from its own point of view: 1 is right and 1 is forward). Off: scripts set them. (scripts read) |
| `impactSpeed` | number | `1` | 0 – 100, step 0.1, m/s | **Impact speed.** A bump in which the two come together at least this fast is heard, and sends the "impact" event to both (scripts, event sounds). (scripts read) |
| `impactSound` | asset id (audio) |  |  | **Impact sound.** What a knock sounds like: heard from where it hit, louder the harder it was. (scripts read) |
| `impactVolume` | number | `1` | 0 – 1, step 0.05 | **Impact volume.** How loud a hard knock is. (scripts read) |
| `impactFullSpeed` | number | `8` | 0.1 – 100, step 0.5, m/s | **Full volume at.** A bump this fast or faster is at full volume, a softer one quieter in proportion. (scripts read) |
| `impactRange` | number | `30` | 0.5 – 500, step 1, m | **Heard within.** How far away its knocks are heard. (scripts read) |

Scene-view handles:

| Handle | Kind | Edits | Space | Shown when |
|---|---|---|---|---|
| Capsule | capsule | radius → `capsule/radius`, height → `capsule/height`, offset → `capsule/offset` | local |  |

Presets:

- Adult: `{}`
- Child: `{"capsule":{"radius":0.2,"height":1.2},"weight":30}`
- Passer-by who steps aside: `{"stepAside":0.5}`
- Guard who stands firm: `{"givesWay":false}`
- Dog: `{"capsule":{"radius":0.17,"height":0.7},"length":1,"weight":30}`
- Cow: `{"capsule":{"radius":0.35,"height":1.5},"length":2.3,"weight":600}`
- Horse: `{"capsule":{"radius":0.3,"height":1.7},"length":2.4,"weight":500}`
- Chicken: `{"capsule":{"radius":0.12,"height":0.4},"weight":2.5,"stepAside":0.6}`

GameObject menu: Gameplay → Bystander
