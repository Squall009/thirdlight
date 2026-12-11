# Limits and defaults: project-model (part 1, from `animator.ts`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The limits and defaults `@thirdlight/project-model` defines, by source file. Values are the running build's.

<a id="limits-project-model--animator"></a>
## `animator.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-look-at-limits"></a>`LOOK_AT_LIMITS` | `{"yawMax":180,"pitchMax":90,"turnSpeedMin":1,"turnSpeedMax":7200,"turnSpeedDefault":360,"pointMax":1000000}` | Look-at bounds: per-bone turn limits (degrees each way) and the turn speed (degrees a second). |
| <a id="limit-max-animator-layers"></a>`MAX_ANIMATOR_LAYERS` | `3` | Override layers besides the base layer. |
| <a id="limit-max-blend-ground-speed"></a>`MAX_BLEND_GROUND_SPEED` | `1000` | A blend clip's ground speed bound (m/s): well past any running or driving clip. |
| <a id="limit-max-layer-mask"></a>`MAX_LAYER_MASK` | `128` | Bone names in one layer mask (the import cap on joints per skin). |

<a id="limits-project-model--area-lights"></a>
## `area-lights.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-area-light-defaults"></a>`AREA_LIGHT_DEFAULTS` | `{"shape":"rect","width":1,"height":0.5,"twoSided":false,"castShadow":true}` | The values an area light has when they are absent: a 1 × 0.5 m panel (a ceiling fixture's size) shining one way, casting shadows. |
| <a id="limit-area-light-size-max"></a>`AREA_LIGHT_SIZE_MAX` | `50` | An area light's longest side in metres: a lit ceiling, a window or a light strip down a hall fits; a larger emitter is a sky or a lit surface, not a light. |

<a id="limits-project-model--behavior-graph-nodes"></a>
## `behavior-graph-nodes.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-behavior-graph-limits"></a>`BEHAVIOR_GRAPH_LIMITS` | `{"nodes":256,"functions":32,"loopIterationsPerStep":10000,"listItems":1024,"mapEntries":256,"switchCases":32}` |  |
| <a id="limit-data-type-default"></a>`DATA_TYPE_DEFAULT` | `{"number":0,"boolean":false,"string":"","vector":[0,0,0]}` | The default value of each data type (an unwired collection is empty). |

