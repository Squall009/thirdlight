# Sprites

A **sprite** is a flat, frame-animated figure that stands in the lit 3D world:
a person, a creature, a flame, a sign. It is an ordinary object with a
**Sprite** component. Its pictures come from a **sprite sheet**, a project
item that cuts images into frames and puts the frames together to animations.

A sprite needs no model, no collider, no script and no animator. Whatever
moves an object moves it: a mover, a character controller, a script, a
timeline. It is lit by the same sun, lamps and bounce light as the world round
it, throws and receives shadows, is hidden by what stands in front of it, and
can be clicked in the Scene view.

The **Sprite starter** on the Projects page is a small square to walk about in,
made of what this page describes: [A scene in this look](#a-scene-in-this-look).

The fields one by one: [the Sprite component](../reference/components-rendering-1.md#component-sprite),
[the sheet](../reference/content-blocks-animators.md#content-spriteSheets).

## From an image to a figure

1. **Import the images** into the project (Project tab → **import…**) with
   **textures** on *keep the image*. A compressed image (KTX2) works too, but
   it is stored in blocks of 4 × 4 pixels, which blurs pixel art and lets
   frames that share a block show at each other's edge.
2. **Make the sheet**: right click the image in the Project tab, **Create** →
   **Sprite sheet**, and [cut it into frames](#in-the-editor). A command or a
   file [makes one too](#by-commands-or-as-a-file).
3. **Place the figure**: drag the sheet from the Project tab into the Scene
   view, or press **place** in its Inspector. An object with the component
   **Sprite** stands there, its feet on the ground under the pointer, in the
   sheet's animation of rest. The Inspector picks another **Animation**, or one
   **Frame**. Its size comes from the sheet; the object's scale makes it
   larger. An object that is there already takes the component from **Add
   component**.
4. **Let the player steer it**: give the object a **Player controller** and an
   [animator](animation.md) with a state for each animation, and set
   **Direction** to *The way it moves*. A picture stands on its object's place,
   so set the capsule's [**Offset**](physics.md#the-players-collision-capsule)
   to half its height (0 and 0.9 for one of 1.8 m). Left at 0 the object is in
   the middle of the capsule, and the figure floats that much above the
   ground.

## Sprite sheets

A sheet holds, in this order:

- **Pages**: the images its frames are cut from, one or several. A page has a
  colour image, whose alpha cuts the figure out, and where the figure has them
  three more images of the same layout: a **normal** map, a **packed** map
  (occlusion in red, roughness in green, metalness in blue) and an
  **emissive** map (what glows). A page keeps the size its frames were cut at,
  so the same image drawn again at twice the size still fits: no frame has to
  be cut anew.
- **Frames**: rectangles on the pages, in whole pixels from the top left
  corner. Frames may touch: nothing outside a frame's own rectangle is ever
  drawn. A frame that was trimmed (the empty border cut away to pack more on a
  page) also says where it stood in the picture as it was drawn, so the figure
  does not jump.
- **Pivot**: the point the figure stands on, which is where its object is: by
  default the middle of the untrimmed frame's bottom edge. The sheet can move
  it, and a frame can have its own.
- **Pixels per metre**: how large the figure is. A person of 1.75 m drawn 56
  pixels high has 32.
- **Animations**: each a list of **steps**. A step lasts a number of
  milliseconds and may name **events** it sends as it starts (a footstep, a
  blow that lands). An animation can **loop**, and can play back and forth.
- **Directions**: the sides of the figure an animation is drawn from, named by
  what the player sees: `front` looks at the player, `right` to the right of
  the picture. An animation has one side (`front`), two (`right`, `left`), four
  (those with `back`) or eight. A side that is another one flipped is not
  drawn twice: it is `{"mirror": "right"}`. All sides share the steps, so a
  figure that turns, or a camera that goes round it, changes neither the
  timing nor the events.
- **Palette** (optional): an image that gives an indexed sheet its colours. The
  red of a page's pixel (0–255) names the column, the sprite's **Palette row**
  the row, so ten uniforms are one sheet.

### In the editor

Double-click a sheet in the Project tab. Its tab shows the page with its
frames, the fields beside it and the animations below; the preview pane plays
the animation as the game does, and turning its view shows the figure's other
sides.

1. **Cut the page.** *Even cells* cuts it into rows and columns: they are
   guessed from the picture, and the page shows the frames while you change
   the numbers. *By the picture* makes a frame of each part that stands apart
   (**Join within** keeps a spark with its sword). **Trim the clear room** cuts
   every frame down to what is drawn on it, which costs less to draw; the
   figure stands where it stood. For the first cut, **Figure height** says how
   high the figure is in the game, and so how many pixels a metre has. A page
   that is cut again loses no animation, as long as its frames keep their names.
2. **Make an animation.** Drag over its frames on the page and press **New
   animation**. Frames in several lines are taken as sheets are drawn: each
   line a side of the figure, each line an animation of its own, or all of
   them one after another.
3. **Give it its time.** The strip below has a column for each step: how long
   it shows, the events it sends, and the frame each side shows then. **a
   second** sets all steps at once; **Loop** and **There and back** say how it
   goes round. Click a step to look at it, drag it to another place, or take it
   out with Delete. A side with **mirror** on is the one across from it, flipped.
4. **Change single frames** on the page: click one (Ctrl: one more), then drag
   it or its grips, move it by a pixel with the arrows, or type its numbers.
   The mark at its feet is its pivot. **Draw a frame** makes one by hand.

Each of these is one step to undo, and what somebody changes over MCP or in
the file shows at once.

### By commands, or as a file

**By commands**, as an agent does over MCP: `setSpriteSheet` makes the sheet
with its pages, and `editSpriteSheet` with a `grid` cuts a page into even
frames in one go, `<name>-<row>-<column>`. Every later change is an
`editSpriteSheet` with only what it changes, and undo gives back only that.
The reference has every argument: [`setSpriteSheet`](../reference/ops-detail-r-w.md#op-setSpriteSheet),
[`editSpriteSheet`](../reference/ops-detail-a-r.md#op-editSpriteSheet).

**As a file**, as a drawing program's export script writes it:
`<name>.spritesheet.json` anywhere in the game folder. The project takes it in
at its next file check (when the editor's window gets focus, or **check
files** in Problems), as one step to undo; a file that is written again is
read again.

```json
{
  "tlresource": 1,
  "kind": "spritesheet",
  "id": "guard",
  "data": {
    "spriteSheetFormat": 1,
    "sheetId": "guard",
    "name": "Guard",
    "pixelsPerMetre": 32,
    "pages": [{ "color": "guard-image", "size": [128, 128] }],
    "frames": [
      ["stand", 0, 0, 0, 32, 56],
      ["walk-1", 0, 32, 0, 32, 56],
      ["walk-2", 0, 64, 0, 32, 56],
      ["back", 0, 0, 56, 32, 56],
      ["back-1", 0, 32, 56, 32, 56],
      ["back-2", 0, 64, 56, 32, 56]
    ],
    "animations": [
      {
        "name": "Idle",
        "loop": true,
        "steps": [[1000]],
        "directions": { "right": ["stand"], "left": { "mirror": "right" } }
      },
      {
        "name": "Walk",
        "loop": true,
        "steps": [[140, "step"], [140]],
        "directions": {
          "front": ["walk-1", "walk-2"],
          "right": ["walk-1", "walk-2"],
          "back": ["back-1", "back-2"],
          "left": { "mirror": "right" }
        }
      }
    ]
  }
}
```

`color` is the id of the imported image, as the Inspector shows it. A frame is
a row: its id, its page (from 0), x, y, width and height; a trimmed one goes on
with where the rectangle stood in the picture (x, y) and that picture's width
and height; one with a pivot of its own then has the pivot's x and y, in pixels
from the middle of the bottom edge.

### What Problems says about a sheet

None of these keeps the project from opening, and each line goes once its
cause is mended:

| Problem | What happened | What to do |
|---|---|---|
| `sprite_texture_missing` | An image the sheet names is not in the project | Import it again, or name another |
| `sprite_page_changed` | The image has another shape than the one its frames were cut from | Cut the page again; twice the size in both directions needs nothing |
| `sprite_map_size` | A normal, packed or emissive map is not the size of its colour image | Export it at the same size |
| `sprite_frames_close` | The image is compressed and frames share a block | Import the page without an encoding |
| `sprite_picture_missing` | An object, an animator or a timeline names an animation or a frame the sheet lacks | Pick another, or draw it; until then the game shows what the sheet has |

A sheet that an object shows or a script names is not deleted, and neither is
an image that a sheet names. The images stay when a sheet goes.

## Which side is seen

**Direction** says where the figure faces, and every view then shows the side
it sees of it; two cameras may show two sides in the same frame.

- *As the object is turned* (the default): the front looks along the object's
  blue axis (+Z).
- *The way it moves*: the last direction it went in on the ground, kept while it
  stands. For anything that walks. An object put somewhere else, more than 2 m
  in one step, has not walked there and keeps its heading.
- *Always the front*, *Always right* …: one side for every view.

A sheet that lacks a side shows the nearest one it has: with `right` and
`left` alone a figure that walks away from the camera shows one of the two.

**Stands** says how the picture is turned to the camera:

- *Upright* (the default): it turns about the vertical and stays upright when
  the camera looks down. For figures seen from the side or a little above.
- *Parallel to the screen*: it also tilts with the camera. For steep and
  top-down views, where an upright picture would look squashed.
- *Fixed*: as the object is turned, like a painted board. It can be seen from
  behind, flipped.

Only the camera that draws decides this: a turning camera costs nothing and
changes no game state.

## Playing

A sprite plays its **Animation** from the start of the scene (none picked: the
sheet's first by name), at its **Speed**; or it shows one **Frame** and stands
still, such as a crate cut out of a sheet of props. **Random start** begins
somewhere in the animation, so that a crowd is not in step; the same replay
starts it alike.

Pictures change in the simulation's fixed steps, and never by the drawn frame.
So a level plays back the same everywhere, a fight can be timed by a
sprite's steps, and a slow machine skips pictures, not time.

**In the Scene view** a sprite stands as the game shows it first. **Gizmos →
Play sprites** has them play there, those with an animator in the state it
starts in; nothing else runs. While a timeline is open, the figures it moves
or cues are shown as the game shows them when it is at the playhead.

**From a script**, `ctx.sprite(id)`:

```js
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const guard = ctx.sprite(ctx.entityId);
    if (ctx.input.pressed('attack')) {
      guard.play('Strike');   // at once, from its start
      guard.queue('Idle');    // when that has ended
    }
  },
  // The object's own hook: an event that a step of the animation names.
  onAnimatorEvent(state, event, ctx) {
    if (event.name === 'step') ctx.audio.play('footstep', { bus: 'sfx', volume: 0.5 });
  },
};
```

`play`, `queue`, `stop`, `show` (one frame), `setSpeed`, `setDirection`,
`face(x, z)` (a direction on the ground) and `setSheet` (another costume with
the same animations) change it; `animation`, `step`, `time`, `playing`,
`speed` and `sheet` tell what it does. `play` with the animation that plays
already changes nothing, so it may be called every step. An animation or sheet
the game does not have answers `false` and leaves the picture. The events are
also in `ctx.events` for every script. [Every call](../reference/script-types-behavior-animator-handle.md#script-type-behavior-sprite-handle);
visual scripts have a node for each.

**The look** can change while the game runs:
`ctx.entity(id).set('sprite', { … })` with **tint** (multiplies the colours),
**flash** and **flashAmount** (0 to 1: the whole figure turns to one colour, as
when it is hit), **cutoff**, **lightWrap**, **paletteRow** and
[**inFocus**](#in-and-out-of-focus).

**By an animator.** With an [animator](animation.md) on the object its states
play the animations: idle, walk and attack follow parameters and conditions as
a model's clips do. The states then say what is shown, and `play` in a script
changes nothing (it warns once).

**In a cutscene.** A [timeline](timelines.md)'s Sprite track plays an animation,
holds a frame, turns the figure or changes its speed.

**In a saved game.** A project save that includes the objects' state brings
every sprite back to the picture it showed, in the middle of a step if need be.

## Light and shadow

A sprite is lit as a surface. A flat board would turn dark all at once when a
lamp passes behind it: **Light wrap** lets light reach round the figure (0: as
a flat board, 1: from every side alike; 0.5 unless you set it). A normal map
gives it relief; a mirrored side turns the relief with it. The emissive map
glows in the dark, and blooms where the look does.

Its **shadow** is its picture's, whole from every side: for each light it
stands as if on a card turned to that light. So the sun from the left throws
the full figure to the right, though the picture itself is turned to the
camera. It lies in the shadows of other things in the same way, without
bands. **Cast shadow** and **Receive shadow** turn each off.

A figure that walks or changes its picture has its shadow drawn again as it
does. One on a **static** object that shows one picture has it drawn once and
kept.

Two things leave sprites out: they throw no contact shadow (the short ones at
high, which are made from the picture the camera sees), and a reflection shows
a sprite only while it is on the screen itself.

## Even pixels

Each texel has the same size, and its edge is one screen pixel wide, however
the figure moves. A small figure far away is an average of its texels and does
not flicker. A sprite's own edge is cut out, never half transparent
(**Cut-off**: how much alpha a pixel needs), so it needs no sorting and a
fence can stand before, behind and between figures.

At low and medium the game draws fewer pixels than the screen has and puts
the picture together over several frames. Sprites keep whole texels there,
show a new picture at once and leave no trail, but are as soft as the world
round them. A game whose look rests on its pixels turns on
[Sharp pixels](debugging.md#ambient-occlusion-render-scale-and-dynamic-resolution)
(Project Settings → Quality → Rendering): every level then draws every pixel,
also on a display scaled to 125 or 150 %.

**A camera that moves slowly** over pixel art makes its columns wider and
narrower in turn. [**Pixels per metre**](scenes-and-cameras.md#cameras-virtual-cameras)
on the camera, set to the sheet's number, moves the picture by whole texels
instead. A figure the camera follows does not step: it stands still in the
picture as it walks.

## In and out of focus

A look can blur what is off its focus ([depth of field](environment.md#depth-of-field)):
the far end of the street melts away, and something close to the camera with
it. The focus can be a distance, or the camera's target wherever that goes.

**Always in focus** keeps a sprite sharp however near or far it stands, so a
row of people in the depth of a scene stays readable in a blurred street. None
of its colours run into the blur round it, and something blurred that stands
before it still lies over it. A script can switch it (`inFocus`).

## A scene in this look

Flat figures in a deep, lit world with a soft far end: what the Sprite starter
sets for it, each a setting of its own to change.

- **The camera** stands far off and sees little: 14 m away, a field of view of
  30°, looking down at 24°. A figure keeps nearly the same size across the
  scene. Its **Occlusion** is *See through*, so a tree or a wall in front of
  the walker thins round it.
- **The focus** follows the camera's target ([Environment → Depth of
  field](environment.md#depth-of-field)); the two people who stand about are
  always in focus. The low and medium levels leave the blur out.
- **Colours** stay as they were drawn with the tone mapping *neutral*; the
  other curves pale them.
- **The light** comes from one side and low, so that every figure throws a
  long shadow; the sky fills the shade with a weak violet. The sun's **Shadow
  normal bias** is 0.05 m: with less, a sun this low draws faint stripes on
  flat ground. A lamp and the windows glow through the look's bloom.
- **The sky** is an evening gradient. A bright daylight sky glows through the
  bloom as well and lays a white veil over what stands before it, a figure in
  the sheet's preview among them.
- **Sharp pixels** is on.
- **The blocks** wear the same pixels as the figures: 16 a metre. A block's
  texture is drawn at eight times that size (a texel is 8 × 8 pixels of the
  image), so that its edges stay sharp close by, with its smaller sizes for far
  away ([what such a texture needs](voxel/materials.md)).
- **Doors and windows** are *Fixed* sprites a few centimetres before the wall,
  the panes shining by the sheet's emissive map.

## What they cost

- **Draws**: sprites are drawn together, all sheets of the same kind of maps
  through one program. 1, 50 and 200 of them take the same number of draws, and
  a new picture builds nothing. What was measured is counts; the time on a graphics card
  has not been measured yet.
- **Memory**: an image without an encoding takes 4 bytes a pixel, so 16 MiB for
  2048 × 2048, and each map as much again. It is held whole: only KTX2
  textures stream. Trim the frames, mirror what can be mirrored, and give a
  normal map only to figures that are seen large. A sheet's images are read
  when the first sprite shows it and stay for 10 seconds after the last.
- **What ships**: a build holds the sheets that objects of its scenes and
  prefabs show, with their images as they were imported. A sheet that only a
  script shows (`setSheet`) needs an [address or a
  label](../concepts/assets.md#labels-and-addresses); Problems says so where one
  is missing.
