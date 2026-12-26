/** Poll `get` each animation frame, for `ms` at most, until it yields a value (a change arriving over the socket). */
export function waitFor<T>(get: () => T | null, ms = 2000): Promise<T | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = (): void => {
      const v = get();
      if (v !== null || performance.now() - started > ms) resolve(v);
      else requestAnimationFrame(tick);
    };
    tick();
  });
}
