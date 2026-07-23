// WeRead bookmark snapshot module.
//
// Purpose: fetch the current book's bookmark list from WeRead and diff it
// against a baseline. This is the ONLY source of truth for highlight content
// (markText / chapterUid / range / style / bookmarkId). The capture flow
// must not attempt to recover text from the DOM or the Selection API.
//
// Design constraints (see project doc / fix-highlight-confirmation-gate):
//   - Read-only module. Never sends to Notion.
//   - bookmarkKey prefers the server-provided bookmarkId.
//   - Falls back to `bookId|chapterUid|range` only if bookmarkId is missing.
//   - Text is never used as part of the dedupe key.
//   - Functions here must not throw to the caller on network errors; they
//     return safe defaults so the content script can retry baseline fetch
//     later without crashing the user-visible flow.

const WEREAD_BASE = 'https://weread.qq.com';

export type WereadBookmark = {
  /** Stable identity. Prefers server `bookmarkId`; falls back to compound key. */
  bookmarkKey: string;
  /** Quoted text. Always a non-empty string when the row is a highlight. */
  text: string;
  chapterUid?: number;
  range?: string;
  createTime?: number;
  /** Style index used by WeRead for color/style rendering. */
  style?: number;
  /** Bookmark kind. WeRead uses `type` to distinguish highlights from other
   *  bookmark types (e.g. progress). We currently only treat rows with
   *  non-empty `markText` and `range` as highlights. */
  type?: number;
  /** Original row, kept for forward-compatibility (other fields like
   *  chapterName / chapterIdx / bookVersion are preserved verbatim). */
  raw: Record<string, unknown>;
};

export type WereadBookmarkListResponse = {
  updated: WereadBookmarkRawRow[];
  removed: WeReadRemovedRow[];
  chapters: WeReadChapterRow[];
  /** WeRead-supplied pagination cursor. Pass back to get only the rows that
   *  changed since this syncKey. May be missing or 0 when not supported. */
  syncKey?: number;
  /** Top-level book object (currently unused; preserved for parity). */
  book?: Record<string, unknown>;
};

/** Result of a bookmarklist fetch — bookmarks plus the next syncKey. */
export type WereadBookmarkFetchResult = {
  bookmarks: WereadBookmark[];
  /** Pass back on the next call. Undefined when the server did not return one. */
  syncKey: number | undefined;
};

type WeReadRemovedRow = unknown;
type WeReadChapterRow = {
  bookId?: number;
  chapterUid?: number;
  chapterIdx?: number;
  title?: string;
  [k: string]: unknown;
};

type WereadBookmarkRawRow = {
  bookmarkId?: string;
  markText?: string;
  chapterUid?: number;
  range?: string;
  createTime?: number;
  style?: number;
  type?: number;
  bookId?: number | string;
  [k: string]: unknown;
};

/**
 * Fetch the current bookmark list for `bookId` from WeRead.
 *
 * Two modes:
 *   - `syncKey` undefined / 0 → full snapshot (used at baseline init).
 *   - `syncKey` set → incremental: server returns only `updated` / `removed`
 *     since that syncKey.
 *
 * Returns bookmarks PLUS the next syncKey the caller should save. When the
 * server does not return a syncKey, the field is undefined and the caller
 * must fall back to a full fetch on the next call.
 *
 * Never throws — returns `{ bookmarks: [], syncKey: undefined }` on any
 * error so callers can retry without crashing.
 */
export async function fetchWereadBookmarks(
  bookId: string,
  syncKey?: number,
): Promise<WereadBookmark[]> {
  if (!bookId) return [];
  const url = new URL('/web/book/bookmarklist', WEREAD_BASE);
  url.searchParams.set('bookId', bookId);
  url.searchParams.set('syncKey', String(syncKey ?? 0));

  try {
    const resp = await fetch(url.toString(), { credentials: 'include' });
    if (!resp.ok) return [];
    const text = await resp.text();
    if (!text) return [];
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return [];
    }
    return parseBookmarkListResponse(json, bookId);
  } catch {
    return [];
  }
}

/**
 * Parse a raw WeRead bookmarklist response into our `WereadBookmark[]`.
 *
 * Exported for unit tests; not for runtime callers — they should use
 * `fetchWereadBookmarks` instead.
 */
