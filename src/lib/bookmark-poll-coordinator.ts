// Per-book bookmark poll timing helpers.
//
// This module currently exports only the absolute-offset scheduler used by
// the content script. The coordinator / single-flight API surface was removed
// because it was never wired into the production content-script flow. The
// syncKey incremental path is supported by fetchWereadBookmarks(bookId,
// syncKey?) in weread-bookmarks.ts but NOT yet enabled by callers (who
// always pass undefined / 0 today).

export const DEFAULT_POLL_DELAYS_MS: readonly number[] = [350, 550, 850, 1300, 2000];

/**
 * Pure scheduler: given a list of absolute offsets (ms from t=0) and a
 * `now()` provider, return the next absolute timestamp at which the next
 * poll should run. Used by both the content script and tests.
 *
 * Returns null when the schedule is exhausted.
 */
export function computeAbsoluteSchedule(
  startedAt: number,
  offsetsMs: readonly number[],
  now: () => number,
): { index: number; absoluteAt: number } | null {
  for (let i = 0; i < offsetsMs.length; i++) {
    const absoluteAt = startedAt + offsetsMs[i];
    if (now() < absoluteAt) return { index: i, absoluteAt };
  }
  return null;
}