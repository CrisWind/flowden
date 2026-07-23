// Pure-function tests for src/lib/side-panel-policy.ts.
// Run with: node --experimental-strip-types --test tests/side-panel-policy.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideFramePhase,
  INITIAL_FRAME_STATE,
  shouldKeepLastUrl,
  shouldPreloadOnHighlightSynced,
} from '../src/lib/side-panel-policy.ts';

// ─── decideFramePhase tests ─────────────────────────────────────────────

test('initial empty → initial-empty phase', () => {
  const decision = decideFramePhase(INITIAL_FRAME_STATE);
  assert.equal(decision.phase, 'initial-empty');
  assert.equal(decision.showEmptyOverlay, true);
  assert.equal(decision.showLoadingOverlay, false);
  assert.equal(decision.showIframe, true);
});

test('first valid URL → ready phase with iframe visible', () => {
  const state = {
    ...INITIAL_FRAME_STATE,
    status: 'ready' as const,
    initialized: true,
    visibleUrl: 'https://notion.so/first',
  };
  const decision = decideFramePhase(state);
  assert.equal(decision.phase, 'ready');
  assert.equal(decision.showIframe, true);
  assert.equal(decision.showLoadingOverlay, false);
  assert.equal(decision.showEmptyOverlay, false);
  assert.equal(decision.showRefreshFailedOverlay, false);
});

test('refresh-preloading phase still shows iframe', () => {
  const state = {
    ...INITIAL_FRAME_STATE,
    status: 'ready' as const,
    initialized: true,
    visibleUrl: 'https://notion.so/old',
    preloading: true,
  };
  const decision = decideFramePhase(state);
  assert.equal(decision.phase, 'refresh-preloading');
  assert.equal(decision.showIframe, true);
});

test('refresh-failed overlay coexists with iframe', () => {
  const state = {
    ...INITIAL_FRAME_STATE,
    status: 'ready' as const,
    initialized: true,
    visibleUrl: 'https://notion.so/old',
    refreshFailed: true,
  };
  const decision = decideFramePhase(state);
  assert.equal(decision.phase, 'refresh-failed');
  assert.equal(decision.showIframe, true);
  assert.equal(decision.showRefreshFailedOverlay, true);
});

// ─── shouldPreloadOnHighlightSynced tests ──────────────────────────────

test('ready + new anchor → triggers preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: true,
    phase: 'ready',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
    persisted: true,
  });
  assert.equal(ok, true);
});

test('no visibleUrl → no preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: false,
    phase: 'ready',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
    persisted: true,
  });
  assert.equal(ok, false);
});

test('deduped → no preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: true,
    phase: 'ready',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
    persisted: true,
    deduped: true,
  });
  assert.equal(ok, false);
});

test('not persisted → no preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: true,
    phase: 'ready',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: 'block-1',
  });
  assert.equal(ok, false);
});

test('invalid pageUrl → no preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: true,
    phase: 'ready',
    pageUrl: '',
    quoteBlockId: 'block-1',
    persisted: true,
  });
  assert.equal(ok, false);
});

test('invalid quoteBlockId → no preload', () => {
  const ok = shouldPreloadOnHighlightSynced({
    hasVisibleUrl: true,
    phase: 'ready',
    pageUrl: 'https://notion.so/x',
    quoteBlockId: '',
    persisted: true,
  });
  assert.equal(ok, false);
});

// ─── shouldKeepLastUrl tests ────────────────────────────────────────────

test('currentNotionUrl present → kept as visible URL', () => {
  assert.equal(
    shouldKeepLastUrl('https://notion.so/last', ''),
    'https://notion.so/last',
  );
});

test('currentNotionUrl missing → fallback used, last-known preserved', () => {
  assert.equal(shouldKeepLastUrl(undefined, 'https://notion.so/last'), 'https://notion.so/last');
  assert.equal(shouldKeepLastUrl('', 'https://notion.so/last'), 'https://notion.so/last');
});

test('storage value must be a string', () => {
  assert.equal(shouldKeepLastUrl(123 as never, 'fallback'), 'fallback');
  assert.equal(shouldKeepLastUrl(null as never, 'fallback'), 'fallback');
  assert.equal(shouldKeepLastUrl({} as never, 'fallback'), 'fallback');
});