/** What this process may hold in memory: what its thread pools are sized by. */
import { totalmem } from 'node:os';

/**
 * The host's memory, or less where a control group caps this process (a
 * memory-capped service or test run: several backends under one cap must not
 * each size their pools for the whole host).
 */
export function processMemory(): number {
  const capped = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  return capped > 0 ? Math.min(totalmem(), capped) : totalmem();
}
