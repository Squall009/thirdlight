# Graphics settings

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every visual setting a player may change by itself, over the quality level (the preset) they picked. A setting's key is what a settings field's `engine`, the `setSetting` action, `$flow.graphics.settings` and `environment.graphicsMenu.hidden` name, and its values are what they take. The three middle columns are what the engine's own levels give it (—: no level sets it; a project's own settings and levels change them). Picking another preset puts a setting back to that preset's value, except Full screen, Brightness, Frame rate limit, Sharp pixels and Texture memory, which stay as the player set them. How the menu works and how a game uses it: [Graphics settings for players](../features/graphics-settings.md).

<a id="graphics-settings-display"></a>
## Display

| Setting | Key | Values | Low | Medium | High | In the menu when | What it does |
|---|---|---|---|---|---|---|---|
| <a id="graphics-fullscreen"></a>Full screen | `fullscreen` | `off`, `on` | — | — | — | the browser lets the page take the whole screen, or in a desktop build | The game on the whole screen, or in a window. |
| <a id="graphics-brightness"></a>Brightness | `brightness` | `0.7`, `0.8`, `0.9`, `1`, `1.1`, `1.2`, `1.3`, `1.4`, `1.5`; any number from 0.5 to 2 | — | — | — | always | How light the dark parts of the picture are. Black stays black and white stays white. |
| <a id="graphics-render-scale"></a>Resolution scale | `renderScale` | `0.5`, `0.6`, `0.667`, `0.75`, `0.85`, `1`; any number from 0.5 to 1 | 67% | 67% | 100% | pixels are not drawn sharp | How much of the screen's resolution the 3D picture is drawn at. Lower is faster and softer. |
| <a id="graphics-dynamic-resolution"></a>Dynamic resolution | `dynamicResolution` | `off`, `on` | On | On | On | pixels are not drawn sharp | Draws at a lower resolution while the graphics card falls behind, and goes back up when it has room. |
| <a id="graphics-frame-rate-cap"></a>Frame rate limit | `frameRateCap` | `30`, `60`, `120`, `none` (No limit) | 60 | No limit | No limit | always | The most frames drawn each second. A limit keeps the machine cooler and quieter and saves its battery. |
| <a id="graphics-pixel-ratio"></a>Pixel density | `pixelRatio` | `1` (1×), `1.25` (1.25×), `1.5` (1.5×), `2` (2×); any number from 1 to 2 | 1× | 1× | 1× | the display has more than one pixel a CSS pixel | Pixels drawn for each step of a high-density display. More is sharper and much slower. |
| <a id="graphics-antialias"></a>Anti-aliasing | `antialias` | `none` (Off), `fxaa`, `smaa`, `taau` (Temporal) | Temporal | Temporal | Temporal | pixels are not drawn sharp | Smooths jagged edges. Temporal also rebuilds detail when the resolution scale is low; it can blur what moves fast. |
| <a id="graphics-sharp-pixels"></a>Sharp pixels | `sharpPixels` | `off`, `on` | — | — | — | the project draws its pixels sharp | Every pixel drawn as it is, without scaling or smoothing. |
| <a id="graphics-texture-memory"></a>Texture memory | `textureMemory` | `auto` (Automatic), `1` (Low), `2` (Medium), `3` (High), `4` (Highest); any number from 1 to 4 | — | — | — | always | How much of the graphics card's memory textures may take. More keeps distant surfaces sharp; on a card without the memory the game slows down. |

<a id="graphics-settings-light"></a>
## Light and shadows

