# Content documents (behaviorTrust to lighting)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content blocks and their fields. Paths with `[]` are list items and `{}` map values.

<a id="content-behaviorTrust"></a>
## behaviorTrust — Script trust

Which script sources the owner acknowledged.

- In every project: yes
- Written by: [`acknowledgeBehaviorTrust`](ops-detail-a-r.md#op-acknowledgeBehaviorTrust), [`revokeBehaviorTrust`](ops-detail-r-w.md#op-revokeBehaviorTrust)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `entries` | list of JSON |  |  | **Entries.** Acknowledged source digests. (required; written by a tool) |

<a id="content-lighting"></a>
## lighting — Baked lighting

Each scene's saved lighting (written by the lighting bake).

- In every project: no
- Written by: [`setLighting`](ops-detail-r-w.md#op-setLighting)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `lighting` | map scene id → JSON: `LightingBake` ([LightingBake](types-f-p.md#type-lighting-bake)) |  |  | **Baked lighting.** Scene → its bake. (written by a tool) |
