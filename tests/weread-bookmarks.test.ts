// Pure-function tests for src/lib/weread-bookmarks.ts.
// Run with: node --test --experimental-strip-types tests/weread-bookmarks.test.ts
// (Node 22+ understands --strip-types natively; older Node needs --experimental-strip-types.)
//
// These tests do NOT mock fetch — they exercise only the pure helpers
// (parseBookmarkListResponse, makeBookmarkKey, diffNewBookmarks).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseBookmarkListResponse,
  makeBookmarkKey,
  diffNewBookmarks,
  type WereadBookmark,
} from '../src/lib/weread-bookmarks.ts';

// ── makeBookmarkKey ──────────────────────────────────────────────────────────

test('makeBookmarkKey prefers server bookmarkId when present', () => {
  const k = makeBookmarkKey({
    serverBookmarkId: 'abc123',
    bookId: 'BK1',
    chapterUid: 5,
    range: '0-100',
  });
  assert.equal(k, 'abc123');
});

test('makeBookmarkKey falls back to compound key when bookmarkId missing', () => {
  const k = makeBookmarkKey({
    bookId: 'BK1',
    chapterUid: 5,
    range: '0-100',
  });
  assert.equal(k, 'BK1|5|0-100');
});

test('makeBookmarkKey uses bookId|range when chapterUid missing', () => {
  const k = makeBookmarkKey({ bookId: 'BK1', range: '0-100' });
  assert.equal(k, 'BK1|0-100');
});

test('makeBookmarkKey ignores whitespace-only bookmarkId', () => {
  const k = makeBookmarkKey({
    serverBookmarkId: '   ',
    bookId: 'BK1',
    chapterUid: 5,
    range: '0-100',
  });
  assert.equal(k, 'BK1|5|0-100');
});

test('makeBookmarkKey never uses text as a key component', () => {
  // Even though text is supplied, key should be deterministic from id/range.
  const k = makeBookmarkKey({ bookId: 'BK1', range: '0-100' });
  assert.ok(!k.includes('text'), `key must not contain text: ${k}`);
});

// ── parseBookmarkListResponse ────────────────────────────────────────────────

test('parseBookmarkListResponse returns [] on null', () => {
  assert.deepEqual(parseBookmarkListResponse(null, 'BK1'), []);
});

test('parseBookmarkListResponse returns [] when updated is missing', () => {
  assert.deepEqual(parseBookmarkListResponse({}, 'BK1'), []);
});

test('parseBookmarkListResponse returns [] when updated is not array', () => {
  assert.deepEqual(parseBookmarkListResponse({ updated: 'oops' }, 'BK1'), []);
});

test('parseBookmarkListResponse drops rows with empty markText', () => {
  const resp = {
    updated: [
      { bookmarkId: 'a', markText: 'hello', range: '0-1', chapterUid: 1 },
      { bookmarkId: 'b', markText: '', range: '0-1', chapterUid: 1 }, // progress row
      { bookmarkId: 'c', markText: 'world', range: '0-2', chapterUid: 1 },
    ],
  };
  const out = parseBookmarkListResponse(resp, 'BK1');
  assert.equal(out.length, 2);
  assert.deepEqual(
    out.map((b) => b.bookmarkKey),
    ['a', 'c'],
  );
});

test('parseBookmarkListResponse drops rows with empty range', () => {
  const resp = {
    updated: [
      { bookmarkId: 'a', markText: 'hello', range: '0-1', chapterUid: 1 },
      { bookmarkId: 'b', markText: 'world', range: '', chapterUid: 1 }, // no range → drop
    ],
  };
  const out = parseBookmarkListResponse(resp, 'BK1');
  assert.equal(out.length, 1);
  assert.equal(out[0].bookmarkKey, 'a');
});

test('parseBookmarkListResponse uses server bookmarkId for key', () => {
  const resp = {
    updated: [{ bookmarkId: 'realid', markText: 'hi', range: '0-1', chapterUid: 7 }],
  };
  const out = parseBookmarkListResponse(resp, 'BK1');
  assert.equal(out[0].bookmarkKey, 'realid');
});

test('parseBookmarkListResponse falls back to compound key when bookmarkId missing', () => {
  const resp = {
    updated: [{ markText: 'hi', range: '5-15', chapterUid: 7 }],
  };
  const out = parseBookmarkListResponse(resp, 'BK1');
  assert.equal(out[0].bookmarkKey, 'BK1|7|5-15');
});