<a id="limits-project-model--blocks"></a>
## `blocks.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-block-defaults"></a>`BLOCK_DEFAULTS` | `{"maxPush":60}` | The gameplay blocks' tuning when a component carries none. A mover shoves a character out of its way at up to 60 m/s (0.5 m per step at 120 Hz — a safety limit, not a feel). |
| <a id="limit-block-tuning-limits"></a>`BLOCK_TUNING_LIMITS` | `{"maxPush":{"min":1,"max":1000}}` | The ranges of the blocks' tuning fields. |
| <a id="limit-max-transition-fade"></a>`MAX_TRANSITION_FADE` | `5` | The longest transition fade (seconds, each way). |
| <a id="limit-max-transition-unloads"></a>`MAX_TRANSITION_UNLOADS` | `16` | At most this many scenes a transition unloads (the exit zone's limit). |
| <a id="limit-net-id-max"></a>`NET_ID_MAX` | `4294967295` | A network id: an unsigned 32-bit integer (what a server's typed arrays carry). |
| <a id="limit-net-transform-defaults"></a>`NET_TRANSFORM_DEFAULTS` | `{"delay":0.1,"extrapolate":0.25,"snap":5,"ground":true,"speedParam":"speed","movingParam":"moving","predict":false,"correctDistance":2,"correctTime":0.2}` | A networked transform's tuning when a component leaves it out: drawn 0.1 s behind the server (a 20 Hz server's two snapshots), extrapolated at most 0.25 s past the newest (a few lost snapshots, not a long silence), a jump past 5 m (a teleport, never a step at a run's speed between snapshots), a path's points standing on the ground; the animator parameters a player character's are named like; no prediction, and a predicted object's error corrected over 0.2 s (a fifth of a second reads as a nudge, not a jump) while it is within 2 m (a 200 ms link's disagreement at a run's speed is well under it; past it the prediction was wrong, not late). |
| <a id="limit-net-transform-limits"></a>`NET_TRANSFORM_LIMITS` | `{"delay":{"min":0,"max":2},"extrapolate":{"min":0,"max":2},"snap":{"min":0.01,"max":10000},"correctDistance":{"min":0.01,"max":1000},"correctTime":{"min":0,"max":2}}` |  |
| <a id="limit-primitive-defaults"></a>`PRIMITIVE_DEFAULTS` | `{"collectibleAmount":1,"collectibleSize":[1,1,1],"patrolSize":[1,1,1],"patrolDirection":[1,0,0],"wallProbe":0.05,"ledgeProbe":0.4}` | The primitives' values when a component leaves them out, with genre-neutral reasons: a collectible adds 1 (one of something) over a 1 m area (about a hand's reach around an object a person picks up); a patroller is a 1 m body (a person-sized walker's width) that looks 0.05 m ahead for a wall and 0.4 m down for floor from 0.1 m above its underside (a drop deeper than 0.3 m, knee height, is a ledge) — the same probes the engine used before; it starts walking along +X. |
| <a id="limit-primitive-limits"></a>`PRIMITIVE_LIMITS` | `{"amount":{"min":-1000000,"max":1000000},"respawn":{"min":0,"max":3600},"size":{"min":0.05,"max":500},"radius":{"min":0.025,"max":250},"speed":{"min":0,"max":50},"wait":{"min":0,"max":60},"wallProbe":{"min":0,"max":5},"ledgeProbe":{"min":0.1,"max":20},"damage":{"min":0,"max":1000}}` | The primitives' value ranges. |
| <a id="limit-switch-default-action"></a>`SWITCH_DEFAULT_ACTION` | `"interact"` | The input action an `interact` switch reads when it names none. |

<a id="limits-project-model--cameras"></a>
## `cameras.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-camera-path-limits"></a>`CAMERA_PATH_LIMITS` | `{"minPoints":2,"maxPoints":64,"coordinate":1000000}` |  |
| <a id="limit-camera-region-defaults"></a>`CAMERA_REGION_DEFAULTS` | `{"priority":0,"blendTime":0.5}` | Blend 0.5 s: the camera blend's own default (a region change reads as a camera move). |
| <a id="limit-camera-region-limits"></a>`CAMERA_REGION_LIMITS` | `{"size":{"min":0.05,"max":100000}}` | A region spans 5 cm (a doorway's sliver) to 100 km (a whole world). |
| <a id="limit-default-view-id"></a>`DEFAULT_VIEW_ID` | `"main"` | The view a game draws through. Every API that reads or sets the view takes a view key; there is one view today (`DEFAULT_VIEW_ID`), so a second one (a split screen, a networked player's) is a new key, not a new API. |
| <a id="limit-default-view-pose"></a>`DEFAULT_VIEW_POSE` | `{"position":[0,1.6,6],"rotation":[0,0,0,1]}` | Where the view looks from while no virtual camera is live (Play warns): 1.6 m up (eye height) and 6 m back along +Z, level and looking down −Z at the origin, where a new project's first objects land — something is on screen instead of a black frame, and nothing about it is game-specific. |
| <a id="limit-ground-forward-min"></a>`GROUND_FORWARD_MIN` | `0.001` | A view's forward flattened onto the ground shorter than this means it looks straight down or up, and the screen's up is read as the way forward instead. The runtime's view and the scene upgrade read a view's heading the same way. |
| <a id="limit-view-lens-defaults"></a>`VIEW_LENS_DEFAULTS` | `{"fovY":60,"near":0.1,"far":100}` | The project's default lens (the `camera_fov_deg`, `camera_near_m` and `camera_far_m` settings; a virtual camera without its own lens uses them): 60° vertical (the common game default, three.js's too) and 0.1–100 m, from arm's length to a large level — what the scene camera entity defaulted to before the engine owned the view, so an upgraded project draws the same. |
| <a id="limit-virtual-camera-defaults"></a>`VIRTUAL_CAMERA_DEFAULTS` | `{"priority":0,"enabled":true,"targetOffset":[0,0,0],"distance":5,"minDistance":0.5,"maxDistance":100,"yaw":0,"pitch":20,"pitchMin":-30,"pitchMax":80,"rotateSpeed":120,"zoomSpeed":10,"yawStep":90,"turnTime":0.25,"collision":true,"collisionRadius":0.2,"damping":0,"progress":0,"railSpeed":0,"railMode":"once","blend":"eased","blendTime":0.5,"letterbox":0,"shakeAmplitude":0,"shakeFrequency":8,"shakeRotation":0,"lookAheadMax":[3,3,3],"lookAheadSmoothing":0.2,"occlusion":"pullIn","pullInTime":0.1,"pullHoldTime":0.3,"pullOutTime":0.6,"autoExposure":false,"exposureMin":0.0625,"exposureMax":2,"exposureBrightenSpeed":1,"exposureDarkenSpeed":3,"exposureMetering":"centerWeighted","exposureCompensation":0}` | The engine defaults (every one genre-neutral): - priority 0: every camera equal until a project ranks them (the one activated last wins a tie); - distance 5 m: a few body lengths from a person-size target — the whole figure and some ground around it at a 60° lens; - pitch 20° with limits −30°…80°: slightly above (the ground ahead shows), never flipping over the top or far under the floor; - minDistance 0.5 m / maxDistance 100 m: the closest a pulled-in or zoomed camera comes (just outside a head) and the farthest it zooms (a small field in view); - rotateSpeed 120°/s: a third of a turn per second at full stick; - zoomSpeed 10 m/s: across the default range in a few seconds; - yawStep 90°: a quarter turn — the four sides of anything built on a grid; - turnTime 0.25 s: a snapped turn reads as a move, not a cut, and is done before the next press; - collisionRadius 0.2 m: a head's width of clearance from walls (the sphere pull-in casts, so the near plane stays out of a wall); - occlusion pullIn: a camera that never sits behind a wall and needs no material support (the third-person default of Unity's and Unreal's rigs); - pullInTime 0.1 s: in within a few frames, so a wall swinging in is never seen through (the camera is never left inside a collider whatever the time); - pullHoldTime 0.3 s: a doorway frame or a pillar passing by does not pump the camera in and out; - pullOutTime 0.6 s: back out as a calm move, slower than the way in; - autoExposure off: a camera shows the look's exposure as authored until a project asks for adaptation; - exposureMin 0.0625 / exposureMax 2 (multipliers, as the look's exposure): four stops down for sunlit ground and sky (an evening outdoor look meters about three stops over at exposure 1, noon more), one stop up for a dim room, so a night or a cellar stays dark instead of being lifted to grey; - exposureBrightenSpeed 1 / exposureDarkenSpeed 3 (per second, of the remaining gap in stops): stepping into the light settles in about a second, into the dark in about three, as the eye does (Unity's and Unreal's defaults alike); - exposureMetering centerWeighted: the subject in the middle of the frame counts most, a bright sky at the edge less; - exposureCompensation 0 stops: the frame's average lands on middle grey; - damping 0 s: rigid (the camera sits exactly where its rig says); - blend eased over 0.5 s: reads as a camera move without holding up play; - shakeFrequency 8 Hz: a handheld/impact tremor, not a vibration; - lookAheadMax 3 m per axis: about a storey or a few strides — the ground below a fall or the way ahead shows, the target never leaves the view; - lookAheadSmoothing 0.2 s: a take-off or a landing eases the look-ahead in and out instead of snapping the view. |
| <a id="limit-virtual-camera-limits"></a>`VIRTUAL_CAMERA_LIMITS` | `{"priority":{"min":-1000,"max":1000},"offset":{"min":-1000,"max":1000},"distance":{"min":0.1,"max":10000},"minDistance":{"min":0,"max":10000},"maxDistance":{"min":0.1,"max":10000},"yaw":{"min":-360,"max":360},"pitch":{"min":-89,"max":90},"rotateSpeed":{"min":0,"max":1440},"zoomSpeed":{"min":0,"max":1000},"yawStep":{"min":1,"max":180},"turnTime":{"min":0,"max":10},"collisionRadius":{"min":0,"max":5},"damping":{"min":0,"max":10},"point":{"min":-1000000,"max":1000000},"progress":{"min":0,"max":1},"railSpeed":{"min":-1000,"max":1000},"fovY":{"min":1,"max":179},"near":{"min":0.001,"max":100000},"far":{"min":0.01,"max":10000000},"blendTime":{"min":0,"max":30},"letterbox":{"min":0,"max":0.5},"shakeAmplitude":{"min":0,"max":10},"shakeFrequency":{"min":0.1,"max":60},"shakeRotation":{"min":0,"max":45},"deadZone":{"min":0,"max":1000},"bounds":{"min":-1000000,"max":1000000},"lookAhead":{"min":0,"max":10},"lookAheadMax":{"min":0,"max":1000},"lookAheadSmoothing":{"min":0,"max":10},"pullTime":{"min":0,"max":10},"exposure":{"min":0.01,"max":64},"exposureSpeed":{"min":0,"max":50},"exposureCompensation":{"min":-8,"max":8}}` | The ranges of the numeric fields (engine limits that keep the maths sane). |

<a id="limits-project-model--collider-shapes"></a>
## `collider-shapes.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-collider-3-d-limits"></a>`COLLIDER_3D_LIMITS` | `{"convexPoints":64,"meshVertices":1024,"meshTriangles":2048,"pointsTotal":1048576,"heightfieldCells":1024}` | The limits of the 3D collider shapes. A hull of 64 points and a mesh of 1,024 vertices / 2,048 triangles are far beyond a collision proxy (a `_COL` node is a handful of boxes' worth of triangles) and keep one collider inside a command request (64 KiB); a scene holds at most 1,048,576 hull/mesh points in all (a thousand full meshes: Rapier builds them in about 2 s at load and steps them in under 1 ms, measured). Every coordinate lies within the 64 m collider extent, like a polygon's. A compound has no shape count of its own: its hulls' and meshes' points count toward that scene budget, and the command request bounds one edit. A heightfield (made by the engine from a ground tile, never authored) has at most `heightfieldCells` cells a side: the largest tile's (1,025 samples). |
| <a id="limit-max-collider-extent"></a>`MAX_COLLIDER_EXTENT` | `64` |  |
| <a id="limit-max-polygon-vertices"></a>`MAX_POLYGON_VERTICES` | `8` | The points of one 2D polygon collider. A scene has no collider count of its own: every entity may carry one (the scene's entity cap bounds them); 16,384 static colliders cost Rapier about 3 ms a step (measured). |
| <a id="limit-min-polygon-area"></a>`MIN_POLYGON_AREA` | `0.000001` |  |

<a id="limits-project-model--components"></a>
## `components.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-capsule-limits"></a>`CAPSULE_LIMITS` | `{"minRadius":0.05,"maxRadius":5,"minHeight":0.1,"maxHeight":20,"maxOffset":5}` | The capsule ranges (m) — far beyond any character, small enough to keep the solver sane. |
| <a id="limit-character-3-d-limits"></a>`CHARACTER_3D_LIMITS` | `{"walkSpeed":{"min":0,"max":50},"runSpeed":{"min":0,"max":50},"airControl":{"min":0,"max":1},"gravityScale":{"min":0,"max":10},"jumpSpeed":{"min":0,"max":50},"slopeLimit":{"min":1,"max":89},"stepHeight":{"min":0,"max":1},"ledgeHeight":{"min":0.1,"max":5},"ledgeClimbTime":{"min":0.05,"max":5},"turnSpeed":{"min":0,"max":36000}}` | The 3D settings' ranges (a step-up below 0.01 m is off; a turn speed of 0 turns at once). |
| <a id="limit-controller-action-defaults"></a>`CONTROLLER_ACTION_DEFAULTS` | `{"moveAction":"move","jumpAction":"jump","runAction":"run"}` |  |
| <a id="limit-controller-movement-limits"></a>`CONTROLLER_MOVEMENT_LIMITS` | `{"climbSpeed":{"min":0.1,"max":50},"wallSlideSpeed":{"min":0,"max":50},"wallJumpAway":{"min":0,"max":50},"wallJumpUp":{"min":0,"max":50},"wallJumpLock":{"min":0,"max":5}}` | The climb and wall fields' ranges (m/s). |
| <a id="limit-controller-swim-limits"></a>`CONTROLLER_SWIM_LIMITS` | `{"swimDepth":{"min":0.2,"max":1},"swimFloat":{"min":0.2,"max":1},"swimSpeed":{"min":0.1,"max":50},"swimClimbOut":{"min":0,"max":5}}` | The swim fields' ranges (shares of the capsule's height; m/s; m). |
| <a id="limit-controller-tuning-limits"></a>`CONTROLLER_TUNING_LIMITS` | `{"acceleration":{"min":0.1,"max":1000},"deceleration":{"min":0.1,"max":1000},"coyoteTime":{"min":0,"max":1},"jumpBuffer":{"min":0,"max":1},"jumpRelease":{"min":0,"max":1},"groundSnap":{"min":0,"max":1},"skin":{"min":0.001,"max":0.1},"autostepHeight":{"min":0.01,"max":2}}` | The tuning ranges — wide enough for any character, narrow enough to keep the solver and the step counters sane. |
| <a id="limit-default-character-3-d"></a>`DEFAULT_CHARACTER_3D` | `{"walkSpeed":2,"airControl":0.5,"gravityScale":1,"jump":true,"stepHeight":0.3,"ledgeClimb":false,"ledgeHeight":1.2,"ledgeClimbTime":0.6,"turnSpeed":720,"faceMovement":true,"moveFrame":"view"}` | The character's settings when a controller carries none. Genre-neutral reasons: a 2 m/s walk is a brisk human walk (people walk at 1.2–1.5 m/s; a game walks a little faster so a map never drags); half the ground acceleration in the air steers a jump without mid-air U-turns; gravity is the project's (scale 1); most characters can hop, so jumping is on (turn it off for a game that only walks); a 0.3 m step-up climbs a stair riser (0.15–0.2 m) or a kerb without a jump, well below knee height; a ledge climb is off (not every game climbs) and, when on, pulls up onto ledges up to 1.2 m (chest height of the default 1.8 m capsule) in 0.6 s; 720°/s turns a half circle in a quarter second (responsive, never a snap) and the character faces where it moves; the move input is read relative to the live camera's heading (pushing up walks away from the camera, as most third-person controllers do; `world` reads it along the world axes). Run speed, jump speed and the slope limit are absent: the project's `run_speed`, `jump_velocity` and `max_slope_climb_deg` settings apply. |
| <a id="limit-default-collision-layer"></a>`DEFAULT_COLLISION_LAYER` | `"default"` | Collision layers. A 3D project names up to `MAX_COLLISION_LAYERS` layers in `content.collisionLayers`; together with the implicit "default" layer (every collider without `layers`) they are the 16 membership bits of the physics engine's collision groups. A collider lists the layers it is in; a script query's filter names the layers it sees. The names are identifiers (letters, digits, _; 1–32 characters). |
| <a id="limit-default-controller-capsule"></a>`DEFAULT_CONTROLLER_CAPSULE` | `{"radius":0.3,"height":1.8,"offset":[0,0]}` | The default character capsule when a controller carries none — 0.3 m radius and 1.8 m total height (an adult human standing: about 0.6 m across the shoulders, 1.8 m tall), centred on the entity. Every project made before the capsule became data plays with exactly this shape. |
| <a id="limit-default-controller-movement"></a>`DEFAULT_CONTROLLER_MOVEMENT` | `{"climbSpeed":2,"wallSlide":false,"wallSlideSpeed":2,"wallJump":false}` | Climbing and walls (both dimensions). Climbing needs no switch: a character climbs only inside a `climbVolume` (a scene without one plays as before). Wall slide and wall jump are off by default (not every game clings to walls). Genre-neutral reasons: a 2 m/s climb is the default 3D walk (half the default run: a ladder or a net is slower than running on the ground); a 2 m/s wall slide is a controlled slip, a fifteenth of the default 30 m/s fall cap; a wall jump leaves at the run speed and the jump speed (absent: the character's own, so it matches its normal jump). |
| <a id="limit-default-controller-swim"></a>`DEFAULT_CONTROLLER_SWIM` | `{"swimDepth":0.6,"swimFloat":0.75,"swimSpeed":2,"swimClimbOut":1}` | Swimming (both dimensions). Needs no switch: a character swims only where a fluid over its feet is deep enough, so a scene without one plays as before. Genre-neutral reasons: it swims where the fluid stands at 0.6 of its height over its feet (a walker wades to the chest, and past it the ground no longer carries it); it floats with 0.75 of its height under the surface (head and shoulders out); it swims at 2 m/s, the default climb speed (slower than the default run, as moving through water is); and it pulls itself out onto a bank whose top is up to 1 m over the surface (about an arm's reach from a floating height), over its ledge climb time. |
| <a id="limit-default-controller-tuning"></a>`DEFAULT_CONTROLLER_TUNING` | `{"acceleration":40,"deceleration":60,"coyoteTime":0.05,"jumpBuffer":0.06666666666666667,"jumpRelease":0.5,"groundSnap":0.1,"skin":0.01,"autostep":false,"autostepHeight":0.25}` | The character's movement tuning when a controller carries none — exactly the values every project played with before they became data (so recorded replays stay valid). Generic reasons: 40 / 60 m/s² reach a 4 m/s run in 0.1 s and stop in under 0.07 s (responsive but not instant, any walking character); 0.05 s coyote time and a 1/15 s (8 steps at 120 Hz) jump buffer are the usual few-frame forgiveness windows; releasing jump early keeps half the upward speed (variable jump height); a 0.1 m ground snap holds a walker on gentle slopes and small bumps; the 0.01 m skin is the physics gap that keeps the character from resting exactly on surfaces; autostep is off (a side-view character climbs by jumping) and climbs 0.25 m (above a 0.18 m stair step) when on. |
| <a id="limit-max-collision-layers"></a>`MAX_COLLISION_LAYERS` | `15` | Named layers besides `default`: Rapier's collision groups are 16 bits. |

<a id="limits-project-model--content-limits"></a>
## `content-limits.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-address-max-length"></a>`ADDRESS_MAX_LENGTH` | `128` | An address (the one name a script loads an asset or resource by): the label characters, longer, so a path-like name (`voice/intro/line-01`) fits. Unique across the project's assets and resources. |
| <a id="limit-asset-label-max-length"></a>`ASSET_LABEL_MAX_LENGTH` | `64` | An asset label (the name a script may load a group of assets by): a letter or digit, then letters, digits, `_`, `-`, `.` or `/`, at most this many characters. No spaces, so a search can say `l:voice`. |
| <a id="limit-asset-query-page-default"></a>`ASSET_QUERY_PAGE_DEFAULT` | `50` |  |
| <a id="limit-asset-query-page-max"></a>`ASSET_QUERY_PAGE_MAX` | `128` | A page of the asset catalog (the asset queries' largest and default page). |
| <a id="limit-audio-max-late-ms-default"></a>`AUDIO_MAX_LATE_MS_DEFAULT` | `500` | How late a sound played before its file is ready may still start (ms) when its caller does not say: half a second after its moment a hit or a bark still reads as that moment's; later it is dropped. |
| <a id="limit-audio-max-late-ms-limit"></a>`AUDIO_MAX_LATE_MS_LIMIT` | `60000` | The largest lateness bound a caller may set (ms): a minute, longer than any wait for one file. |
| <a id="limit-audio-voice-cap"></a>`AUDIO_VOICE_CAP` | `32` | The engine cap on concurrent sound voices (the `audio_voices` setting's maximum): mixing cost per voice, as common engines' real-voice defaults. |
| <a id="limit-audio-voices-default"></a>`AUDIO_VOICES_DEFAULT` | `8` | The `audio_voices` default: enough for overlapping effects in any scene. |
| <a id="limit-declaration-string-length-default"></a>`DECLARATION_STRING_LENGTH_DEFAULT` | `256` | A declared `string` property's length (code points) when it sets no `maxLength`, and the largest `maxLength` it may set. |
| <a id="limit-default-asset-folder"></a>`DEFAULT_ASSET_FOLDER` | `"assets"` | The folder of the game folder uploads land in when the user names none. |
| <a id="limit-index-page-default"></a>`INDEX_PAGE_DEFAULT` | `256` |  |
| <a id="limit-index-page-max"></a>`INDEX_PAGE_MAX` | `1024` | A page of the project index (`queryIndex`): its largest (also the most ids one page asks for) and its default size. |
| <a id="limit-max-asset-versions"></a>`MAX_ASSET_VERSIONS` | `32` | The content catalog's limits: the sizes of one file, one record and one model. A leaf module (no imports), so every model module can use them without an import cycle; `content.ts` re-exports them. Nothing here bounds how many assets or resources a project holds: a game has as many as it needs, each stored as its own file, so only a file's size and the runtime's memory are bounded (a guard test fails if a count of assets or resources comes back as a `MAX_*` here). |
| <a id="limit-max-audio-versions"></a>`MAX_AUDIO_VERSIONS` | `8` | Versions of one audio record (its file's size is bounded by `MAX_SOURCE_BYTES`, as every imported file's). |
| <a id="limit-max-behavior-diagnostics"></a>`MAX_BEHAVIOR_DIAGNOSTICS` | `32` | The most compile diagnostics a failed compile reports (the compiler, the workspace and the editor all cut there). |
| <a id="limit-max-behavior-file-bytes"></a>`MAX_BEHAVIOR_FILE_BYTES` | `65536` | The largest file in a script's source container (bytes). |
| <a id="limit-max-behavior-files"></a>`MAX_BEHAVIOR_FILES` | `16` |  |
| <a id="limit-max-behavior-output-bytes"></a>`MAX_BEHAVIOR_OUTPUT_BYTES` | `131072` |  |
| <a id="limit-max-behavior-source-bytes"></a>`MAX_BEHAVIOR_SOURCE_BYTES` | `262144` |  |
| <a id="limit-max-content-file-bytes"></a>`MAX_CONTENT_FILE_BYTES` | `1048576` | The largest content file, in canonical bytes: one resource record (a material, dialogue, UI document, …, each its own file) or the project-wide settings `content.json` holds. It bounds what one parse and one change carry; the number of files is not bounded. |
| <a id="limit-max-converted-source-bytes"></a>`MAX_CONVERTED_SOURCE_BYTES` | `134217728` | The largest original accepted for conversion (an FBX), in bytes. |
| <a id="limit-max-declaration-bytes"></a>`MAX_DECLARATION_BYTES` | `32768` | A behavior declaration's canonical bytes (2-space JSON and a newline). This alone bounds how many properties a behavior declares: a count cap would only be a guess at what one game needs. |
| <a id="limit-max-declaration-string-length"></a>`MAX_DECLARATION_STRING_LENGTH` | `1024` |  |
| <a id="limit-max-enum-values"></a>`MAX_ENUM_VALUES` | `32` |  |
| <a id="limit-max-folder-depth"></a>`MAX_FOLDER_DEPTH` | `32` | The deepest folder of the game folder the editor reads resources and asset files from. |
| <a id="limit-max-font-family-name"></a>`MAX_FONT_FAMILY_NAME` | `64` | The longest family name a font version records (characters). |
| <a id="limit-max-font-versions"></a>`MAX_FONT_VERSIONS` | `8` | Versions of one font asset record (TTF, OTF, WOFF2, WOFF). |
| <a id="limit-max-import-bytes"></a>`MAX_IMPORT_BYTES` | `68423696` | The largest imported file of any kind (bytes): the upload stage's bound, an asset record's `sourceByteLength` and a source read back. Each kind's own inspector keeps its own bound under it. |
| <a id="limit-max-open-stages"></a>`MAX_OPEN_STAGES` | `8` | Open import stages per project, and their staged bytes together (four of the largest files at once). |
| <a id="limit-max-owned-transforms"></a>`MAX_OWNED_TRANSFORMS` | `16` | The most entities a script may own the transforms of (`ownedTransforms`). |
| <a id="limit-max-prefab-bytes"></a>`MAX_PREFAB_BYTES` | `1048576` |  |
| <a id="limit-max-prefab-depth"></a>`MAX_PREFAB_DEPTH` | `16` |  |
| <a id="limit-max-prefab-entities"></a>`MAX_PREFAB_ENTITIES` | `1024` | One prefab: its entities (a building or a vehicle of many parts) and its depth. A prefab is one content file, so its bytes have the content file cap. |
| <a id="limit-max-prefab-overrides"></a>`MAX_PREFAB_OVERRIDES` | `64` | The most overrides one prefab instantiation request carries (commands and the editor's planner check it). |
| <a id="limit-max-request-bytes"></a>`MAX_REQUEST_BYTES` | `65536` | The largest command request, in canonical bytes (the whole envelope). It bounds what one parse and one undo step carry, and with it how many objects one command names: a selection is moved, pasted, edited or deleted in one command (one undo step) with no count of its own. Only a stream of batches (a scatter or decal stroke as it is drawn) is split by these bytes. Defined here, not in commands, because the editor reads model limits but not commands. |
| <a id="limit-max-source-bytes"></a>`MAX_SOURCE_BYTES` | `33554432` | The largest imported model or audio file (bytes; an audio file of any length). Textures have their own bound ({@link MAX_TEXTURE_SOURCE_BYTES}); the upload stage takes the larger ({@link MAX_IMPORT_BYTES}). The number of files is not bounded. |
| <a id="limit-max-source-path-length"></a>`MAX_SOURCE_PATH_LENGTH` | `512` | The longest accepted `sourcePath` (UTF-16 code units). |
| <a id="limit-max-staged-bytes-per-project"></a>`MAX_STAGED_BYTES_PER_PROJECT` | `273694784` |  |
| <a id="limit-max-texture-edge"></a>`MAX_TEXTURE_EDGE` | `4096` | The largest texture edge (pixels): every GPU the engine targets samples it; texture streaming revisits it. |
| <a id="limit-max-texture-layers"></a>`MAX_TEXTURE_LAYERS` | `256` | The layers of a texture array (WebGL 2 and WebGPU both guarantee 256). |
| <a id="limit-max-texture-source-bytes"></a>`MAX_TEXTURE_SOURCE_BYTES` | `68423696` | The largest imported texture file (bytes): derived from the largest texture, so any image the engine can draw at full size imports, however busy (noise and normal maps barely compress: a 4096² normal map is ~60 MB as a PNG). The worst PNG of `MAX_TEXTURE_EDGE`² 8-bit RGBA stores its rows uncompressed; 1/256 more covers zlib's stored-block headers and IDAT chunks of at least 4 KiB, and 1 MiB its other chunks (colour profile, text). 16-bit images of that size may not fit. |
| <a id="limit-max-texture-versions"></a>`MAX_TEXTURE_VERSIONS` | `8` | Versions of one texture asset record (PNG/JPEG/WebP/KTX2). |
| <a id="limit-max-total-decoded-bytes"></a>`MAX_TOTAL_DECODED_BYTES` | `536870912` | The total decoded bytes of one model (`decodedGeometryBytes + decodedImageBytes`). |
| <a id="limit-model-json-chunk-bytes-max"></a>`MODEL_JSON_CHUNK_BYTES_MAX` | `8388608` | The largest JSON chunk of an imported GLB (bytes). |

<a id="limits-project-model--content-settings"></a>
## `content-settings.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-fixed-step-hz"></a>`DEFAULT_FIXED_STEP_HZ` | `120` | The simulation's step rate when a project sets none (`fixed_step_hz`), and the rates it may choose. 120 Hz: two steps per 60 Hz display frame (smooth on common displays, cheap for any 2D scene); 60 halves the cost, 240 halves the step for fast motion. The runtime, the physics ports, the game page, the worker and the exporter all read these. |
| <a id="limit-default-hidden-step-hz"></a>`DEFAULT_HIDDEN_STEP_HZ` | `2` | Frames a second a game runs while its page is hidden (another tab, the window minimised; `hidden_step_hz`): the browser stops drawing it, but an online game must keep reading its connection and answering the server. Each such frame catches up the game time since the last one, so the game and its keep-alives keep pace with real time; on return the drawn frames' usual bound applies, so nothing is played out in a burst. The range ends at 30 (above that, hiding saves little). |
| <a id="limit-hidden-step-hz-max"></a>`HIDDEN_STEP_HZ_MAX` | `30` |  |
| <a id="limit-hidden-step-hz-min"></a>`HIDDEN_STEP_HZ_MIN` | `1` |  |

<a id="limits-project-model--content"></a>
## `content.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-engine-timing-defaults"></a>`ENGINE_TIMING_DEFAULTS` | `{"dropThroughTime":0.125,"settleTime":0.1}` | Engine timing every project played with before it became data (recorded replays stay valid). Generic reasons: falling through a one-way platform ignores it for 0.125 s (enough to clear a thin platform at any normal fall speed); the world settles for 0.1 s before the first frame so resting bodies start at rest. |

<a id="limits-project-model--decal-pages"></a>
## `decal-pages.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-decal-page-limits"></a>`DECAL_PAGE_LIMITS` | `{"gutter":8,"align":16,"sizeMin":256,"composeSizeMax":2048}` | - `gutter`: pixels around a copied rectangle that repeat its edge; - `align`: a copied rectangle's padded box starts and ends on multiples of this, so the texels of the first levels never straddle two boxes (gutter 8 and align 16 keep levels 0–3 of any rectangle at least 16 px across inside its box, a 64 px one to level 4); - `sizeMin`: the smallest page (a few small marks still share one); - `composeSizeMax`: the largest page made from copied rectangles: the KTX2 encoder takes 12 Mpix an image, and 2048² is the largest power-of-two square within it. |

<a id="limits-project-model--decals"></a>
## `decals.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-decal-cell-budget"></a>`DECAL_CELL_BUDGET` | `16` | The overlap budget: the most projected decals one cell of the renderer's decal index lists, so the most a pixel loops over. Past it a cell keeps the highest sort orders (the marks drawn on top) and drops the rest. It is a cost per pixel, not a cap on decals in a project: a level may hold any number, spread out. Sixteen covers a dense spot (a doorway's scuffs, a pile of stains) with room left; a pixel under none pays one index read. |
| <a id="limit-decal-defaults"></a>`DECAL_DEFAULTS` | `{"size":[1,1,1],"mode":"projected","normalFade":90,"edgeFade":[0.3,0.3],"sortOrder":0}` | A new decal: a 1 m cube projected along −Z; faces turned more than 90° from the projector get nothing (it fades out over the last fifth of the angle); it fades over 30 % of the box depth at each end (Godot's upper and lower fades), so a mark ends softly on a surface that leaves the box. |
| <a id="limit-decal-limits"></a>`DECAL_LIMITS` | `{"sizeMax":1000,"normalFadeMin":1,"normalFadeMax":180,"fadeDistanceMax":100000,"sortOrderMin":-1000,"sortOrderMax":1000}` | The component's bounds: - a box side up to 1000 m: a decal is a mark on a level, the size of a puddle to a road marking; a whole-level change is a material's job; - the normal fade is the angle from facing the projector, 1–180°: 180 lets back faces take the mark too; - edge fades are fractions of the box depth; - the fade distance runs to the farthest a camera sees (a far plane's 100 km); - sort orders −1000 to 1000 leave room between groups of marks. |
| <a id="limit-decal-transient-budget"></a>`DECAL_TRANSIENT_BUDGET` | `256` | The transient budget: the most decals scripts' spawns (`ctx.decals.spawn`: bullet holes, footprints, scorch marks) keep on screen at once. A spawn past it fades the oldest spawned decal out (over {@link DECAL_TRANSIENT_FADE_SECONDS}), so a long fight leaves the newest marks and costs the index and the pixels no more than this many. It is a cost budget of the page, not a cap on decals in a project: authored decals never count, and a spawn is never refused for it. |

<a id="limits-project-model--dialogue"></a>
## `dialogue.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-dialogue-defaults"></a>`DIALOGUE_DEFAULTS` | `{"textSpeed":40,"autoAdvance":false,"autoDelay":0.5,"duck":0.4,"backlog":50,"blipEvery":2,"blipVolume":0.6,"expression":"neutral","voiceMaxLateMs":1000}` | Engine defaults, each with a genre-neutral reason: - textSpeed 40 chars/s: comfortably faster than speech (~15 chars/s), so the text leads a voice and a silent line reads without waiting. - autoDelay 0.5 s: a beat after the voice ends before the next line. - duck 0.4: a voice stays clear over music and effects without silencing them. - backlog 50 lines: a scene's worth of history in a small view model. - blipEvery 2, blipVolume 0.6: a blip per syllable-ish, under the music. |
| <a id="limit-dialogue-limits"></a>`DIALOGUE_LIMITS` | `{"nodes":1024,"portraits":32,"textChars":1024,"optionChars":256,"exprChars":512,"variables":256,"variableText":256,"bindings":16,"seen":8192,"backlog":100,"hopsPerStep":256,"frameInputs":8,"nameChars":64,"signalValueChars":256}` |  |

<a id="limits-project-model--dressing"></a>
## `dressing.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-dressing-limits"></a>`DRESSING_LIMITS` | `{"density":{"min":0.0001,"max":100},"spacingMax":100,"coverSpacingMax":8,"scale":{"min":0.01,"max":100},"slopeMax":90,"yawMax":360,"wetnessMax":7,"distanceMax":8,"noiseScaleMin":0.01,"noiseScaleMax":100000}` | Bounds of a dressing's values (dimensions of a value, not counts): the scatter rules' own where a field is one of theirs. |

<a id="limits-project-model--effect-graph-kinds"></a>
## `effect-graph-kinds.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-effect-graph-limits"></a>`EFFECT_GRAPH_LIMITS` | `{"nodes":256}` | Engine limits of one system graph (not tuning values). |
| <a id="limit-effect-max-particles"></a>`EFFECT_MAX_PARTICLES` | `1048576` | The data bound of one system's capacity (2^20): executors cap lower (the CPU fallback has its own documented cap). A Lights block lights at most as many particles as its system holds. |

<a id="limits-project-model--effects"></a>
## `effects.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-effect-defaults"></a>`EFFECT_DEFAULTS` | `{"duration":2,"loop":true,"seed":1,"bounds":{"center":[0,1,0],"size":[4,4,4]},"maxParticles":1000,"space":"local"}` | A new effect's settings (engine defaults): a 2 s looping cycle — short enough to see the loop while authoring, any effect sets its own; seed 1; bounds a 4 m cube centred 1 m above the origin (a person-sized effect standing on its origin). |
| <a id="limit-effect-limits"></a>`EFFECT_LIMITS` | `{"systems":16,"parameters":32,"maxParticles":1048576,"duration":3600,"seed":4294967295,"extent":10000}` | Engine limits (not tuning values). |

<a id="limits-project-model--entity-ids"></a>
## `entity-ids.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-entity-id-max"></a>`ENTITY_ID_MAX` | `9007199254740991` | The largest number an assigned id takes. Past 999,999 the number simply has more digits. |

<a id="limits-project-model--environment-presets"></a>
## `environment-presets.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-environment-preset-limits"></a>`ENVIRONMENT_PRESET_LIMITS` | `{"lights":32,"intensity":1000,"lightmapIntensity":8}` | Engine limits of environment presets (documented in docs/manual/features/environment.md). |

<a id="limits-project-model--errors"></a>
## `errors.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-message-limit"></a>`MESSAGE_LIMIT` | `256` | The longest error message (characters): session, runtime and Play errors are clipped to it, log-safe. |

<a id="limits-project-model--event-cues"></a>
## `event-cues.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-event-cue-limits"></a>`EVENT_CUE_LIMITS` | `{"name":64}` | Engine limits: the name length (a signal name's). The table has as many rows as the game needs. |

<a id="limits-project-model--fog-body"></a>
## `fog-body.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-fog-body-fade-default-m"></a>`FOG_BODY_FADE_DEFAULT_M` | `1` | A body's fade when none is set (metres). |
| <a id="limit-fog-body-patch-metres-default"></a>`FOG_BODY_PATCH_METRES_DEFAULT` | `8` | A patch's size when none is set (metres): a few strides across, patches a walker passes through. |
| <a id="limit-fog-body-patch-metres-max"></a>`FOG_BODY_PATCH_METRES_MAX` | `256` |  |
| <a id="limit-fog-body-patch-metres-min"></a>`FOG_BODY_PATCH_METRES_MIN` | `1` | The smallest patch is two cells across; the largest a hill's. |

<a id="limits-project-model--frame-rate-cap"></a>
## `frame-rate-cap.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-frame-rate-cap-choices"></a>`FRAME_RATE_CAP_CHOICES` | `["30","60","120","none"]` | What a settings field bound to the cap may choose: each cap as text, and 'none' (no cap). |

<a id="limits-project-model--game-data"></a>
## `game-data.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-game-data-depth-max"></a>`GAME_DATA_DEPTH_MAX` | `32` | Nesting depth of game data (JSON parsers stop far deeper; this keeps a walk over it bounded). |

<a id="limits-project-model--graph"></a>
## `graph.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-graph-curve-limits"></a>`GRAPH_CURVE_LIMITS` | `{"minKeys":2,"maxKeys":16,"minStops":1,"maxStops":8}` | The bounds of the `curve` and `gradient` field types. |
| <a id="limit-graph-limits"></a>`GRAPH_LIMITS` | `{"nodes":4096,"edgesPerNode":4,"groups":256,"comments":256,"reroutesPerEdge":16,"titleLength":64,"commentLength":2000,"coordinate":1000000,"size":100000,"ops":512}` | Engine limits that protect the editor and the backend (not tuning values). |

<a id="limits-project-model--input"></a>
## `input.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-default-input"></a>`DEFAULT_INPUT` | `{"actions":[{"name":"move","type":"axis1d","map":"gameplay","bindings":[{"kind":"keys1d","negative":"KeyA","positive":"KeyD"},{"kind":"keys1d","negative":"ArrowLeft","positive":"ArrowRight"},{"kind":"gamepadButtons1d","negative":14,"positive":15},{"kind":"gamepadAxis","axis":0}]},{"name":"jump","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"Space"},{"kind":"gamepadButton","button":0}]},{"name":"attack","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyJ"},{"kind":"gamepadButton","button":2}]},{"name":"interact","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyE"},{"kind":"gamepadButton","button":3}]},{"name":"pause","type":"button","map":"ui","bindings":[{"kind":"key","code":"Escape"},{"kind":"gamepadButton","button":9}]},{"name":"submit","type":"button","map":"ui","bindings":[{"kind":"key","code":"Enter"},{"kind":"gamepadButton","button":0}]},{"name":"cancel","type":"button","map":"ui","bindings":[{"kind":"key","code":"Backspace"},{"kind":"gamepadButton","button":1}]},{"name":"navigate","type":"axis2d","map":"ui","bindings":[{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"gamepadStick","x":0,"y":1}]}]}` | The side-view controls (`move` along the plane), plus the actions menus and gameplay blocks use. |
| <a id="limit-default-input-3-d"></a>`DEFAULT_INPUT_3D` | `{"actions":[{"name":"move","type":"axis2d","map":"gameplay","bindings":[{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"gamepadStick","x":0,"y":1}]},{"name":"run","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"ShiftLeft"},{"kind":"key","code":"ShiftRight"},{"kind":"gamepadButton","button":10}]},{"name":"jump","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"Space"},{"kind":"gamepadButton","button":0}]},{"name":"attack","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyJ"},{"kind":"gamepadButton","button":2}]},{"name":"interact","type":"button","map":"gameplay","bindings":[{"kind":"key","code":"KeyE"},{"kind":"gamepadButton","button":3}]},{"name":"pause","type":"button","map":"ui","bindings":[{"kind":"key","code":"Escape"},{"kind":"gamepadButton","button":9}]},{"name":"submit","type":"button","map":"ui","bindings":[{"kind":"key","code":"Enter"},{"kind":"gamepadButton","button":0}]},{"name":"cancel","type":"button","map":"ui","bindings":[{"kind":"key","code":"Backspace"},{"kind":"gamepadButton","button":1}]},{"name":"navigate","type":"axis2d","map":"ui","bindings":[{"kind":"keys2d","up":"ArrowUp","down":"ArrowDown","left":"ArrowLeft","right":"ArrowRight"},{"kind":"keys2d","up":"KeyW","down":"KeyS","left":"KeyA","right":"KeyD"},{"kind":"gamepadStick","x":0,"y":1}]}]}` | The default actions of a free (not side-view) game without its own input — the side-view defaults with `move` as a 2D axis (W/A/S/D, the arrow keys and the left stick: forward, back and sideways) and a `run` button (Shift, the left-stick press — the usual sprint controls), which the character controller reads. |
| <a id="limit-input-hold-max"></a>`INPUT_HOLD_MAX` | `10` |  |
| <a id="limit-input-hold-min"></a>`INPUT_HOLD_MIN` | `0.05` | A binding's hold modifier — the binding counts only after it has been held this long (seconds): a hold instead of a tap. 0.05 s is about three frames at 60 Hz (shorter is indistinguishable from a tap); 10 s bounds a deliberate long hold. |
| <a id="limit-input-settings-max-bytes"></a>`INPUT_SETTINGS_MAX_BYTES` | `65536` | The input settings' size: no count of actions, maps or glyphs, since a game with many abilities, hotbar slots or modes names as many as it needs. The settings are one value that one `setInput` writes whole, so they are bounded by the request's bytes, and a project file is held to the same bytes so every bound derived from them holds for what is on disk too. |
| <a id="limit-max-input-bindings"></a>`MAX_INPUT_BINDINGS` | `8` |  |

<a id="limits-project-model--instance-brush"></a>
## `instance-brush.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-instance-brush-defaults"></a>`INSTANCE_BRUSH_DEFAULTS` | `{"radius":2,"density":1,"spacing":0.5,"scale":[0.8,1.2],"yaw":360,"align":0,"seed":1}` | A new brush's settings (the editor's starting point). |
| <a id="limit-instance-brush-limits"></a>`INSTANCE_BRUSH_LIMITS` | `{"dabs":256,"samples":1536,"radius":{"min":0.05,"max":50},"density":{"min":0.001,"max":100},"spacing":{"min":0,"max":50},"scale":{"min":0.01,"max":100},"yaw":{"min":0,"max":360},"align":{"min":0,"max":1},"extent":100000}` | What one stroke may carry. `dabs` and `samples` keep a stroke (with its surface, three numbers per candidate) inside one command request; the rest are the fields' sane ranges. |

<a id="limits-project-model--interactor"></a>
## `interactor.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-interactor-defaults"></a>`INTERACTOR_DEFAULTS` | `{"margin":0.3,"strength":1,"recovery":1,"ruleBend":1}` |  |
| <a id="limit-interactor-limits"></a>`INTERACTOR_LIMITS` | `{"radius":{"min":0.05,"max":50},"strength":{"min":0,"max":4},"recovery":{"min":0,"max":30},"ruleBend":{"min":0,"max":4}}` |  |

<a id="limits-project-model--light-layers"></a>
## `light-layers.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-light-layer-name"></a>`MAX_LIGHT_LAYER_NAME` | `32` | Longest layer name. |

<a id="limits-project-model--lighting"></a>
## `lighting.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-max-baked-lights"></a>`MAX_BAKED_LIGHTS` | `64` |  |
| <a id="limit-max-lightmap-atlases"></a>`MAX_LIGHTMAP_ATLASES` | `16` | One scene bake's atlases, entries and baked lights: the bake format's own bounds (scalable lighting reworks the bake). |
| <a id="limit-max-lightmap-entries"></a>`MAX_LIGHTMAP_ENTRIES` | `4096` |  |
| <a id="limit-max-surface-bake-files"></a>`MAX_SURFACE_BAKE_FILES` | `64` | Most files of one saved surface bake (each up to `MAX_TEXTURE_EDGE` rows of the container's width). |

<a id="limits-project-model--manifest"></a>
## `manifest.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-manifest-content-file-max-bytes"></a>`MANIFEST_CONTENT_FILE_MAX_BYTES` | `33554432` | The most bytes one content file of a Play build or an export may hold; the play content store takes it as its single-artifact cap. |
| <a id="limit-runtime-content-manifest-max-bytes"></a>`RUNTIME_CONTENT_MANIFEST_MAX_BYTES` | `33554432` | The manifest document cap: the manifest is one file like the content files it lists, so it has their per-file cap. Asset rows, rigs and prefabs are still inline and grow with the game; a fixed cap below a file's would bound how many assets a game ships. |

<a id="limits-project-model--material-alpha"></a>
## `material-alpha.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-material-alpha-cutoff-default"></a>`MATERIAL_ALPHA_CUTOFF_DEFAULT` | `0.5` | The cutoff a cut-out material draws at when it names none (the material schema's default, and glTF's for MASK). |

<a id="limits-project-model--material-graph-kinds"></a>
## `material-graph-kinds.ts`

| Constant | Value | What it is |
|---|---|---|
| <a id="limit-material-data-max"></a>`MATERIAL_DATA_MAX` | `64` | The largest data parameter, cells per side (engine limit): 64 × 64 RGBA8 is 16 KiB per object — enough for a per-cell overlay of a large board or map region, small enough to send whole on every change. |
