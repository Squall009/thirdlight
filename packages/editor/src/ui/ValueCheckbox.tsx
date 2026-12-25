/**
 * A checkbox over the value of one or several objects: while their values
 * differ it shows the browser's dash, and a click turns every one on.
 *
 * Browser-only (React).
 */
import { useLayoutEffect, useRef, type JSX } from 'react';

export function ValueCheckbox(p: { label?: string; checked: boolean; differs?: boolean; disabled?: boolean; className?: string; title?: string; onChange: (on: boolean) => void }): JSX.Element {
  const box = useRef<HTMLInputElement>(null);
  const differs = p.differs === true;
  // The dash is not an attribute, and the browser takes it off on a click: put back with every draw.
  const dash = (): void => {
    if (box.current !== null) box.current.indeterminate = differs;
  };
  useLayoutEffect(dash);
  return (
    <input
      ref={box}
      type="checkbox"
      className={p.className}
      title={p.title}
      aria-label={p.label}
      disabled={p.disabled}
      checked={p.checked && !differs}
      onChange={(e) => {
        p.onChange(e.target.checked);
        // A refused edit draws nothing again.
        dash();
      }}
    />
  );
}
