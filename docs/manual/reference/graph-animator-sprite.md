# Graph: Animator of a sprite

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Animator of a sprite node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="graph-animator-sprite"></a>
## Animator of a sprite

- Graph kind: `animator-sprite`
- Stored in: the `animator` documents that own it
- Node budget: 66
- Cycles: allowed

Port types:

| Type | Label |
|---|---|
| `transition` | transition |

<a id="graph-animator-sprite--states"></a>
## States

- [Entry](graph-animator.md#node-animator--entry) (`entry`, as in `animator`): Where the layer starts: its wire names the first state.
- [Any State](graph-animator.md#node-animator--any) (`any`, as in `animator`): Its transitions may fire from every state of the layer.
- State (`sprite`): Plays one animation of the object's sprite sheet, from its first picture.

<a id="node-animator-sprite--sprite"></a>
### State (`sprite`)

Plays one animation of the object's sprite sheet, from its first picture.

Inputs:

- `in` (transition): takes several wires

Outputs:

- `out` (transition)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `animation` | Animation | string | `""` | ≤ 128 chars |
| `speed` | Speed | number | `1` | 0 – 10 |
| `name` | Name | string | `""` | ≤ 128 chars |
| `loop` | Loop | boolean | `true` |  |
| `speedParameter` | × parameter | string | `""` | ≤ 64 chars |