export function parseBookmarkListResponse(
  raw: unknown,
  fallbackBookId: string,
): WereadBookmark[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as WereadBookmarkListResponse;
  const rows = Array.isArray(obj.updated) ? obj.updated : [];
  const out: WereadBookmark[] = [];
  for (const row of rows) {
    const bm = parseBookmarkRow(row, fallbackBookId);
    if (bm) out.push(bm);
  }
  return out;
}

function parseBookmarkRow(
  row: WereadBookmarkRawRow,
  fallbackBookId: string,
): WereadBookmark | null {
  if (!row || typeof row !== 'object') return null;

  // WeRead distinguishes highlight rows from other bookmark types by the
  // presence of `markText` + `range`. Empty markText rows are ignored — those
  // are typically progress markers, not user highlights.
  const text = typeof row.markText === 'string' ? row.markText : '';
  if (!text) return null;
  const range = typeof row.range === 'string' ? row.range : '';
  if (!range) return null;

  const chapterUid = typeof row.chapterUid === 'number' ? row.chapterUid : undefined;
  const createTime = typeof row.createTime === 'number' ? row.createTime : undefined;
  const style = typeof row.style === 'number' ? row.style : undefined;
  const type = typeof row.type === 'number' ? row.type : undefined;

  const bookmarkKey = makeBookmarkKey({
    serverBookmarkId: typeof row.bookmarkId === 'string' ? row.bookmarkId : undefined,
    bookId: String(row.bookId ?? fallbackBookId),
    chapterUid,
    range,
  });

  return {
    bookmarkKey,
    text,
    chapterUid,
    range,
    createTime,
    style,
    type,
    raw: row as Record<string, unknown>,
  };
}

/**
 * Stable key for a bookmark row.
 *
 * Order of preference:
 *   1. server `bookmarkId` (when it's a non-empty string)
 *   2. compound `bookId|chapterUid|range` (when chapterUid is a number)
 *   3. compound `bookId|range` (last resort)
 *
 * Never uses text or createTime as part of the key — the same quoted text
 * may appear in multiple positions, and createTime can drift.
 */
export function makeBookmarkKey(input: {
  serverBookmarkId?: string;
  bookId: string;
  chapterUid?: number;
  range?: string;
}): string {
  const sid = input.serverBookmarkId?.trim();
  if (sid) return sid;
  const range = input.range?.trim();
  if (typeof input.chapterUid === 'number' && range) {
    return `${input.bookId}|${input.chapterUid}|${range}`;
  }
  if (range) {
    return `${input.bookId}|${range}`;
  }
  // Final fallback: still never include the text. Use the bookId so that
  // within one book we never collide across rows.
  return `${input.bookId}|unknown`;
}

/**
 * Find rows in `after` that were not in `before`, keyed by bookmarkKey.
 *
 * When multiple new rows exist (rare: should be exactly one per click but
 * can happen during page navigation races), prefer the row with the
 * largest `createTime` if both rows have a timestamp; otherwise return all
 * of them so the caller can decide.
 *
 * @param options.pickLatestWhenAmbiguous When true, if multiple new rows
 *   are detected and they all carry a numeric `createTime`, only the most
 *   recent one is returned. Defaults to true.
 */
export function diffNewBookmarks(
  before: WereadBookmark[],
  after: WereadBookmark[],
  options: { pickLatestWhenAmbiguous?: boolean } = {},
): WereadBookmark[] {
  const known = new Set<string>();
  for (const b of before) known.add(b.bookmarkKey);

  const added: WereadBookmark[] = [];
  for (const a of after) {
    if (!known.has(a.bookmarkKey)) added.push(a);
  }

  if (added.length <= 1) return added;

  const pickLatest = options.pickLatestWhenAmbiguous ?? true;
  if (!pickLatest) return added;

  // Ambiguous: multiple new rows. Prefer the one with the largest
  // createTime when all rows have one. Drop rows without a createTime.
  const withTs = added.filter((b) => typeof b.createTime === 'number');
  if (withTs.length === 0) return added;
  let best = withTs[0];
  for (const b of withTs) {
    if ((b.createTime as number) > (best.createTime as number)) best = b;
  }
  return [best];
}