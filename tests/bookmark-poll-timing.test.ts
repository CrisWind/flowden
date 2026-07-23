// Pure-function tests for the bookmark poll absolute-time scheduler.
// Run with: node --experimental-strip-types --test tests/bookmark-poll-timing.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAbsoluteSchedule,
  DEFAULT_POLL_DELAYS_MS,
} from '../src/lib/bookmark-poll-coordinator.ts';

const OFFSETS = DEFAULT_POLL_DELAYS_MS;

function makeClock(startedAt: number) {
  let t = startedAt;
  return {
    now: () => t,
    advance: (ms: number) => { t += ms; },
  };
}

test('1. absolute offsets fire at 350/550/850/1300/2000ms (not 350/900/1750/...)', () => {
  const startedAt = 1000;
  const clock = makeClock(startedAt);
  const hits: number[] = [];
  let next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  while (next !== null) {
    hits.push(next.absoluteAt - startedAt);
    clock.advance(next.absoluteAt - clock.now() + 1);
    next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  }
  assert.deepEqual(hits, [350, 550, 850, 1300, 2000]);
});

test('2. returns null when schedule exhausted', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  clock.advance(2500);
  assert.equal(computeAbsoluteSchedule(startedAt, OFFSETS, clock.now), null);
});

test('3. before first offset returns index 0', () => {
  const startedAt = 5000;
  const clock = makeClock(startedAt);
  const next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  assert.deepEqual(next, { index: 0, absoluteAt: 5350 });
});

test('4. exactly at offset returns next slot', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  clock.advance(350);
  const next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  assert.deepEqual(next, { index: 1, absoluteAt: 550 });
});

test('5. past last offset returns null', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  clock.advance(2000);
  assert.equal(computeAbsoluteSchedule(startedAt, OFFSETS, clock.now), null);
});

// Test 6: schedule anchored to caller-supplied startedAt, not module load.
test('6. schedule is anchored to caller-supplied startedAt (page open 30s)', () => {
  const openedAt = 30_000; // page open 30s ago
  const clock = makeClock(openedAt);
  // First fetch should fire AT startedAt + 350ms, not at module load + 350ms.
  // The user clicks AFTER the page has been idle for 30s.
  const next = computeAbsoluteSchedule(openedAt, OFFSETS, clock.now);
  assert.deepEqual(next, { index: 0, absoluteAt: openedAt + 350 });
});

// Test 7: requesting the final slot reports "firing around" 2000ms even
// when the slot is right at the boundary.
test('7. final absoluteAt lands at 2000ms from caller anchored', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  const absoluteHits: number[] = [];
  let next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  while (next !== null) {
    absoluteHits.push(next.absoluteAt - startedAt);
    clock.advance(next.absoluteAt - clock.now() + 1);
    next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  }
  assert.deepEqual(absoluteHits, [350, 550, 850, 1300, 2000]);
  assert.equal(absoluteHits[absoluteHits.length - 1], 2000);
});

// Test 8: when now() is past the last offset, schedule is exhausted.
test('8. past all offsets → null (signals cycle end / onCycleEnd fires)', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  clock.advance(2001);
  const next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  assert.equal(next, null);
});

// Test 9: makes sure no drift between absolute slot and clock.now at boundary.
test('9. exactly at 2000ms → null (no extra tick fired)', () => {
  const startedAt = 0;
  const clock = makeClock(startedAt);
  clock.advance(2000);
  assert.equal(computeAbsoluteSchedule(startedAt, OFFSETS, clock.now), null);
});

// Test 10: a 30s gap before the first click does not pull first slot earlier.
test('10. first slot is +350 from caller anchor, not from t=0 of page lifetime', () => {
  const startedAt = 30_000;
  const clock = makeClock(startedAt);
  const next = computeAbsoluteSchedule(startedAt, OFFSETS, clock.now);
  assert.equal(next && next.absoluteAt - startedAt, 350);
});
