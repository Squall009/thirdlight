import { capsuleOfModels, type ModelCapsule } from '@thirdlight/project-model';

/** The capsule a controller added without one starts with: what the models the object draws (its own, its direct children's) bring. */
export function startCapsule(
  assets: readonly { readonly assetId: string }[] | undefined,
  entity: Parameters<typeof capsuleOfModels>[0],
  children: Parameters<typeof capsuleOfModels>[1],
): ModelCapsule | undefined {
  return capsuleOfModels(entity, children, (id) => (assets as readonly { assetId: string; capsule?: ModelCapsule }[] | undefined)?.find((a) => a.assetId === id)?.capsule);
}
