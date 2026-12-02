import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openStore } from '../server/store.js';
import { createProductionLog } from '../server/productionLog.js';
import { createLiveWorkspace } from '../server/liveWorkspace.js';

const at = hm => Date.parse(`2026-12-02T${hm}+08:00`), id = '20261202-Day-SDY1';
const meta = extra => ({ date: '2026-12-02', shift: 'Day', startAt: '2026-12-02T00:00:00.000Z', endAt: '2026-12-02T12:00:00.000Z', cycle: 1, plan: 50, mode: 'NORMAL', ...extra });

test('the production log keeps each model and lot stretch; a restart continues the running one', () => {
  let clock = at('08:00:00'); const db = openStore(':memory:'), log = createProductionLog({ db, now: () => clock });
  const run = (from, to, extra) => { for (let t = at(from); t <= at(to); t += 1000) { clock = t; log.observe('SDY1', id, { waterjet: 0 }, meta(extra)); } };
  run('08:00:00', '08:10:00', { model: 'PENDING' });
  run('08:10:01', '09:00:00', { model: 'D27A', lot: 'L1' });
  run('09:00:01', '09:20:00', { model: 'D74A', lot: 'L2', plan: 60 });
  const again = createProductionLog({ db, now: () => clock });
  for (let t = at('09:20:01'); t <= at('09:30:00'); t += 1000) { clock = t; again.observe('SDY1', id, { waterjet: 0 }, meta({ model: 'D74A', lot: 'L2', plan: 60 })); }
  for (let t = at('09:30:01'); t <= at('09:40:00'); t += 1000) { clock = t; again.observe('SDY1', id, { waterjet: 0 }, meta({ model: 'D74A', lot: 'L3', plan: 60 })); }
  const models = again.shiftLog('SDY1', id).models.map(m => [m.model, m.lot, m.plan, m.from, m.to]);
  assert.deepEqual(models, [['D27A', 'L1', 50, at('08:10:01'), at('09:00:01')], ['D74A', 'L2', 60, at('09:00:01'), at('09:30:01')], ['D74A', 'L3', 60, at('09:30:01'), at('09:40:00')]]);
});

test('a shift from before the model log gets its models from the Pi model.configured events', () => {
  let clock = at('10:00:00'); const db = openStore(':memory:'), log = createProductionLog({ db, now: () => clock });
  for (let t = at('08:00:00'); t <= at('10:00:00'); t += 60000) { clock = t; log.observe('SDY1', id, { waterjet: 1 }, meta({})); }
  const event = (n, model, lot, time) => db.prepare('INSERT INTO machine_events(line,event_id,envelope) VALUES(?,?,?)').run('SDY1', 'e' + n, JSON.stringify({ line_code: 'SDY1', event_id: 'e' + n, event_type: 'model.configured', shift_id: id, occurred_at: new Date(at(time)).toISOString(), payload: { shift_id: id, model, lot_number: lot, target: 40 } }));
  event(1, 'D27A', 'L1', '08:05:00'); event(2, 'D27A', 'L1', '08:06:00'); event(3, 'D74A', 'L2', '09:00:00');
  db.prepare('INSERT INTO machine_events(line,event_id,envelope) VALUES(?,?,?)').run('SDY1', 'other', JSON.stringify({ event_type: 'model.configured', shift_id: 'other', occurred_at: new Date(at('08:30:00')).toISOString(), payload: { model: 'X' } }));
  const models = log.shiftLog('SDY1', id).models.map(m => [m.model, m.lot, m.plan, m.from, m.to]);
  assert.deepEqual(models, [['D27A', 'L1', 40, at('08:05:00'), at('09:00:00')], ['D74A', 'L2', 40, at('09:00:00'), at('10:00:00')]], 'a resent model is one stretch; other shifts are ignored');
});

