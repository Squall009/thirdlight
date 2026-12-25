/**
 * What a scene, a model or the project-wide blocks need of the shipped
 * assets (Godot's dependency lists, Addressables' catalog dependencies).
 *
 * The scan is generic over the documents: every string in them that names a
 * shipped asset is a dependency; one that names a material, a material
 * function, an effect, an animator, a prefab or a sprite sheet brings in what
 * that resource names (ids are unique in one kind only, so a name two kinds
 * share brings in both); a model found brings in its own material map and the
 * textures its images were extracted into. So a component or a
 * resource field added later is covered without a table of fields. A string
 * that only happens to equal an asset id adds that asset: a dependency list
 * may hold more than is needed, never less than the documents name.
 */

/** The resources a scan follows, by id. */
export interface DependencyScanTables {
  /** Every shipped asset id. */
  readonly assets: ReadonlySet<string>;
  /** A model asset's material map (slot → material id) and extracted images (image → texture id). */
  readonly modelMaterials?: ReadonlyMap<string, unknown>;
  /** The resources followed by id, every kind's that has the id: materials (resolved), material functions, effects, animators, prefabs, sprite sheets. */
  readonly resources: ReadonlyMap<string, readonly unknown[]>;
}

/** How deep a scan follows nested values (documents are far shallower). */
const SCAN_DEPTH = 64;

/** Build the tables of one build's resources. */
export function dependencyTables(o: {
  readonly assets: Iterable<{ readonly assetId: string; readonly kind?: string; readonly materials?: unknown; readonly textures?: unknown }>;
  readonly materials?: readonly { readonly materialId: string }[];
  readonly functions?: readonly { readonly graphId: string }[];
  readonly effects?: readonly { readonly effectId: string }[];
  readonly animators?: readonly { readonly controllerId: string }[];
  readonly prefabs?: readonly { readonly prefabId: string }[];
  readonly spriteSheets?: readonly { readonly sheetId: string }[];
}): DependencyScanTables {
  const assets = new Set<string>();
  const modelMaterials = new Map<string, unknown>();
  for (const a of o.assets) {
    assets.add(a.assetId);
    if (a.kind === 'model' && (a.materials !== undefined || a.textures !== undefined)) modelMaterials.set(a.assetId, [a.materials, a.textures]);
  }
  const resources = new Map<string, unknown[]>();
  const add = (id: string, record: unknown): void => {
    const same = resources.get(id);
    if (same === undefined) resources.set(id, [record]);
    else same.push(record);
  };
  for (const m of o.materials ?? []) add(m.materialId, m);
  for (const f of o.functions ?? []) add(f.graphId, f);
  for (const f of o.effects ?? []) add(f.effectId, f);
  for (const c of o.animators ?? []) add(c.controllerId, c);
  for (const p of o.prefabs ?? []) add(p.prefabId, p);
  for (const s of o.spriteSheets ?? []) add(s.sheetId, s);
  return { assets, modelMaterials, resources };
}

/**
 * The shipped asset ids `roots` need, directly or through the resources and
 * model material maps they name (ascending).
 */
export function scanDependencies(tables: DependencyScanTables, roots: readonly unknown[]): string[] {
  const found = new Set<string>();
  const followed = new Set<unknown>();
  const queue: unknown[] = [];
  const follow = (v: unknown): void => {
    if (v === undefined || followed.has(v)) return;
    followed.add(v);
    queue.push(v);
  };
  const visit = (value: unknown, depth: number): void => {
    if (depth > SCAN_DEPTH) return;
    if (typeof value === 'string') {
      if (tables.assets.has(value) && !found.has(value)) {
        found.add(value);
        follow(tables.modelMaterials?.get(value));
      }
      for (const r of tables.resources.get(value) ?? []) follow(r);
      return;
    }
    if (Array.isArray(value)) {
      for (const v of value) visit(v, depth + 1);
      return;
    }
    if (typeof value === 'object' && value !== null) for (const v of Object.values(value)) visit(v, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  while (queue.length > 0) visit(queue.shift(), 0);
  return [...found].sort();
}
