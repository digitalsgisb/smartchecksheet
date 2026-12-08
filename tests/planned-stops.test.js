import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openStore } from '../server/store.js';
import { createModelChangeTimes } from '../server/modelChangeTimes.js';
import { createManualWorkspace } from '../server/manualWorkspace.js';
import { createLiveWorkspace } from '../server/liveWorkspace.js';
import { createPlannedStops } from '../server/plannedStops.js';
import { createShiftHistory } from '../server/shiftHistory.js';
import { createProductionLog } from '../server/productionLog.js';
import { shiftSchedule } from '../server/domain.js';
import { checkBooking, mergeWindows } from '../shared/plannedStops.js';

const my = (text, date = '2026-12-02') => Date.parse(`${date}T${text}+08:00`);
const active = (date, shift, overtime) => ({ id: `${date}-${shift}`, date, shift, overtime, status: 'active', ...shiftSchedule(date, shift, overtime) });
const crew = { supervisor: 'S', leader: 'L', forming: ['A'], waterjet: ['B'], assembly: ['C'], quality: 'Q' };

test('a booking is checked: inside the shift, still to come, no overlap with rest or another booking, at most five', () => {
  const shift = active('2026-12-02', 'Day', false), rests = [{ from: my('11:30:00'), to: my('12:15:00') }], now = my('08:30:00');
  assert.deepEqual(checkBooking({ start: '09:00', minutes: 30, reason: 'Meeting' }, { shift, rests, now }), { from: my('09:00:00'), to: my('09:30:00'), minutes: 30, reason: 'Meeting' });
  assert.throws(() => checkBooking({ start: '08:15', minutes: 10, reason: 'Meeting' }, { shift, now }), /still to come/);
  assert.throws(() => checkBooking({ start: '16:00', minutes: 30, reason: 'Meeting' }, { shift, now }), /inside the shift/);
  assert.throws(() => checkBooking({ start: '11:00', minutes: 45, reason: 'Meeting' }, { shift, rests, now }), /overlaps rest 11:30/);
  assert.throws(() => checkBooking({ start: '09:15', minutes: 30, reason: 'Meeting' }, { shift, now, bookings: [{ from: my('09:00:00'), to: my('09:30:00') }] }), /planned stop at 09:00/);
  assert.throws(() => checkBooking({ start: '15:00', minutes: 10, reason: 'Meeting' }, { shift, now, bookings: Array(5).fill({ from: 0, to: 1 }) }), /Up to 5/);
  assert.throws(() => checkBooking({ start: '09:00', minutes: 3, reason: 'Meeting' }, { shift, now }), /5 to 240/);
  assert.throws(() => checkBooking({ start: '09:00', minutes: 30, reason: ' ' }, { shift, now }), /reason/);
  const night = active('2026-12-02', 'Night', true);
  assert.equal(checkBooking({ start: '02:00', minutes: 30, reason: '5S' }, { shift: night, now: my('21:00:00') }).from, my('02:00:00', '2026-12-03'), 'after midnight is the next day');
  assert.deepEqual(mergeWindows([[5, 9], { from: 1, to: 3 }, [2, 6], [10, 11]]), [[1, 9], [10, 11]]);
});

function manualLine(t, at) {
  t.mock.timers.enable({ apis: ['Date'], now: my(at) });
  const db = openStore(':memory:'), history = createShiftHistory({ db }); let line;
  const stops = createPlannedStops({ db, history, workspaceFor: () => line, onChange: () => {} });
  line = createManualWorkspace({ db, line: 'LM', bookings: shift => stops.list('LM', shift?.id) });
  line.action('shift', { date: '2026-12-02', shift: 'Day', overtime: false, ...crew }, 'Leader');
  line.action('setup', { model: 'D27A', lot: 'L1', plan: 60, cycle: 1 }, 'Leader');
  const run = (to, step = 5000) => { for (let now = Date.now() + step; now <= my(to); now += step) { t.mock.timers.setTime(now); line.tick(); stops.sweep(); } };
  return { db, line, stops, run };
}

test('a booked stop nobody started still keeps the plan flat, and Shift History says it was not taken', t => {
  const { db, line, stops, run } = manualLine(t, '08:30:00');
  const booked = stops.add('LM', { start: '09:00', minutes: 30, reason: 'Meeting' }, 'Leader');
  assert.equal(line.snapshot().bookings.length, 1);
  assert.throws(() => stops.add('LM', { start: '09:20', minutes: 30, reason: 'Training' }, 'Leader'), /overlaps the planned stop/);
  run('09:45:00');
  assert.equal(line.snapshot().live.plan, 30, 'an hour at 60/h less the 30 booked minutes');
  assert.throws(() => stops.cancel('LM', booked.id, 'Leader'), /has started/);
  const rows = db.prepare("SELECT title, detail FROM shift_log WHERE line='LM' ORDER BY at").all();
  assert.deepEqual(rows.map(r => r.title), ['Planned stop booked', 'Booked planned stop not taken']);
  assert.match(rows[1].detail, /Meeting 09:00 – 09:30 \(30 min\)/);
  assert.equal(stops.list('LM', line.snapshot().shift.id)[0].outcome, 'not taken');
});