| Setting | Key | Values | Low | Medium | High | In the menu when | What it does |
|---|---|---|---|---|---|---|---|
| <a id="graphics-shadows"></a>Shadow resolution | `shadows` | `512`, `1024`, `2048`, `4096` | 2048 | 4096 | 4096 | always | The largest map the sun's shadows are drawn into. Higher gives cleaner shadow edges. |
| <a id="graphics-lamp-shadows"></a>Lamp shadows | `lampShadows` | `1024` (Lowest), `2048` (Low), `4096` (Medium), `8192` (High) | Low | Medium | High | always | The room all lamp shadows share. With less, small or distant lamps cast coarse shadows or none. |
| <a id="graphics-contact-shadows"></a>Contact shadows | `contactShadows` | `off`, `on` | Off | On | On | a scene's look has screen effects | Fine shadows in sunlight where things touch: grass on the ground, a railing on a wall. |
| <a id="graphics-ambient-occlusion"></a>Ambient occlusion | `ambientOcclusion` | `off`, `ssao` (Fast), `gtao` (Fine) | Off | Off | Fine | a scene's look has ambient occlusion | Darkens corners and creases that little light reaches. Fine is softer and more exact, and costs about twice as much. |
| <a id="graphics-indirect-light"></a>Bounced light | `indirectLight` | `off`, `on` | Off | On | On | the picture is drawn with WebGPU | Light that bounces off floors and walls, lit again as the sun and the lamps change. |
| <a id="graphics-reflections"></a>Reflections | `reflections` | `off`, `medium`, `high` | Off | Medium | High | the picture is drawn with WebGPU; a scene's look has screen effects | Water, glass and polished surfaces reflect what stands round them. High is sharper and reaches further. |

<a id="graphics-settings-effects"></a>
## Effects

| Setting | Key | Values | Low | Medium | High | In the menu when | What it does |
|---|---|---|---|---|---|---|---|
| <a id="graphics-bloom"></a>Bloom | `bloom` | `off`, `on` | Off | On | On | a scene's look has bloom | Bright lights and sunlit surfaces glow. |
| <a id="graphics-depth-of-field"></a>Depth of field | `depthOfField` | `off`, `on` | Off | Off | On | a scene's look has depth of field | Blurs what the camera is not focused on. |
| <a id="graphics-vignette"></a>Vignette | `vignette` | `off`, `on` | On | On | On | a scene's look has a vignette | Darkens the corners of the picture. |
| <a id="graphics-fog"></a>Fog quality | `fog` | `low`, `medium`, `high` | Low | Medium | High | the game has drifting fog or gas | How finely drifting fog and gas are drawn, with sunbeams from Medium up. The distance fog of a scene costs nothing and stays. |
| <a id="graphics-water"></a>Water quality | `water` | `low`, `medium`, `high` | Low | Medium | High | the game has water | Refraction, sunbeams under water and how wide ripples spread. Low draws water without refraction. |

<a id="graphics-settings-world"></a>
## World

| Setting | Key | Values | Low | Medium | High | In the menu when | What it does |
|---|---|---|---|---|---|---|---|
| <a id="graphics-draw-distance"></a>Detail distance | `drawDistance` | `0.5`, `0.707`, `0.85`, `1`, `1.2`, `1.414`, `1.7`, `2`; any number from 0.25 to 4 | 71% | 100% | 141% | a scene has a voxel world | How far round you the world is drawn in full detail. Further needs more memory and a faster machine. |
| <a id="graphics-distant-detail"></a>Distant detail | `distantDetail` | `8` (Low), `4` (Medium), `3` (High), `2` (Highest); any number from 0.5 to 16 | Low | Medium | High | a scene has a voxel world | How finely the land and buildings on the horizon are drawn. |
| <a id="graphics-surface-textures"></a>Surface textures | `surfaceTextures` | `128` (Eighth), `256` (Quarter), `512` (Half), `1024` (Full) | Half | Half | Full | a scene has a voxel world | How sharp the world's ground and walls are up close. More needs more graphics memory. |
| <a id="graphics-surface-relief"></a>Surface relief | `surfaceRelief` | `0` (Off), `2` (Low), `4` (Medium), `8` (High) | Off | Off | Off | the picture is drawn with WebGPU; a scene has a voxel world | Gives bricks, planks and stones near you real depth instead of a painted one. Asks a lot of the graphics card. |
| <a id="graphics-model-detail"></a>Model detail | `modelDetail` | `0.5`, `0.75`, `1`, `1.5`, `2`; any number from 0.25 to 4 | 100% | 100% | 100% | always | How far away objects and characters keep their finer shapes. |
| <a id="graphics-ground-cover"></a>Grass and ground cover | `groundCover` | `0` (Off), `0.25`, `0.5`, `0.75`, `1`; any number from 0 to 1 | 100% | 100% | 100% | a ground material grows cover | How much of the grass, flowers and small stones on the ground is drawn. |
