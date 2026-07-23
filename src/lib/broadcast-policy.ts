// Pure decision helpers for background broadcast gating.
// These exist so the broadcast policy can be unit-tested without depending
// on chrome.runtime / chrome.storage which are only available in the service
// worker context.

export type BroadcastReason =
  | 'persisted-with-url-and-block'
  | 'persisted-missing-pageurl'
  | 'persisted-missing-blockid'
  | 'deduped'
  | 'failed';

export interface HighlightSyncResultLike {
  ok: true;
  persisted?: boolean;
  pageUrl?: string;
  quoteBlockId?: string;
}

/**
 * Decide whether HIGHLIGHT_SYNCED should be broadcast after a sync attempt.
 *
 * Constraints (see root-cause report §4):
 * - Only true when persisted === true
 * - AND pageUrl is a non-empty string
 * - AND quoteBlockId is a non-empty string
 *
 * Deduped responses (in-flight or already-persisted) must NOT broadcast.
 * Failed responses must NOT broadcast.
 */
export function shouldBroadcastHighlightSynced(
  result: HighlightSyncResultLike | { ok: false; error: unknown }
): result is HighlightSyncResultLike & { persisted: true; pageUrl: string; quoteBlockId: string } {
  if (!result.ok) return false;
  const ok = result as HighlightSyncResultLike;
  if (ok.persisted !== true) return false;
  if (typeof ok.pageUrl !== 'string' || ok.pageUrl.length === 0) return false;
  if (typeof ok.quoteBlockId !== 'string' || ok.quoteBlockId.length === 0) return false;
  return true;
}

export function broadcastReasonFor(
  result: HighlightSyncResultLike | { ok: false; error: unknown }
): BroadcastReason {
  if (!result.ok) return 'failed';
  const ok = result as HighlightSyncResultLike;
  if (ok.persisted === true) {
    if (typeof ok.pageUrl !== 'string' || ok.pageUrl.length === 0) return 'persisted-missing-pageurl';
    if (typeof ok.quoteBlockId !== 'string' || ok.quoteBlockId.length === 0) return 'persisted-missing-blockid';
    return 'persisted-with-url-and-block';
  }
  return 'deduped';
}