test('a booked stop taken with the Planned Stop timer is not counted twice and is not flagged', t => {
  const { db, line, stops, run } = manualLine(t, '08:30:00');
  stops.add('LM', { start: '09:00', minutes: 30, reason: 'Meeting' }, 'Leader');
  run('09:10:00');
  line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Planned Stop', reason: 'Meeting', targetMinutes: 30 }, 'Leader');
  run('09:40:00');
  line.action('timer', { action: 'log', revision: line.snapshot().timer.revision, category: 'Planned Stop', reason: 'Meeting', actionTaken: 'Done', targetMinutes: 30 }, 'Leader');
  run('09:45:00');
  assert.equal(line.snapshot().live.plan, 20, '09:00–09:10 booked without a stop plus the 30-minute stop: 40 minutes off');
  assert.equal(stops.list('LM', line.snapshot().shift.id)[0].outcome, 'taken');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shift_log WHERE title='Booked planned stop not taken'").get().n, 0);
});

test('a booking can be cancelled before it starts', t => {
  const { db, line, stops } = manualLine(t, '08:30:00');
  const b = stops.add('LM', { start: '10:00', minutes: 15, reason: '5S' }, 'Leader');
  stops.cancel('LM', b.id, 'Supervisor');
  assert.throws(() => stops.cancel('LM', b.id, 'Supervisor'), /already cancelled/);
  assert.ok(line.snapshot().bookings[0].cancelledAt);
  stops.add('LM', { start: '10:00', minutes: 15, reason: 'Training' }, 'Leader');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shift_log WHERE title='Planned stop cancelled'").get().n, 1);
});

class Broker extends EventEmitter { connected = true; sent = []; subscribe() {} end() {} publish(...args) { this.sent.push(args); args[3]?.(); } message(topic, payload) { this.emit('message', topic, Buffer.from(JSON.stringify(payload)), {}); } }
test('a live line takes the booked time without a stop off the running plan and off the hour the Pi closes', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('08:50:00') });
  const db = openStore(':memory:'), broker = new Broker(); let windows = [];
  const workspace = createLiveWorkspace({ db, config: { line: 'ABB7', models: [], people: null, mqttUrl: 'mqtt://pi', productionLine: 'MF' }, mqttConnect: () => broker, bookings: () => windows });
  t.after(() => workspace.close()); broker.emit('connect');
  const live = extra => broker.message('smartchecksheet/live', { line_code: 'ABB7', server_ms: Date.now(), shift_id: '20261202-Day-MF', date: '2026-12-02', shift: 'Day', overtime: false, current_mode: 'NORMAL', machine_status: 0, hour_slot: '9.00-10.00', standard_cycle_time: 1, live_plan: 0, model: 'D27A', lot_number: 'L1', scheduled_start_at: '2026-12-02T08:00:00+08:00', scheduled_end_at: '2026-12-02T16:15:00+08:00', ...extra });
  live({}); windows = [{ id: 'b', from: my('09:00:00'), to: my('09:20:00') }];
  for (let now = my('09:00:00'); now <= my('09:30:00'); now += 1000) { t.mock.timers.setTime(now); live({ live_plan: Math.floor((now - my('09:00:00')) / 60000), current_mode: now < my('09:10:00') ? 'NORMAL' : 'PLANNED STOP' }); }
  assert.equal(workspace.snapshot().live.plan, 20, 'the Pi says 30; 09:00–09:10 was booked with no stop, 09:10–09:20 the Pi already took off');
  assert.equal(Math.round(workspace.bookingGapMs(my('09:00:00'), my('09:20:00')) / 60000), 10);
  t.mock.timers.setTime(my('10:00:05'));
  broker.message('smartchecksheet/hourly', { line_code: 'ABB7', shift_id: '20261202-Day-MF', hour_slot: '9.00-10.00', model: 'D27A', lot_number: 'L1', plan: 50, actual: 41, rest_time: 0, finalized_at: '2026-12-02T10:00:00+08:00', standard_cycle_time: 1 });
  const row = workspace.snapshot().hourly.at(-1);
  assert.deepEqual([row.plan, row.piPlan], [40, 50]);
});

test('the production log keeps the plan flat through a booking and lists the bookings', () => {
  let clock = my('09:00:00'); const db = openStore(':memory:'), log = createProductionLog({ db, now: () => clock }), id = 'S1';
  for (let t = my('08:00:00'); t <= my('10:00:00'); t += 1000) { clock = t; log.observe('ABB7', id, { output: 0 }, { date: '2026-12-02', shift: 'Day', startAt: '2026-12-02T00:00:00.000Z', endAt: '2026-12-02T08:15:00.000Z', cycle: 1, mode: t >= my('09:20:00') && t < my('09:40:00') ? 'PLANNED STOP' : 'NORMAL' }); }
  const booked = [{ id: 'b', from: my('09:00:00'), to: my('09:30:00'), reason: 'Meeting', minutes: 30 }, { id: 'c', from: my('11:00:00'), to: my('11:30:00'), cancelledAt: 1 }];
  const result = log.shiftLog('ABB7', id, undefined, () => [], () => booked);
  assert.equal(result.planned.length, 1, 'booking 09:00–09:30 and the stop 09:20–09:40 are one flat stretch'); assert.equal(result.planned[0].from, my('09:00:00'));
  assert.ok(Math.abs(result.planned[0].to - my('09:40:00')) <= 2000);
  assert.deepEqual(result.bookings.map(b => b.id), ['b'], 'a cancelled booking is left out');
});

