/**
 * Which scene a start at a place names: Play loads the start scenes and that
 * one. The place's own scene, unless it is a start scene, which is in anyway:
 * then the one being worked in, so what stands around the place is there.
 *
 * Pure.
 */
export function sceneOfPlace(place: string | undefined, active: string | undefined, startScenes: readonly string[]): string | undefined {
  return place !== undefined && !startScenes.includes(place) ? place : active;
}