test('the shift the model log was deployed in gets its earlier models from the Pi events', () => {
  let clock = at('08:00:00'); const db = openStore(':memory:'), log = createProductionLog({ db, now: () => clock });
  const event = (n, model, lot, time) => db.prepare('INSERT INTO machine_events(line,event_id,envelope) VALUES(?,?,?)').run('SDY1', 'e' + n, JSON.stringify({ event_type: 'model.configured', shift_id: id, occurred_at: new Date(at(time)).toISOString(), payload: { model, lot_number: lot, standard_cycle: 1.2 } }));
  event(1, 'D27A', 'L1', '08:05:00'); event(2, 'D74A', 'L2', '09:05:00');
  for (let t = at('10:45:00'); t <= at('11:00:00'); t += 1000) { clock = t; log.observe('SDY1', id, { waterjet: 1 }, meta({ model: 'D74A', lot: 'L2', cycle: 1.1 })); }
  const models = log.shiftLog('SDY1', id).models.map(m => [m.model, m.lot, m.from, m.to]);
  assert.deepEqual(models, [['D27A', 'L1', at('08:05:00'), at('09:05:00')], ['D74A', 'L2', at('09:05:00'), at('11:00:00')]], 'the Pi event and the recorded stretch of the same model are one run');
});

class Broker extends EventEmitter { connected = true; sent = []; subscribe() {} end() {} publish(...args) { this.sent.push(args); args[3]?.(); } message(topic, payload) { this.emit('message', topic, Buffer.from(JSON.stringify(payload)), {}); } }
test('the OEE board gets per-model forming and waterjet counts next to the shift totals', t => {
  const db = openStore(':memory:'), broker = new Broker();
  const workspace = createLiveWorkspace({ db, config: { line: 'SDY1', models: [], people: null, mqttUrl: 'mqtt://pi', productionLine: 'SDY1' }, mqttConnect: () => broker });
  t.after(() => workspace.close()); broker.emit('connect');
  const live = extra => broker.message('smartchecksheet/live', { line_code: 'SDY1', server_ms: Date.now(), shift_id: id, date: '2026-12-02', shift: 'Day', current_mode: 'NORMAL', machine_status: 0, ...extra });
  live({ model: 'D27A', product_count: 30, forming_output: 64, waterjet_output: 62 });
  assert.deepEqual([workspace.snapshot().live.modelForming, workspace.snapshot().live.modelWaterjet], [30, 30], 'first sight: forming starts where waterjet did');
  live({ model: 'D27A', product_count: 35, forming_output: 70, waterjet_output: 67 });
  assert.deepEqual([workspace.snapshot().live.modelForming, workspace.snapshot().live.modelWaterjet, workspace.snapshot().live.forming], [36, 35, 70]);
  live({ model: 'D74A', product_count: 0, forming_output: 71, waterjet_output: 67 });
  live({ model: 'D74A', product_count: 4, forming_output: 76, waterjet_output: 71 });
  assert.deepEqual([workspace.snapshot().live.modelForming, workspace.snapshot().live.modelWaterjet, workspace.snapshot().live.waterjet], [5, 4, 71], 'a new model starts from 0; shift totals carry on');
});

test('the production log says when the shift was started and who sent the shift form', () => {
  let clock = at('08:20:00'); const db = openStore(':memory:'), log = createProductionLog({ db, now: () => clock });
  for (let t = at('08:18:30'); t <= at('08:20:00'); t += 1000) { clock = t; log.observe('SDY1', id, { waterjet: 0 }, meta({})); }
  assert.equal(log.shiftLog('SDY1', id).started, null, 'nothing known yet');
  db.prepare('INSERT INTO commands(id,kind,status,created_at,payload,line) VALUES(?,?,?,?,?,?)').run('c1', 'shift', 'acknowledged', new Date(at('08:17:50')).toISOString(), JSON.stringify({ id: '20261202-Day-SDY1', date: '2026-12-02', shift: 'Day', actor: 'Aina' }), 'SDY1');
  db.prepare('INSERT INTO commands(id,kind,status,created_at,payload,line) VALUES(?,?,?,?,?,?)').run('c0', 'shift', 'rejected', new Date(at('08:17:40')).toISOString(), JSON.stringify({ date: '2026-12-02', shift: 'Day', actor: 'Wrong' }), 'SDY1');
  db.prepare('INSERT INTO machine_events(line,event_id,envelope) VALUES(?,?,?)').run('SDY1', 's1', JSON.stringify({ event_type: 'shift.started', shift_id: id, occurred_at: new Date(at('08:18:05')).toISOString(), payload: {} }));
  assert.deepEqual(log.shiftLog('SDY1', id).started, { at: at('08:18:05'), by: 'Aina' });
});