test('Model Change counts down 15 min on Sendayan and 30 min at Port Klang, whatever the tablet sent, and ends by itself', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('09:00:00') });
  const db = openStore(':memory:'), line = createManualWorkspace({ db, line: 'SDY1' });
  line.action('shift', { date: '2026-12-02', shift: 'Day', overtime: false, ...crew }, 'Leader');
  line.action('setup', { model: 'D27A', lot: 'L1', plan: 60, cycle: 1 }, 'Leader');
  line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Schedule', reason: 'Y1 - Model Change', targetMinutes: 0 }, 'Leader');
  assert.equal(line.snapshot().timer.targetMinutes, 15);
  t.mock.timers.setTime(my('09:15:01')); line.tick();
  assert.equal(line.snapshot().timer.status, 'stopped'); assert.equal(line.snapshot().live.mode, 'NORMAL', 'back to Normal: Delay until a piece comes');
  const broker = new Broker(), abb = createLiveWorkspace({ db, config: { line: 'ABB7', models: [], people: null, mqttUrl: 'mqtt://pi', productionLine: 'MF' }, mqttConnect: () => broker });
  t.after(() => abb.close()); broker.emit('connect');
  broker.message('smartchecksheet/live', { line_code: 'ABB7', server_ms: Date.now(), shift_id: '20261202-Day-MF', date: '2026-12-02', shift: 'Day', overtime: false, current_mode: 'NORMAL', machine_status: 0, hour_slot: '9.00-10.00', standard_cycle_time: 1, live_plan: 0, model: 'D27A', lot_number: 'L1' });
  abb.action('timer', { action: 'start', revision: abb.snapshot().timer.revision, category: 'Schedule', reason: 'Y1 - Model Change', targetMinutes: 5 }, 'Leader');
  const sent = broker.sent.find(([topic]) => topic === 'nodered/downtime_session');
  assert.equal(JSON.parse(sent[1]).data.presetTime, 30);
  abb.action('timer', { action: 'cancel', revision: abb.snapshot().timer.revision }, 'Leader');
});

test('Model change time can be set per line: the next Model Change counts down from it, a running one keeps its time', t => {
  t.mock.timers.enable({ apis: ['Date'], now: my('09:00:00') });
  const db = openStore(':memory:'), times = createModelChangeTimes({ db, lines: () => ['SDY1', 'ABB7'] });
  assert.equal(times.minutesFor('SDY1'), 15, 'standard until saved'); assert.equal(times.minutesFor('ABB7'), 30);
  assert.throws(() => times.save(['SDY1'], 0, 'Exec'), /1 to 240/); assert.throws(() => times.save(['SDY1'], 12.5, 'Exec'), /1 to 240/);
  const line = createManualWorkspace({ db, line: 'SDY1', modelChangeTime: () => times.minutesFor('SDY1') });
  line.action('shift', { date: '2026-12-02', shift: 'Day', overtime: false, ...crew }, 'Leader');
  line.action('setup', { model: 'D27A', lot: 'L1', plan: 60, cycle: 1 }, 'Leader');
  times.save(['SDY1'], 20, 'Exec');
  assert.equal(line.snapshot().modelChangeMinutes, 20, 'the tablet form shows the line time');
  line.action('timer', { action: 'start', revision: line.snapshot().timer.revision, category: 'Schedule', reason: 'Y1 - Model Change', targetMinutes: 0 }, 'Leader');
  assert.equal(line.snapshot().timer.targetMinutes, 20);
  times.save(['SDY1'], 45, 'Exec');
  assert.equal(line.snapshot().timer.targetMinutes, 20, 'the running model change keeps its time');
  assert.equal(times.minutesFor('ABB7'), 30, 'other lines keep their own time');
  const list = { json: body => list.body = body, status() { return list; } };
  for (const role of ['operator', 'executive', 'management']) { times.routes.list({ user: { role } }, list); assert.match(list.body.error, /locked/); }
  times.routes.list({ user: { role: 'developer' } }, list); assert.deepEqual(list.body.lines.map(l => [l.line, l.minutes, l.custom]), [['SDY1', 45, true], ['ABB7', 30, false]]);
  times.routes.save({ user: { role: 'executive', name: 'E', lines: ['SDY1'] }, body: { lines: ['SDY1'], minutes: 10 } }, list); assert.match(list.body.error, /locked/);
});
