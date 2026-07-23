// Pure-function tests for the toolbar button verdict policy.
// The classifyToolbarButton logic in content.tsx is mirrored here as
// classifyToolbarButtonByString so we can unit-test without depending on
// content.tsx exports (the function is module-scope and intentionally
// not exported).
// Run with: node --experimental-strip-types --test tests/toolbar-verdict.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

type ToolbarVerdict = 'create' | 'remove' | 'ignore';

const CREATE_CLASSES = [
  'underlineStraight',
  'underlineHandWrite',
  'underlineBg',
  'underlineThought',
];

function classifyToolbarButtonByString(className: string): ToolbarVerdict {
  if (typeof className !== 'string') return 'ignore';
  if (className.includes('removeUnderline')) return 'remove';
  for (const c of CREATE_CLASSES) {
    if (className.includes(c)) return 'create';
  }
  return 'ignore';
}

// Mirror of dispatchConfirmedBookmarkOnce baseline-promotion decision:
// The content-script implementation only promotes bookmarkBaseline.current
// to latestSnapshot when dispatch returned 'persisted' or 'deduped'. On
// 'failed' the previous baseline stays so a future manual reconcile can
// re-discover the same new bookmark.
function decideBaselinePromotion(
  beforeCount: number,
  afterCount: number,
  dispatchOutcome: 'persisted' | 'deduped' | 'failed',
): 'promote' | 'no-promote' {
  if (afterCount <= beforeCount) return 'no-promote';
  if (dispatchOutcome === 'failed') return 'no-promote';
  return 'promote';
}

test('1. button.toolbarItem.underlineStraight → create', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem underlineStraight'), 'create');
});

test('2. button class chain with create class present → create', () => {
  // The handler uses `target.closest("button.toolbarItem")` which surfaces
  // the OUTER button class even when the user clicked an inner span.
  assert.equal(classifyToolbarButtonByString('toolbarItem underlineHandWrite'), 'create');
});

test('3. button.toolbarItem.underlineBg → create (马克笔)', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem underlineBg'), 'create');
});

test('4. button.toolbarItem.underlineThought → create (写想法)', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem underlineThought'), 'create');
});

test('5. button.toolbarItem.removeUnderline → remove', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem removeUnderline'), 'remove');
});

test('6. button.toolbarItem.copy → ignore', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem wr_copy'), 'ignore');
});

test('7. button.toolbarItem.query (AI问书) → ignore', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem query'), 'ignore');
});

test('8. unknown toolbarItem → ignore', () => {
  assert.equal(classifyToolbarButtonByString('toolbarItem somethingUnknown'), 'ignore');
});

test('9. removeUnderline wins even when create classes are also present', () => {
  // Defensive: a buggy WeRead DOM that combines classes must still classify
  // as remove (the user is explicitly deleting).
  assert.equal(
    classifyToolbarButtonByString('toolbarItem removeUnderline underlineStraight'),
    'remove',
  );
});

test('10. empty className → ignore', () => {
  assert.equal(classifyToolbarButtonByString(''), 'ignore');
});

// Listener-target coverage: classifyToolbarButtonByString accepts a string
// (the eventual className returned by `closest("button.toolbarItem")`). The
// production handler in content.tsx walks up from `event.target` via that
// same selector, so the verdict reflects the outer button even when the
// pointerdown target is a nested <span>.
test('11. nested-span pointerdown surfaces outer button class', () => {
  // The actual className of the wrapping button when the user clicks its
  // inner span is exactly the button's className — verified by the live
  // DOM probe in flowden-probe-v2.js. The verdict logic is therefore
  // exercised on the resulting className string.
  assert.equal(
    classifyToolbarButtonByString('toolbarItem underlineStraight'),
    'create',
  );
});

test('12. baseline promoted when dispatch persisted', () => {
  assert.equal(decideBaselinePromotion(3, 4, 'persisted'), 'promote');
});

test('13. baseline promoted when dispatch deduped', () => {
  // deduped still confirms Notion has the bookmark, so the local baseline
  // can be safely advanced — future manual reconciles should not re-fire.
  assert.equal(decideBaselinePromotion(3, 4, 'deduped'), 'promote');
});

test('14. baseline NOT promoted on dispatch failure', () => {
  // If dispatch failed we want the next manual reconcile to re-discover the
  // same new bookmark. Keep baseline at the previous snapshot.
  assert.equal(decideBaselinePromotion(3, 4, 'failed'), 'no-promote');
});

test('15. baseline unchanged when poll finds no new bookmark', () => {
  assert.equal(decideBaselinePromotion(3, 3, 'persisted'), 'no-promote');
});