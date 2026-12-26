/**
 * Which components move their entity by themselves: a system of the engine poses it every step (a mover's path, a
 * patrol, its own feet, the character controller, a socket it rides, the view it is held in, the network, a falling body, physics,
 * whoever bumps into it, a virtual camera's rig). What hangs below such an entity moves with it, so a page cannot place
 * it on the ground ahead of time (an instance set below one loads whole). A script moving an entity is not listed: its
 * moves are seen where they land.
 *
 * Every component kind a scene may carry is listed here, moving or not, so a new kind is classified when it is
 * added (the table's test fails on a kind it does not name).
 */

/** Each component kind a scene may carry: true when it moves its entity by itself. */
export const SELF_MOVING_COMPONENTS: Readonly<Record<string, boolean>> = Object.freeze({
  transform: false,
  model: false,
  box: false,
  camera: false,
  behavior: false,
  prefab: false,
  collider: false,
  controller: true,
  playerSpawn: false,
  light: false,
  surface: false,
  modelAnimation: false,
  folder: false,
  instances: false,
  materials: false,
  fogVolume: false,
  animator: false,
  mover: true,
  trigger: false,
  switch: false,
  health: false,
  audioSource: false,
  faceMovement: true,
  collectible: false,
  patrol: true,
  hitbox: false,
  climbVolume: false,
  climbable: false,
  ledge: false,
  gravity: true,
  netObject: false,
  netTransform: true,
  materialParams: false,
  effect: false,
  virtualCamera: true,
  cameraPath: false,
  blockLayer: false,
  blockFootprint: false,
  socketAttach: true,
  viewAttach: true,
  behaviorGroup: false,
  cameraRegion: false,
  probeVolume: false,
  terrain: false,
  spline: false,
  architecture: false,
  decal: false,
  vertexPaint: false,
  windZone: false,
  interactor: false,
  voxelWorld: false,
  voxelStructure: false,
  voxelPortal: false,
  waterBody: false,
  fogBody: false,
  parts: false,
  sprite: false,
  physicsBody: true,
  characterBody: true,
  walker: true,
  senses: false,
  sharing: false,
});

/** Whether an entity with these components is moved by one of them. */
export function movesByItself(components: Readonly<Record<string, unknown>> | null | undefined): boolean {
  if (components === null || components === undefined) return false;
  for (const k of Object.keys(components)) if (SELF_MOVING_COMPONENTS[k] === true && components[k] !== undefined) return true;
  return false;
}

/** The kinds of `kinds` the table does not classify (a kind added without saying whether it moves its entity). */
export function unclassifiedComponentKinds(kinds: Iterable<string>): string[] {
  return [...kinds].filter((k) => !Object.prototype.hasOwnProperty.call(SELF_MOVING_COMPONENTS, k));
}
