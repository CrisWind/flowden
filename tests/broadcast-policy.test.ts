// Pure-function tests for src/lib/broadcast-policy.ts.
// Run with: node --experimental-strip-types --test tests/broadcast-policy.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldBroadcastHighlightSynced,
  broadcastReasonFor,
} from '../src/lib/broadcast-policy.ts';

test('persisted + URL + blockId → broadcasts', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    persisted: true,
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, true);
});

test('deduped → does NOT broadcast', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    persisted: false,
    deduped: true,
    reason: 'already-persisted',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, false);
});

test('in-flight deduped → does NOT broadcast even with URL + blockId', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    persisted: false,
    deduped: true,
    reason: 'in-flight',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, false);
});

test('ok=true but no persisted flag → does NOT broadcast', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, false);
});

test('persisted but pageUrl empty → does NOT broadcast', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    persisted: true,
    pageUrl: '',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, false);
});

test('persisted but quoteBlockId empty → does NOT broadcast', () => {
  const ok = shouldBroadcastHighlightSynced({
    ok: true,
    persisted: true,
    pageUrl: 'https://notion.so/x',
    quoteBlockId: '',
  });
  assert.equal(ok, false);
});

test('broadcastReasonFor surfaces the right reason for each failure mode', () => {
  assert.equal(
    broadcastReasonFor({ ok: true, persisted: true, pageUrl: 'https://notion.so/x', quoteBlockId: 'b' }),
    'persisted-with-url-and-block',
  );
  assert.equal(
    broadcastReasonFor({ ok: true, persisted: true, pageUrl: '', quoteBlockId: 'b' }),
    'persisted-missing-pageurl',
  );
  assert.equal(
    broadcastReasonFor({ ok: true, persisted: true, pageUrl: 'https://notion.so/x', quoteBlockId: '' }),
    'persisted-missing-blockid',
  );
  assert.equal(
    broadcastReasonFor({ ok: true, deduped: true, reason: 'in-flight' }),
    'deduped',
  );
  assert.equal(
    broadcastReasonFor({ ok: false, error: { kind: 'inpage', message: 'x' } }),
    'failed',
  );
});