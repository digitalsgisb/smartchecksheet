import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openStore } from '../server/store.js';
import { createManualWorkspace } from '../server/manualWorkspace.js';
import { createLiveWorkspace } from '../server/liveWorkspace.js';
import { createRestTimes } from '../server/restTimes.js';
import { createShiftHistory } from '../server/shiftHistory.js';
import { shiftSchedule } from '../server/domain.js';
import { cleanRestTable, defaultRests, restWindows, restScheduleId, timerElapsedSeconds } from '../shared/restSchedule.js';

const my = (text, date = '2026-12-02') => Date.parse(`${date}T${text}+08:00`);
const shiftOf = (date, shift, overtime) => ({ id: `${date}-${shift}`, date, shift, overtime, ...shiftSchedule(date, shift, overtime) });
const crew = { supervisor: 'S', leader: 'L', forming: ['A'], waterjet: ['B'], assembly: ['C'], quality: 'Q' };

test('default rest times: Port Klang at 11:30 and 19:00; Sendayan as finalised 2026-12-08 (SDY1 = FC line 1, SDY2 = FC line 2)', () => {
  const at = (line, shift, overtime) => restWindows(shiftOf('2026-12-02', shift, overtime), defaultRests(line)).map(w => [w.from, w.to]);
  const w = (...rows) => rows.map(([a, b, d]) => [my(`${a}:00`, d), my(`${b}:00`, d)]), next = '2026-12-03';
  for (const line of ['ABB2', 'ABB3', 'ABB7']) {
    assert.deepEqual(at(line, 'Day', false), w(['11:30', '12:15']));
    assert.deepEqual(at(line, 'Night', false), w(['19:00', '19:45']));
    assert.deepEqual(at(line, 'Day', true), w(['12:00', '12:45'], ['16:15', '16:30']));
  }
  assert.deepEqual(at('SDY1', 'Day', false), w(['12:00', '12:45']));
  assert.deepEqual(at('SDY2', 'Day', false), w(['11:30', '12:15']));
  assert.deepEqual(at('SDY1', 'Day', true), w(['12:00', '12:45'], ['16:15', '16:30']));
  assert.deepEqual(at('SDY2', 'Day', true), w(['11:30', '12:15'], ['16:15', '16:30']));
  for (const line of ['SDY1', 'SDY2']) assert.deepEqual(at(line, 'Night', false), w(['20:00', '20:45']));
  for (const line of ['ABB2', 'SDY1', 'SDY2']) assert.deepEqual(at(line, 'Night', true), w(['00:00', '00:30', next], ['04:00', '04:30', next]), 'after midnight is the next calendar day');
  for (const line of ['ABB2', 'SDY1', 'SDY2']) assert.equal(defaultRests(line).friday, null);
});

test('an edited table is checked: time format, inside the shift, no overlap, at most three', () => {
  const ok = defaultRests('ABB2');
  assert.throws(() => cleanRestTable({ ...ok, day: [['11:30', '11:15']] }), /must end after/);
  assert.throws(() => cleanRestTable({ ...ok, day: [['16:00', '16:30']] }), /outside the shift/);
  assert.throws(() => cleanRestTable({ ...ok, day: [['11:30', '12:15'], ['12:00', '12:30']] }), /overlap/);
  assert.throws(() => cleanRestTable({ ...ok, day: [['9:00', '9:15']] }), /times like 11:30/);
  assert.throws(() => cleanRestTable({ ...ok, day: [['09:00', '09:10'], ['10:00', '10:10'], ['11:00', '11:10'], ['12:00', '12:10']] }), /up to 3/);
  assert.deepEqual(cleanRestTable({ ...ok, nightOt: [['04:00', '04:30'], ['00:00', '00:30']] }).nightOt, [['00:00', '00:30'], ['04:00', '04:30']], 'sorted by time in the shift');
  assert.deepEqual(cleanRestTable({ ...ok, night: [] }).night, [], 'a shift may have no rest');
});

