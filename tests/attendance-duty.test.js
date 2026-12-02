import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttendanceBridge, dutyNow, countAttendance } from '../server/attendance.js';

const at = time => Date.parse(`2026-12-02T${time}:00+08:00`);
const rotation = { dayTeam: 'D', nightTeam: 'C', dayOt: true, nightOt: true };

test('rotation decides who is due now; the other team is off shift, not absent', () => {
  assert.equal(dutyNow({ team: 'D' }, rotation, at('11:23')).duty, 'on');
  assert.equal(dutyNow({ team: 'C' }, rotation, at('11:23')).duty, 'off');
  assert.equal(dutyNow({ team: 'C' }, rotation, at('19:45')).duty, 'on'); // 30 min before 20:00
  assert.equal(dutyNow({ team: 'C' }, rotation, at('03:00')).duty, 'on'); // overnight from yesterday
  assert.equal(dutyNow({ team: 'D' }, rotation, at('20:29')).duty, 'on'); // grace
  assert.equal(dutyNow({ team: 'D' }, rotation, at('20:31')).duty, 'off');
  assert.equal(dutyNow({ team: 'D' }, rotation, at('11:23')).hours, 'Day shift 08:00–20:00');
});
test('no OT plan uses the widest hours; normal hours and unset teams use the Attendance schedule', () => {
  const noOt = { ...rotation, dayOt: null, nightOt: false };
  assert.equal(dutyNow({ team: 'D' }, noOt, at('19:00')).duty, 'on');
  assert.equal(dutyNow({ team: 'C' }, noOt, at('01:30')).duty, 'off');
  const schedule = { name: 'Normal', start: '07:45', end: '17:40' };
  assert.equal(dutyNow({ team: 'N', schedule }, rotation, at('11:00')).duty, 'on');
  assert.equal(dutyNow({ team: 'N', schedule }, rotation, at('22:00')).duty, 'off');
  assert.equal(dutyNow({ team: '' }, rotation, at('11:00')).duty, 'unknown');
  assert.equal(dutyNow({ team: 'C', checksheetShift: { state: 'active' } }, rotation, at('11:00')).duty, 'on');
});
test('absent counts only people due now; unknown hours still count as absent', () => {
  const summary = countAttendance({ employees: [{ status: 'IN', duty: 'off' }, { status: 'OUT', duty: 'on' }, { status: 'OUT', duty: 'off' }, { status: 'OUT', duty: 'unknown' }] });
  assert.deepEqual([summary.absent, summary.offShift], [2, 1]);
});
test('without a chosen group, the page opens on the sidebar line, not All lines', async () => {
  const groups = [{ id: 'fc1', label: 'FC Line 1', lines: ['FC'], accountLines: ['ABB2'] }, { id: 'mf', label: 'Mini Forming', lines: ['MF'], accountLines: ['ABB7'] }];
  const fetcher = async () => ({ ok: true, json: async () => ({ connection_scope: 'integration', employees: [{ id: '1', name: 'A', department: 'PRODUCTION', line: 'MF', active: 1, status: 'OUT', team: 'A' }] }) });
  const bridge = createAttendanceBridge({ url: 'http://x', token: 't', groups }, fetcher);
  let body; await bridge({ user: { role: 'developer', lines: ['ABB2', 'ABB7'] }, line: 'ABB7', query: {}, params: {} }, { json: value => { body = value; } });
  assert.equal(body.group.id, 'mf');
  assert.equal(body.groups[0].id, 'all');
  assert.deepEqual([body.absent, body.offShift], [1, 0]);
});
