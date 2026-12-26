/**
 * @thirdlight/effects — the CPU reference semantics of visual
 * effect graphs (graph kind `effect`): compile an effect's system graphs
 * (`compileEffect`, with diagnostics) and simulate it deterministically per
 * seed over typed arrays (`EffectInstance`); the Output maths (flipbook,
 * billboard axes, lights, ribbons) for the renderers.
 *
 * Visual only: never imported by the deterministic runtime simulation.
 */
export { compileEffect, POST_INTEGRATION_BLOCKS, type CompiledNode, type CompileOptions, type EffectDiagnostic, type EffectProgram, type SystemProgram, type TrailSpec, type WireSource } from './program';
export {
  convertValue,
  CRUISE_GRAVITY,
  CRUISE_LEAN_MAX,
  CRUISE_LEAN_RATE,
  CRUISE_REST,
  EFFECT_MOVERS,
  EffectInstance,
  MIN_PARTICLE_LIFETIME,
  SystemState,
  type EffectEvent,
  type EffectInstanceOptions,
  type EffectMesh,
  type EffectMover,
  type SpawnPlan,
  type StepInput,
} from './evaluator';
export { FLOCK_COUNT_BITS, FLOCK_LAYOUT, FLOCK_NEAR_BITS, FLOCK_NEAR_OTHER, FLOCK_PLACE_STEPS, FLOCK_PUSH_MAX, FLOCK_SPEED_MAX, FLOCK_SPEED_STEPS, FLOCK_STEPS, FlockCells, flockCells, type FlockSpec, type FlockView } from './flock';
export { billboardAxes, flipbookFrame, flipbookRect, lightParticles, ribbonOrder } from './output';
export { evalCurve, evalGradient, evalGradientSrgb, hexToLinear, srgbToLinear } from './curves';
export { CURL_OFFSETS, GradientNoise } from './noise';
export { hash32, hashFloat, hashString, Rng } from './rng';
export { IDENTITY_ORIGIN, rotate, toLocalPoint, toLocalVector, toWorldDirection, toWorldPoint, toWorldVector, type EffectOrigin, type Quat, type Vec3, type Vec4 } from './math';