test('a manual line rests by the clock: plan stays flat, a running planned stop pauses and goes on after', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('11:00:00') });
  const db = openStore(':memory:'), line = createManualWorkspace({ db, line: 'LM', restWindows: () => [{ from: my('11:30:00'), to: my('12:15:00') }] });
  line.action('shift', { date: '2026-12-02', shift: 'Day', overtime: false, ...crew }, 'Leader');
  line.action('setup', { model: 'D27A', lot: 'L1', plan: 60, cycle: 1 }, 'Leader');
  assert.throws(() => line.action('mode', { mode: 'REST' }, 'Leader'), /fixed rest times/);
  line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Planned Stop', reason: 'Meeting', targetMinutes: 0 }, 'Leader');
  t.mock.timers.setTime(my('11:30:00')); line.tick();
  let s = line.snapshot();
  assert.equal(s.live.mode, 'REST'); assert.ok(s.timer.pausedAt, 'the planned stop timer is paused');
  assert.deepEqual(s.rests, [{ from: my('11:30:00'), to: my('12:15:00') }]);
  t.mock.timers.setTime(my('12:00:00')); line.tick();
  assert.equal(Math.round(timerElapsedSeconds(line.snapshot().timer, Date.now()) / 60), 30, 'paused time does not count');
  t.mock.timers.setTime(my('12:15:00')); line.tick();
  s = line.snapshot(); assert.equal(s.live.mode, 'PLANNED STOP', 'back to the mode before rest'); assert.equal(s.timer.pausedAt, null);
  t.mock.timers.setTime(my('12:30:00'));
  line.action('timer', { action: 'stop', revision: line.snapshot().timer.revision }, 'Leader');
  line.action('timer', { action: 'log', revision: line.snapshot().timer.revision, category: 'Planned Stop', reason: 'Meeting', actionTaken: 'Done', targetMinutes: 0 }, 'Leader');
  const row = line.snapshot().downtime.at(-1);
  assert.equal(row.duration, 45, '11:00 to 12:30 less the 45-minute rest'); assert.match(row.remarks, /Paused 45 min for rest/);
});

test('during rest a new timer cannot start, and a timer stopped in rest goes back to Normal after it', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('11:20:00') });
  const db = openStore(':memory:'), line = createManualWorkspace({ db, line: 'LM', restWindows: () => [{ from: my('11:30:00'), to: my('12:15:00') }] });
  line.action('shift', { date: '2026-12-02', shift: 'Day', overtime: false, ...crew }, 'Leader');
  line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Machine', reason: 'Jam', targetMinutes: 0 }, 'Leader');
  t.mock.timers.setTime(my('11:40:00')); line.tick();
  line.action('timer', { action: 'stop', revision: line.snapshot().timer.revision }, 'Leader');
  assert.equal(line.snapshot().live.mode, 'REST', 'stopping the timer does not end rest');
  assert.equal(Math.round(line.snapshot().timer.elapsedSeconds / 60), 10);
  line.action('timer', { action: 'cancel', revision: line.snapshot().timer.revision }, 'Leader');
  assert.throws(() => line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Machine', reason: 'Jam', targetMinutes: 0 }, 'Leader'), /after rest/);
  t.mock.timers.setTime(my('12:15:00')); line.tick();
  assert.equal(line.snapshot().live.mode, 'NORMAL');
});

