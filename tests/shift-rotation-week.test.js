import test from 'node:test';
import assert from 'node:assert/strict';
import { weekStart, rotationDue } from '../shared/shiftRotationWeek.js';

test('the week starts Monday 00:00 Malaysia time', () => {
  // Sunday 2026-11-29 23:30 MYT is still the week that began Monday 23 Nov.
  assert.equal(new Date(weekStart(Date.parse('2026-11-29T15:30:00Z'))).toISOString(), '2026-11-22T16:00:00.000Z');
  // Monday 2026-11-30 00:10 MYT starts a new week.
  assert.equal(new Date(weekStart(Date.parse('2026-11-29T16:10:00Z'))).toISOString(), '2026-11-29T16:00:00.000Z');
});
test('a plan is due when missing or not saved this week', () => {
  const now = Date.parse('2026-12-02T02:00:00Z');
  assert.equal(rotationDue(null, now), true);
  assert.equal(rotationDue({ updatedAt: '2026-11-23T07:37:00Z' }, now), true);
  assert.equal(rotationDue({ updatedAt: '2026-11-30T01:00:00Z' }, now), false);
});
