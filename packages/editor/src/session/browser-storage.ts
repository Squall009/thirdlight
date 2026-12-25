/**
 * This browser's storage, or none: a private window's policy can refuse it,
 * and what would be kept there then lasts for the page.
 */
export function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