class Broker extends EventEmitter {
  connected = true; sent = [];
  subscribe() {} end() {}
  publish(topic, payload, options, callback) { this.sent.push({ topic, payload: JSON.parse(payload), options }); callback?.(); }
  message(topic, payload) { this.emit('message', topic, Buffer.from(JSON.stringify(payload)), {}); }
}
test('a live line sends the running shift rests to its Pi until the Pi reports the same schedule', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('10:00:00') });
  const db = openStore(':memory:'), broker = new Broker(); let windows = [{ from: my('11:30:00'), to: my('12:15:00') }];
  const workspace = createLiveWorkspace({ db, config: { line: 'ABB7', models: [], people: null, mqttUrl: 'mqtt://pi', productionLine: 'MF' }, mqttConnect: () => broker, restWindows: () => windows });
  t.after(() => workspace.close()); broker.emit('connect');
  const live = extra => ({ line_code: 'ABB7', server_ms: Date.now(), shift_id: '20261202-Day-MF', date: '2026-12-02', shift: 'Day', overtime: false, current_mode: 'NORMAL', machine_status: 0, scheduled_start_at: '2026-12-02T08:00:00+08:00', scheduled_end_at: '2026-12-02T16:15:00+08:00', ...extra });
  broker.message('smartchecksheet/live', live());
  const rest = broker.sent.filter(m => m.topic === 'checksheet/rest_schedule');
  assert.equal(rest.length, 1);
  assert.deepEqual(rest[0].payload, { line_code: 'ABB7', shift_id: '20261202-Day-MF', schedule_id: restScheduleId('20261202-Day-MF', windows), windows: [{ start_ms: my('11:30:00'), end_ms: my('12:15:00') }] });
  broker.message('smartchecksheet/live', live()); assert.equal(broker.sent.length, 1, 'not again within 20 s');
  t.mock.timers.setTime(my('10:01:00'));
  broker.message('smartchecksheet/live', live({ rest_schedule_id: rest[0].payload.schedule_id })); assert.equal(broker.sent.length, 1, 'the Pi has it');
  windows = [{ from: my('12:00:00'), to: my('12:45:00') }]; workspace.restsChanged();
  broker.message('smartchecksheet/live', live({ rest_schedule_id: rest[0].payload.schedule_id }));
  assert.equal(broker.sent.at(-1).payload.windows[0].start_ms, my('12:00:00'), 'an edit reaches the running shift');
  assert.deepEqual(workspace.snapshot().rests, windows);
  assert.throws(() => workspace.action('mode', { mode: 'REST' }, 'Operator'), /fixed rest times/);
});

test('rest times are saved per line, logged in Shift History, and a rest already started counts as the shift rest', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('11:40:00') });
  const db = openStore(':memory:'), history = createShiftHistory({ db }), changed = [];
  const shift = { ...shiftOf('2026-12-02', 'Day', false), status: 'active' };
  const rest = createRestTimes({ db, lines: () => ['ABB2', 'SDY1'], history, currentShift: () => shift, onChange: line => changed.push(line) });
  const table = { ...defaultRests('ABB2'), day: [['12:00', '12:30']] };
  rest.save(['ABB2', 'SDY1'], table, 'Exec');
  assert.deepEqual(changed, ['ABB2', 'SDY1']);
  assert.deepEqual(rest.table('SDY1').day, [['12:00', '12:30']]);
  assert.deepEqual(rest.restWindowsFor('ABB2', shift), [{ from: my('11:30:00'), to: my('12:15:00') }], 'the 11:30 rest already started keeps going to 12:15');
  t.mock.timers.setTime(my('12:16:00'));
  assert.deepEqual(rest.restWindowsFor('ABB2', shift), [{ from: my('11:30:00'), to: my('12:15:00') }], 'the moved rest is not given a second time');
  const reopened = createRestTimes({ db, lines: () => ['ABB2', 'SDY1'], history, currentShift: () => shift });
  assert.deepEqual(reopened.restWindowsFor('ABB2', shift), [{ from: my('11:30:00'), to: my('12:15:00') }], 'a server restart keeps it');
  assert.deepEqual(rest.restWindowsFor('ABB2', { ...shiftOf('2026-12-03', 'Day', false), status: 'active' }).map(w => w.from), [my('12:00:00', '2026-12-03')], 'the next shift uses the new times');
  const logged = db.prepare("SELECT title, detail, actor, shift_id FROM shift_log WHERE line='ABB2'").get();
  assert.equal(logged.title, 'Rest times changed'); assert.equal(logged.actor, 'Exec'); assert.equal(logged.shift_id, shift.id); assert.match(logged.detail, /Day: 12:00 – 12:30/);
  const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const denied = res(); rest.routes.save({ user: { role: 'supervisor', lines: ['ABB2'] }, body: { lines: ['ABB2'], table } }, denied); assert.equal(denied.code, 403);
  // Locked 2026-12-08: only a developer sees or saves them.
  for (const role of ['executive', 'management']) { const locked = res(); rest.routes.save({ user: { role, lines: ['ABB2'] }, body: { lines: ['ABB2'], table } }, locked); assert.equal(locked.code, 403); assert.match(locked.body.error, /locked/i); }
  const bad = res(); rest.routes.save({ user: { role: 'developer', lines: [] }, body: { lines: ['ABB2'], table: { ...table, day: [['16:00', '16:30']] } } }, bad); assert.equal(bad.code, 400);
  for (const role of ['executive', 'management']) { const hidden = res(); rest.routes.list({ user: { role, lines: ['ABB2'] } }, hidden); assert.equal(hidden.code, 403); }
  const dev = res(); rest.routes.list({ user: { role: 'developer', lines: [] } }, dev); const abb2 = dev.body.lines.find(l => l.line === 'ABB2'); assert.deepEqual([abb2.custom, abb2.updatedBy], [true, 'Exec']); assert.equal(dev.body.canEdit, true);
});

