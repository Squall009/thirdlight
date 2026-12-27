/**
 * What is dropped into the Scene view rests on the surface it is dropped on,
 * whichever point of it its origin is (a character's is its middle).
 */
import { waitFor } from '../wait-for';

/** The longest wait for the models of an object just placed (ms). */
const MODELS_MS = 20_000;

/** What is read of the Scene view. */
export interface RiseView {
  worldBoxOf(id: string): { readonly min: readonly number[] } | null;
  readonly framing: { awaitsModels(id: string): boolean };
}

/** How far an object just placed must rise for the lowest point of what it draws to be at the height `y` (null: it draws nothing). */
export async function riseTo(view: () => RiseView | null, id: string, y: number): Promise<number | null> {
  await waitFor(() => view()?.worldBoxOf(id) ?? null);
  // The models of its parts arrive one by one, and the first of them (a figure's rifle) would answer for the figure.
  await waitFor(() => (view()?.framing.awaitsModels(id) === true ? null : true), MODELS_MS);
  const box = view()?.worldBoxOf(id) ?? null;
  return box === null ? null : y - box.min[1]!;
}
