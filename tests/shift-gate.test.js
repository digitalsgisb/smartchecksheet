import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftGateMode, shiftSyncMode } from '../src/shiftGate.js';

const request = { id: 'c1', at: 0 };
test('no request shows the plain popup', () => {
  assert.equal(shiftGateMode({ request: null, active: false }), 'idle');
});
test('a sent request waits for the line, not the plain popup', () => {
  assert.equal(shiftGateMode({ request, active: false, command: { id: 'c1', status: 'pending' } }), 'waiting');
  assert.equal(shiftGateMode({ request, active: false }), 'waiting');
});
test('the shift becoming active is success', () => {
  assert.equal(shiftGateMode({ request, active: true, command: { id: 'c1', status: 'confirmed' } }), 'success');
});
test('only a rejected or failed command is a failure', () => {
  for (const status of ['rejected', 'failed']) assert.equal(shiftGateMode({ request, active: false, command: { id: 'c1', status } }), 'failed');
});
test('an unconfirmed command or a timeout keeps loading, since the line can still answer', () => {
  assert.equal(shiftGateMode({ request, active: false, command: { id: 'c1', status: 'unconfirmed' } }), 'slow');
  assert.equal(shiftGateMode({ request, active: false, timedOut: true }), 'slow');
});
test('the status toast: success is a new active shift or a confirmed command, not the shift already running', () => {
  const next = { id: 'c1', at: 0, fromShiftId: 'S1' };
  assert.equal(shiftSyncMode({ request: next, shift: { id: 'S1', status: 'active' } }), 'waiting');
  assert.equal(shiftSyncMode({ request: next, shift: { id: 'S2', status: 'active' } }), 'success');
  assert.equal(shiftSyncMode({ request: next, shift: { id: 'S1', status: 'active' }, command: { status: 'confirmed' } }), 'success');
  assert.equal(shiftSyncMode({ request: next, command: { status: 'scheduled' } }), 'scheduled');
  assert.equal(shiftSyncMode({ request: { ...next, hadPending: true }, pendingShift: { shift: 'Night' } }), 'waiting');
  assert.equal(shiftSyncMode({ request: null }), null);
});
test('a shift scheduled for later ends the wait instead of failing', () => {
  assert.equal(shiftGateMode({ request, active: false, pendingShift: { shift: 'Night' }, timedOut: true }), 'idle');
});
test('success wins over a stale timeout', () => {
  assert.equal(shiftGateMode({ request, active: true, timedOut: true }), 'success');
});