test('an edit during the shift: rests taken stay and count; only later new rests are added (SDY1, 7 Dec 2026)', t => {
  const night = (time, date = '2026-12-07') => my(time, date);
  t.mock.timers.enable({ apis: ['Date'], now: night('17:00:00') });
  const db = openStore(':memory:'), shift = { ...shiftOf('2026-12-07', 'Night', false), status: 'active' };
  const rest = createRestTimes({ db, lines: () => ['SDY1'], currentShift: () => shift });
  rest.save(['SDY1'], { ...defaultRests('SDY1'), night: [['19:00', '19:45']] }, 'Developer'); // the table on 7 Dec
  t.mock.timers.setTime(night('19:13:00'));
  rest.save(['SDY1'], { ...defaultRests('SDY1'), night: [['20:00', '20:45']] }, 'Exec');
  assert.deepEqual(rest.restWindowsFor('SDY1', shift), [{ from: night('19:00:00'), to: night('19:45:00') }], 'moved during the 19:00 rest: one rest, not two');
  t.mock.timers.setTime(night('20:10:00'));
  assert.deepEqual(rest.restWindowsFor('SDY1', shift), [{ from: night('19:00:00'), to: night('19:45:00') }]);
  // A second rest added after the first was taken is still given.
  rest.save(['SDY1'], { ...defaultRests('SDY1'), night: [['18:00', '18:30'], ['22:00', '22:15']] }, 'Developer');
  assert.deepEqual(rest.restWindowsFor('SDY1', shift), [{ from: night('19:00:00'), to: night('19:45:00') }, { from: night('22:00:00'), to: night('22:15:00') }]);
  // Edited before any rest of the shift: the new times apply as they are.
  const fresh = { ...shiftOf('2026-12-08', 'Night', false), status: 'active' };
  t.mock.timers.setTime(night('17:00:00', '2026-12-08'));
  const other = createRestTimes({ db: openStore(':memory:'), lines: () => ['SDY1'], currentShift: () => fresh });
  other.save(['SDY1'], { ...defaultRests('SDY1'), night: [['20:00', '20:45']] }, 'Developer');
  assert.deepEqual(other.restWindowsFor('SDY1', fresh), [{ from: night('20:00:00', '2026-12-08'), to: night('20:45:00', '2026-12-08') }]);
});

test('Friday can have its own rest times; other days and an unset Friday use the normal table', () => {
  const table = cleanRestTable({ ...defaultRests('ABB2'), friday: { ...defaultRests('ABB2'), day: [['12:15', '14:15']], friday: undefined } });
  const at = (date, shift, overtime = false, t = table) => restWindows(shiftOf(date, shift, overtime), t).map(w => [w.from, w.to]);
  assert.deepEqual(at('2026-12-04', 'Day'), [[my('12:15:00', '2026-12-04'), my('14:15:00', '2026-12-04')]], '4 Dec 2026 is a Friday');
  assert.deepEqual(at('2026-12-04', 'Night'), [[my('19:00:00', '2026-12-04'), my('19:45:00', '2026-12-04')]], 'Friday night keeps the Friday table\'s night rest');
  assert.deepEqual(at('2026-12-03', 'Day'), [[my('11:30:00', '2026-12-03'), my('12:15:00', '2026-12-03')]], 'Thursday uses the normal times');
  assert.deepEqual(at('2026-12-04', 'Day', false, defaultRests('ABB2')), [[my('11:30:00', '2026-12-04'), my('12:15:00', '2026-12-04')]], 'no Friday table: normal times');
  assert.equal(cleanRestTable(defaultRests('ABB2')).friday, null);
  assert.throws(() => cleanRestTable({ ...defaultRests('ABB2'), friday: { ...defaultRests('ABB2'), day: [['16:00', '16:30']] } }), /^Error: Friday Day: rest 16:00 – 16:30 is outside/);
});
