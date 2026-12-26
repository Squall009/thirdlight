# Components: Object

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Object components. Fields list the stored keys; paths with `[]` are list items and `{}` map values.

<a id="component-transform"></a>
## transform — Transform

Where the object is, how it is turned and how big it is (relative to its parent).

- Category: Object
- Added: never by hand: every object has a transform (a folder has none)
- On prefab objects: yes

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `position` | vec3 [x, y, z] | `[0,0,0]` | -1000000 – 1000000, step 0.1, m | **Position.** Offset from the parent (metres). (scripts read and write) |
| `rotation` | quat | `[0,0,0,1]` |  | **Rotation.** Orientation as a unit quaternion [x, y, z, w] (the Inspector shows degrees). (scripts read and write) |
| `scale` | vec3 [x, y, z] | `[1,1,1]` | > 0, ≤ 1000000, step 0.1, × | **Scale.** Size multiplier per axis (above 0). (scripts read and write) |

<a id="component-socketAttach"></a>
## socketAttach — Socket

Rides on a named node (a bone or any node) of another object's model, with an offset: equipment in a hand, a rider on a mount, a pilot in a cockpit. The simulation places it every step, following the target's animation; scripts attach and detach at run time (ctx.sockets).

- Category: Object
- Added: from "+ Add component" after picking `target` (the rest starts as `{}`)
- On prefab objects: yes
- Cannot share an object with [`collider`](components-physics.md#component-collider): a physics body is posed by physics, not by a socket
- Cannot share an object with [`controller`](components-physics.md#component-controller): a physics body is posed by physics, not by a socket
- Cannot share an object with [`mover`](components-gameplay.md#component-mover): a physics body is posed by physics, not by a socket
- Cannot share an object with [`viewAttach`](#component-viewAttach): a socket and the view would both place it
- Cannot share an object with [`walker`](components-gameplay.md#component-walker): a socket poses the object every step
- Cannot share an object with [`characterBody`](components-physics.md#component-characterBody): what rides a socket is held, not pushed aside

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `target` | object id (with `model`) |  |  | **Target.** The object whose model carries the node. (required; scripts read) |
| `node` | string, socketNode, 1–128 chars |  |  | **Node.** The node (or bone) of the target's model it rides on (the list shows the model's nodes). (required; scripts read; format socketNode) |
| `position` | vec3 [x, y, z] | `[0,0,0]` | -10000 – 10000, step 0.05, m | **Offset.** The offset from the node, in the node's space. (scripts read) |
| `rotation` | quat | `[0,0,0,1]` |  | **Rotation offset.** The rotation from the node's (the Inspector shows degrees). (scripts read) |
| `scale` | vec3 [x, y, z] | `[1,1,1]` | 0.001 – 1000, step 0.05 | **Scale.** Scale relative to the node. (scripts read) |
| `attached` | bool | `true` |  | **Attached at start.** Rides on the node from the start (off: a script attaches it later with ctx.sockets.attach). (scripts read) |

<a id="component-viewAttach"></a>
## viewAttach — Held in the view

Goes wherever a camera looks, at a fixed place in its picture: a tool or a weapon in front of a first person camera, a cockpit, a lantern. It never trails behind the view, is drawn in front of everything that is not held (so it never cuts into a wall) and casts no shadow. Its own position in the scene is not used.

- Category: Object
- Added: from "+ Add component", starting as `{"position":[0.2,-0.2,0.5]}`
- On prefab objects: yes
- Cannot share an object with [`collider`](components-physics.md#component-collider): the view places a held object every step; a physics body is posed by physics
- Cannot share an object with [`controller`](components-physics.md#component-controller): the view places a held object every step; the player is moved by its controller
- Cannot share an object with [`mover`](components-gameplay.md#component-mover): a mover and the view would both place it
- Cannot share an object with [`patrol`](components-gameplay.md#component-patrol): a patrol and the view would both place it
- Cannot share an object with [`gravity`](components-gameplay.md#component-gravity): a held object does not fall
- Cannot share an object with [`faceMovement`](components-animation.md#component-faceMovement): the view turns a held object; it does not face its movement
- Cannot share an object with [`netTransform`](components-scripting.md#component-netTransform): its server and the view would both place it
- Cannot share an object with [`socketAttach`](#component-socketAttach): a socket and the view would both place it
- Cannot share an object with [`characterBody`](components-physics.md#component-characterBody): what is held in the view is not pushed aside
- Cannot share an object with [`walker`](components-gameplay.md#component-walker): the view places a held object every step; it does not walk
- Cannot share an object with [`virtualCamera`](components-camera.md#component-virtualCamera): a camera is not held in a view

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `camera` | object id (with `virtualCamera`), any scene |  |  | **Camera.** The virtual camera it is held in: it shows only while the view is there (none: whichever camera is live). (scripts read) |
| `position` | vec3 [right, up, ahead] | `[0,0,0]` | -100 – 100, step 0.01, m | **Place.** Metres to the right, up and ahead of the camera. (scripts read and write) |
| `rotation` | quat | `[0,0,0,1]` |  | **Rotation.** How it is turned from facing ahead: an object faces its +Z, as models are made (the Inspector shows degrees). (scripts read and write) |
| `scale` | vec3 [x, y, z] | `[1,1,1]` | 0.001 – 1000, step 0.05 | **Scale.** Its size in the view (its own scale is not used). (scripts read and write) |
| `fovY` | number |  | 1 – 179, step 1, deg | **Own field of view.** The vertical field of view it is drawn with, whatever the view's own is: it keeps its size while the view zooms, and its shape in a wide view (absent: the view's). (scripts read and write) |

GameObject menu: Cameras → Object held in the view