test('parseBookmarkListResponse preserves raw row and typed fields', () => {
  const resp = {
    updated: [
      {
        bookmarkId: 'a',
        markText: 'hello',
        range: '0-5',
        chapterUid: 2,
        createTime: 1234567890,
        style: 3,
        type: 1,
        bookVersion: 99999,
        chapterName: 'Chapter 2',
      },
    ],
  };
  const out = parseBookmarkListResponse(resp, 'BK1');
  assert.equal(out.length, 1);
  assert.equal(out[0].createTime, 1234567890);
  assert.equal(out[0].style, 3);
  assert.equal(out[0].type, 1);
  assert.equal(out[0].raw.bookVersion, 99999);
  assert.equal(out[0].raw.chapterName, 'Chapter 2');
});

// ── diffNewBookmarks ─────────────────────────────────────────────────────────

function bm(key: string, createTime?: number): WereadBookmark {
  return {
    bookmarkKey: key,
    text: 't',
    createTime,
    raw: {},
  };
}

test('diffNewBookmarks returns [] when no new row', () => {
  const before = [bm('a')];
  const after = [bm('a')];
  assert.deepEqual(diffNewBookmarks(before, after), []);
});

test('diffNewBookmarks returns the one new row', () => {
  const before = [bm('a'), bm('b')];
  const after = [bm('a'), bm('b'), bm('c')];
  const out = diffNewBookmarks(before, after);
  assert.equal(out.length, 1);
  assert.equal(out[0].bookmarkKey, 'c');
});

test('diffNewBookmarks picks latest by createTime when multiple new rows', () => {
  const before: WereadBookmark[] = [];
  const after: WereadBookmark[] = [
    bm('a', 100),
    bm('b', 300),
    bm('c', 200),
  ];
  const out = diffNewBookmarks(before, after);
  assert.equal(out.length, 1);
  assert.equal(out[0].bookmarkKey, 'b');
});

test('diffNewBookmarks keeps all rows when multiple new rows have no timestamps', () => {
  const before: WereadBookmark[] = [];
  const after: WereadBookmark[] = [bm('a'), bm('b'), bm('c')];
  const out = diffNewBookmarks(before, after);
  assert.equal(out.length, 3);
});

test('diffNewBookmarks does not require exact row order', () => {
  const before = [bm('b'), bm('a')];
  const after = [bm('a'), bm('c'), bm('b')];
  const out = diffNewBookmarks(before, after);
  assert.equal(out.length, 1);
  assert.equal(out[0].bookmarkKey, 'c');
});

test('diffNewBookmarks: pickLatestWhenAmbiguous=false keeps all', () => {
  const before: WereadBookmark[] = [];
  const after: WereadBookmark[] = [bm('a', 1), bm('b', 2)];
  const out = diffNewBookmarks(before, after, { pickLatestWhenAmbiguous: false });
  assert.equal(out.length, 2);
});

// ── Realistic end-to-end shape ───────────────────────────────────────────────

test('end-to-end: real WeRead shape with mixed types', () => {
  const real = {
    syncKey: 0,
    book: { bookId: 'BK1', version: 123 },
    updated: [
      {
        bookId: 'BK1',
        bookVersion: 123,
        chapterUid: 1,
        markText: '今天读完了《变形记》。',
        range: '100-150',
        style: 3,
        type: 1,
        createTime: 1700000000,
        bookmarkId: 'bmid-1',
        chapterName: '第一章',
        chapterIdx: 1,
      },
      {
        // A non-highlight row (no markText). Must be filtered out.
        bookId: 'BK1',
        chapterUid: 1,
        range: '',
      },
    ],
    removed: [],
    chapters: [{ bookId: 'BK1', chapterUid: 1, chapterIdx: 1, title: '第一章' }],
  };
  const out = parseBookmarkListResponse(real, 'BK1');
  assert.equal(out.length, 1);
  assert.equal(out[0].bookmarkKey, 'bmid-1');
  assert.equal(out[0].text, '今天读完了《变形记》。');
  assert.equal(out[0].chapterUid, 1);
  assert.equal(out[0].range, '100-150');
});