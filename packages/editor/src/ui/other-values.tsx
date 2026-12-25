/**
 * Several objects in one Inspector: the descriptor fields read the other
 * chosen objects' values of their field from this context (null: one object),
 * so a field whose values differ is drawn as such in every component without
 * a component knowing about the selection.
 *
 * Browser-only (React).
 */
import { createContext, useContext } from 'react';

import type { FieldPath } from '../session/descriptor-fields';
import type { OtherValues } from '../session/selection-fields';

export const OtherValuesContext = createContext<OtherValues | null>(null);

/** What stands in a number box whose values differ (as its placeholder: typing gives every object the number). */
export const DIFFERS = '—';
/** The same in a picker or a text box, where there is room to say it. */
export const DIFFERS_LABEL = '— differs —';
/** A picker's option for it: shown, never picked. */
export const DIFFERS_OPTION = (
  <option value={DIFFERS_LABEL} disabled>
    {DIFFERS_LABEL}
  </option>
);

const NONE: readonly unknown[] = [];

/** Reads the other chosen objects' stored values of a component's fields (undefined: absent there). */
export function useOtherValues(component: string): (path: FieldPath) => readonly unknown[] {
  const others = useContext(OtherValuesContext);
  return (path) => others?.at(component, path) ?? NONE;
}
