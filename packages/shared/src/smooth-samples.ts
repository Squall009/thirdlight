/**
 * A row of evenly spaced samples smoothed by local cubics (Savitzky–Golay):
 * at each place, the cubic that fits the values up to `half` places away best.
 * A path keeps its turns and its stops where an average would cut them short,
 * and the row's ends are fitted from the one side they have.
 */
export function smoothSamples(values: ArrayLike<number>, half: number): number[] {
  const last = values.length - 1;
  const reach = Math.max(1, Math.floor(half));
  return Array.from({ length: values.length }, (_, i) => {
    const from = Math.max(0, i - reach);
    const to = Math.min(last, i + reach);
    const n = Math.min(3, to - from) + 1;
    // Normal equations of the least-squares fit in the distance from i, solved by elimination; the value there is the constant term.
    const m = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
    for (let k = from; k <= to; k += 1) {
      const x = (k - i) / reach;
      const powers = [1, x, x * x, x * x * x];
      for (let r = 0; r < n; r += 1) {
        for (let c = 0; c < n; c += 1) m[r]![c]! += powers[r]! * powers[c]!;
        m[r]![n]! += powers[r]! * values[k]!;
      }
    }
    for (let c = 0; c < n; c += 1) {
      let pivot = c;
      for (let r = c + 1; r < n; r += 1) if (Math.abs(m[r]![c]!) > Math.abs(m[pivot]![c]!)) pivot = r;
      [m[c], m[pivot]] = [m[pivot]!, m[c]!];
      for (let r = 0; r < n; r += 1) {
        if (r === c) continue;
        const f = m[r]![c]! / m[c]![c]!;
        for (let x = c; x <= n; x += 1) m[r]![x]! -= f * m[c]![x]!;
      }
    }
    return m[0]![n]! / m[0]![0]!;
  });
}
