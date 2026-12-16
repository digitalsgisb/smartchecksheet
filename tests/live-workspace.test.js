import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../server/store.js';
import { createLiveWorkspace } from '../server/liveWorkspace.js';
import { liveConfigs } from '../server/machineConfig.js';
import { shiftSchedule } from '../server/domain.js';

const lines = ['ABB2', 'ABB3', 'ABB7'];
const catalog = { models: [{ name: 'Verified model', cycle: 1, pcsHr: 60, slabWidth: 100, slabLength: 200 }], people: { supervisors: ['Supervisor'], leaders: ['Leader'], operators: ['A', 'B', 'C'], quality: ['Inspector'] } };
class Broker extends EventEmitter {
  connected = true;
  sent = [];
  subscribe(topics) { this.topics = topics; }
  publish(topic, payload, options, callback) { this.sent.push({ topic, payload, options }); callback?.(); }
  end() {}
  message(topic, payload, packet) { this.emit('message', topic, Buffer.from(JSON.stringify(payload)), packet); }
}
function make(db, line) {
  const broker = new Broker();
  const workspace = createLiveWorkspace({ db, config: { line, ...catalog, mqttUrl: 'mqtt://' + line, requireLineCode: true, productionLine: line, ingestToken: 'test-token-' + line }, mqttConnect: () => broker });
  broker.emit('connect');
  return { broker, workspace };
}
function live(line, extras = {}) {
  return { line_code: line, server_ms: Date.now(), shift_id: 'test-shift-' + line, date: '2026-10-23', shift: 'Day', model: 'Verified model', lot_number: 'Lot-' + line, hourly_plan: 60, standard_cycle_time: 1, current_mode: 'NORMAL', machine_status: 0, hourly_output: 3, total_product_count: 30, product_count: 20, hour_slot: '8.00-9.00', ...extras };
}
function event(line, id, type = 'reject.recorded', payload = {}) {
  return { line_code: line, event_id: id, event_type: type, shift_id: 'test-shift-' + line, payload: { ng_quantity: 2, ng_code: 'NG', ...payload } };
}

test('incomplete models are listed; setup needs a real cycle and an entered target', t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const broker = new Broker();
  const models = [{ name: 'KA4 FR', cycle: 6, pcsHr: 0, slabWidth: 0, slabLength: 0 }, { name: 'Name only', cycle: null }];
  const workspace = createLiveWorkspace({ db, config: { line: 'ABB7', models, people: catalog.people, mqttUrl: 'mqtt://pi', productionLine: 'MF' }, mqttConnect: () => broker });
  t.after(() => workspace.close());
  broker.emit('connect'); broker.message('smartchecksheet/live', live('ABB7'));
  assert.deepEqual(workspace.snapshot().models.map(m => m.name), ['KA4 FR', 'Name only']);
  assert.throws(() => workspace.action('setup', { model: 'KA4 FR', lot: 'L', plan: 0 }, 'Operator'), /Enter an hourly target/);
  assert.throws(() => workspace.action('setup', { model: 'Name only', lot: 'L', plan: 10 }, 'Operator'), /standard cycle is missing/);
  assert.equal(broker.sent.length, 0);
  workspace.action('setup', { model: 'KA4 FR', lot: 'L', plan: 12 }, 'Operator');
  const sent = JSON.parse(broker.sent.at(-1).payload);
  assert.equal(sent.standard_cycle, 6); assert.equal(sent.hourly_plan, 12);
});

test('a live line with a Models link takes setup models from the sheet list, not the catalog file', t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const broker = new Broker(); let linked = true;
  const workspace = createLiveWorkspace({ db, config: { line: 'ABB2', ...catalog, mqttUrl: 'mqtt://pi', productionLine: 'ABB2' }, mqttConnect: () => broker, modelsFromSheet: () => linked });
  t.after(() => workspace.close());
  broker.emit('connect'); broker.message('smartchecksheet/live', live('ABB2'));
  assert.equal(workspace.snapshot().modelsFromSheet, true);
  const sheet = [{ name: '0244 AT/MT', cycle: 3, pcsHr: 20 }];
  assert.throws(() => workspace.action('setup', { model: 'Verified model', lot: 'L', plan: 60 }, 'Operator', sheet), /Choose a known model/);
  workspace.action('setup', { model: '0244 AT/MT', lot: 'L', plan: 20 }, 'Operator', sheet);
  const sent = JSON.parse(broker.sent.at(-1).payload);
  assert.equal(sent.model, '0244 AT/MT'); assert.equal(sent.standard_cycle, 3); assert.equal(sent.pcs_hr, 20);
  linked = false; assert.equal(workspace.snapshot().modelsFromSheet, false);
  assert.throws(() => workspace.action('setup', { model: '0244 AT/MT', lot: 'L2', plan: 20 }, 'Operator'), /Choose a known model/);
});

test('editing live shift OT sends an update for the existing shift and preserves counts until confirmed telemetry', t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-02T04:00:00Z'));
  const db = openStore(':memory:'); t.after(() => db.close());
  const { workspace, broker } = make(db, 'ABB2');
  const id = '20261102-Day-ABB2';
  const crew = { supervisor: 'Supervisor', leader: 'Leader', forming_operator: ['A'], waterjet_operator: ['B'], assembly_operator: ['C'], quality_inspector: 'Inspector' };
  const current = { shift_id: id, date: '2026-11-02', overtime: false, ...crew, scheduled_start_at: '2026-11-02T08:00:00+08:00', scheduled_end_at: '2026-11-02T16:15:00+08:00' };
  broker.message('smartchecksheet/live', live('ABB2', current));
  const before = workspace.snapshot();
  const edit = { ...before.shift, forming: ['A'], waterjet: ['B'], assembly: ['C'], quality: 'Inspector', overtime: true, expectedShiftId: id, expectedVersion: before.shift.editVersion || 0 };
  const result = workspace.action('shift-edit', edit, 'Executive');
  assert.equal(result.pending, true);
  assert.equal(broker.sent.at(-1).topic, 'nodered/newshift');
  assert.equal(JSON.parse(broker.sent.at(-1).payload).overtime, true);
  assert.equal(workspace.snapshot().shift.overtime, false);
  assert.equal(workspace.snapshot().live.shiftActual, before.live.shiftActual);
  assert.throws(() => workspace.action('shift-edit', edit, 'Executive'), /waiting for Python/);
  broker.message('smartchecksheet/live', live('ABB2', { ...current, overtime: true, scheduled_end_at: shiftSchedule('2026-11-02', 'Day', true).endAt }));
  assert.equal(workspace.snapshot().shift.overtime, true);
  assert.equal(workspace.snapshot().live.shiftActual, before.live.shiftActual);
  assert.equal(workspace.snapshot().commands.find(c => c.id === result.commandId).status, 'confirmed');
  assert.throws(() => workspace.action('shift-edit', edit, 'Executive'), /changed/);
});

test('all three Python connections isolate telemetry, commands, events, PDFs and restart state', () => {
  const db = openStore(':memory:');
  try {
    const machines = lines.map(line => ({ line, ...make(db, line) }));
    for (const [i, { line, broker, workspace }] of machines.entries()) {
      assert.equal(workspace.snapshot().connected, false);
      broker.message('smartchecksheet/live', live(line, { total_product_count: 100 + i }));
      assert.equal(workspace.snapshot().line, line);
      assert.equal(workspace.snapshot().connected, true);
      assert.equal(workspace.snapshot().live.shiftActual, 100 + i);
      const command = workspace.action('reject', { ng: 2, code: 'NG' }, 'Operator-' + line);
      assert.equal(command.pending, true);
      assert.equal(workspace.snapshot().rejects.length, 0, 'reject only appears after Python confirms');
      assert.equal(broker.sent.length, 1);
      assert.deepEqual(broker.sent[0].options, { qos: 0, retain: false });
      workspace.ingest(event(line, command.commandId));
      assert.equal(workspace.snapshot().rejects[0].actor, 'Operator-' + line);
      assert.equal(workspace.snapshot().commands[0].status, 'confirmed');
      assert.equal(workspace.ingest(event(line, command.commandId)).duplicate, true);
      workspace.ingest(event(line, 'same-id-on-different-lines'));
      assert.equal(workspace.snapshot().rejects.length, 2);
      assert.equal(workspace.snapshot().commands.length, 1);
      assert.throws(() => workspace.ingest(event(lines[(i + 1) % 3], 'wrong-line')), /valid event envelope/);
      const report = workspace.action('report', {}, 'Manager').reportId;
      assert.ok(workspace.report(report));
      for (const other of machines.filter(machine => machine.line !== line)) assert.equal(other.workspace.report(report), undefined);
      broker.message('smartchecksheet/live', live(lines[(i + 1) % 3], { total_product_count: 999 }));
      assert.equal(workspace.snapshot().live.shiftActual, 100 + i);
      const restarted = make(db, line);
      assert.equal(restarted.workspace.snapshot().connected, false);
      assert.equal(restarted.workspace.snapshot().live.shiftActual, 100 + i);
      assert.equal(restarted.workspace.snapshot().rejects.length, 2);
      assert.equal(restarted.broker.sent.length, 0, 'restart must not replay commands');
    }
  } finally { db.close(); }
});

test('retained, stale and wrong-line telemetry cannot enable machine commands', () => {
  const db = openStore(':memory:');
  try {
    const { broker, workspace } = make(db, 'ABB3');
    for (const [payload, packet] of [[live('ABB3'), { retain: true }], [live('ABB3', { server_ms: Date.now() - 60000 })], [live('ABB2')], [live('ABB3', { line_code: undefined })]]) {
      broker.message('smartchecksheet/live', payload, packet);
      assert.equal(workspace.snapshot().connected, false);
      assert.throws(() => workspace.action('setup', { model: 'Verified model', lot: 'L2', plan: 60 }, 'Operator'), /disconnected/);
    }
    broker.message('smartchecksheet/live', live('ABB3'));
    const command = workspace.action('setup', { model: 'Verified model', lot: 'L2', plan: 60 }, 'Operator');
    assert.equal(workspace.snapshot().commands[0].status, 'pending');
    broker.message('smartchecksheet/live', live('ABB3', { lot_number: 'L2' }));
    assert.equal(workspace.snapshot().commands[0].status, 'confirmed');
    assert.equal(command.pending, true);
    broker.message('abb3/status', { line_code: 'ABB3', status: 'OFFLINE' });
    assert.equal(workspace.snapshot().connected, false);
    broker.message('smartchecksheet/live', live('ABB3'));
    broker.emit('close'); broker.emit('connect');
    assert.equal(workspace.snapshot().connected, false, 'reconnect needs a new Python heartbeat');
    assert.equal(broker.sent.length, 1);
  } finally { db.close(); }
});

test('durable hourly events deduplicate MQTT delivery and late records update the correct report', () => {
  const db = openStore(':memory:');
  try {
    const { broker, workspace } = make(db, 'ABB7');
    const early = event('ABB7', 'early-parameter', 'parameter.recorded', { heating: 2, glue_standard: 3, glue_actual: 4 });
    workspace.ingest(early);
    broker.message('smartchecksheet/live', live('ABB7'));
    assert.equal(workspace.snapshot().parameters.length, 1);
    const hourly = { shift_id: 'test-shift-ABB7', line_code: 'ABB7', hour_slot: '8.00-9.00', model: 'Verified model', lot_number: 'Lot-ABB7', plan: 60, actual: 50, rest_time: 0 };
    broker.message('smartchecksheet/hourly', hourly);
    workspace.ingest(event('ABB7', 'hourly-1', 'hourly.finalized', hourly));
    assert.equal(workspace.snapshot().hourly.length, 1);
    const reportId = workspace.action('report', {}, 'Manager').reportId;
    broker.message('smartchecksheet/live', live('ABB7', { shift_id: 'next-shift-ABB7' }));
    workspace.ingest(event('ABB7', 'late-reject'));
    assert.equal(workspace.snapshot().rejects.length, 0);
    const saved = JSON.parse(workspace.report(reportId).snapshot);
    assert.equal(saved.rejects.length, 1);
    assert.equal(saved.rejects[0].id, 'late-reject');
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM machine_events WHERE line=?').get('ABB7').total, 3);
  } finally { db.close(); }
});

test('machine configuration rejects shared brokers and invalid catalogs while preserving legacy ABB2 settings', () => {
  const folder = mkdtempSync(join(tmpdir(), 'machine-config-'));
  try {
    writeFileSync(join(folder, 'catalog.json'), JSON.stringify(catalog));
    const file = join(folder, 'machines.json');
    const entries = lines.map((line, i) => ({ line, mqttUrl: `mqtt://pi${i}:1883`, catalogPath: 'catalog.json' }));
    writeFileSync(file, JSON.stringify(entries));
    const configured = liveConfigs({ MACHINE_CONNECTIONS_PATH: file, ABB3_INGEST_TOKEN: 'ABB3-secret' });
    assert.deepEqual([...configured.keys()], lines);
    assert.equal(configured.get('ABB3').ingestToken, 'ABB3-secret');
    assert.equal(configured.get('ABB7').ingestToken, '');
    entries[1].mqttUrl = entries[0].mqttUrl;
    writeFileSync(file, JSON.stringify(entries));
    assert.throws(() => liveConfigs({ MACHINE_CONNECTIONS_PATH: file }), /separate broker/);
    assert.throws(() => liveConfigs({}), /requires/);
    assert.equal(liveConfigs({ MQTT_URL: 'mqtt://legacy-pi:1883', CATALOG_PATH: join(folder, 'catalog.json'), INGEST_TOKEN: 'old-token' }).get('ABB2').ingestToken, 'old-token');
    const incomplete = { ...catalog, models: [{ name: 'KA4 FR', cycle: 6, pcsHr: 0, slabWidth: 0, slabLength: 0 }, { name: 'Name only' }] };
    writeFileSync(join(folder, 'catalog.json'), JSON.stringify(incomplete));
    assert.equal(liveConfigs({ MQTT_URL: 'mqtt://pi', CATALOG_PATH: join(folder, 'catalog.json') }).get('ABB2').models.length, 2);
    writeFileSync(join(folder, 'catalog.json'), JSON.stringify({ ...catalog, models: [{ name: 'Invalid', cycle: -1 }] }));
    assert.throws(() => liveConfigs({ MQTT_URL: 'mqtt://pi', CATALOG_PATH: join(folder, 'catalog.json') }), /verified models/);
    writeFileSync(join(folder, 'catalog.json'), JSON.stringify({ models: [], people: {} }));
    assert.throws(() => liveConfigs({ MQTT_URL: 'mqtt://legacy-pi:1883', CATALOG_PATH: join(folder, 'catalog.json') }), /verified models/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('durable downtime deduplicates MQTT and a Python shift ending archives final counts once', () => {
  const db = openStore(':memory:');
  try {
    const { broker, workspace } = make(db, 'ABB3');
    broker.message('smartchecksheet/live', live('ABB3'));
    const log = { event_id: 'downtime-session1', shift_id: 'test-shift-ABB3', category: 'Machine', description: 'Sensor blocked', durationMinutes: 2, actionTaken: 'Cleaned sensor' };
    broker.message('abb3/downtime_result', { log });
    workspace.ingest(event('ABB3', log.event_id, 'downtime.recorded', { category: log.category, description: log.description, duration_minutes: 2, action_taken: log.actionTaken }));
    assert.equal(workspace.snapshot().downtime.length, 1);
    assert.equal(workspace.snapshot().downtime[0].action, 'Cleaned sensor');
    workspace.ingest(event('ABB3', 'end-1', 'shift.ended', { shift_total_output: 123, model_total_output: 23 }));
    assert.equal(workspace.snapshot().reports.length, 1);
    const reportId = workspace.snapshot().reports[0].id;
    broker.message('smartchecksheet/live', live('ABB3', { shift_id: 'NO PROD', total_product_count: 0 }));
    broker.message('abb3/shift_form_result', { status: 'ended' });
    assert.equal(workspace.snapshot().reports.length, 1);
    assert.equal(workspace.snapshot().live.shiftActual, 123);
    assert.equal(JSON.parse(workspace.report(reportId).snapshot).live.shiftActual, 123);
    assert.equal(workspace.snapshot().hourly.length, 0, 'only Python finalizes hourly rows');
  } finally { db.close(); }
});

test('live payload carries OEE and machine times, and each shift keeps one OEE row per line', () => {
  const db = openStore(':memory:');
  try {
    const abb3 = make(db, 'ABB3'), abb2 = make(db, 'ABB2');
    const times = { total_machine_time: 14400, total_rest_time: 1800, planned_stop_time: 0, model_change_time: 600, downtime: 1200, real_operating_time: 10800, run_time: 9000, delay_time: 300, loading_time: 120, standard_cycle_time: 2.5, product_count: 60, total_product_count: 60, total_reject: 3, hourly_plan: 24, hourly_output: 18, machine_status: 7 };
    abb3.broker.message('smartchecksheet/live', live('ABB3', times));
    const first = abb3.workspace.snapshot().live;
    assert.equal(first.status, 'Fill shift');
    assert.equal(first.timers.run, 9000); assert.equal(first.timers.delay, 300);
    assert.equal(first.oee.availability, 0.9); assert.equal(first.oee.quality, 1, 'the Pi\'s NG-only total_reject is not used'); assert.equal(first.hourTarget, 24);
    assert.equal(abb3.workspace.snapshot().oeeHistory.length, 1, 'the first payload of a shift is saved at once');
    // Rejects come from the checksheet records: NG + loft pieces, never slab or return roll metres.
    abb3.workspace.ingest(event('ABB3', 'reject-1', 'reject.recorded', { ng_quantity: 2, loft_quantity: 1, slab_quantity: 5 }));
    abb3.broker.message('smartchecksheet/live', live('ABB3', times));
    assert.equal(abb3.workspace.snapshot().live.oee.quality, 0.95); assert.equal(abb3.workspace.snapshot().live.totalReject, 3);
    // Within the minute only the snapshot moves; the shift's final payload is flushed when Python leaves the shift.
    abb3.broker.message('smartchecksheet/live', live('ABB3', { ...times, product_count: 70, total_product_count: 70 }));
    assert.equal(abb3.workspace.snapshot().oeeHistory[0].output, 60);
    abb3.broker.message('smartchecksheet/live', live('ABB3', { shift_id: 'NO PROD', total_product_count: 0, product_count: 0 }));
    const [row] = abb3.workspace.snapshot().oeeHistory;
    assert.equal(row.shiftId, 'test-shift-ABB3'); assert.equal(row.output, 70, 'end-of-shift values, not the reset ones'); assert.equal(row.rejects, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shift_oee').get().n, 1);
    assert.deepEqual(abb2.workspace.snapshot().oeeHistory, [], 'history stays on its own line');
    abb3.workspace.close(); abb2.workspace.close();
  } finally { db.close(); }
});

test('OEE is the running model\'s: a model change starts availability, performance and quality again', t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const { broker, workspace } = make(db, 'ABB7'); t.after(() => workspace.close());
  const times = { total_machine_time: 3600, total_rest_time: 0, planned_stop_time: 0, model_change_time: 0, downtime: 1800, real_operating_time: 1800, standard_cycle_time: 1, product_count: 30, total_product_count: 30 };
  broker.message('smartchecksheet/live', live('ABB7', times));
  workspace.ingest(event('ABB7', 'reject-old', 'reject.recorded', { ng_quantity: 3 }));
  broker.message('smartchecksheet/live', live('ABB7', times));
  assert.equal(workspace.snapshot().live.oee.availability, 0.5); assert.equal(workspace.snapshot().live.oee.quality, 0.9);
  // New model: the Pi's model count and real operating time start at 0; shift timers carry on.
  broker.message('smartchecksheet/live', live('ABB7', { ...times, model: 'Next model', product_count: 0, real_operating_time: 0, model_change_time: 600, total_machine_time: 4200 }));
  broker.message('smartchecksheet/live', live('ABB7', { ...times, model: 'Next model', product_count: 10, total_product_count: 40, real_operating_time: 600, model_change_time: 600, total_machine_time: 4800 }));
  const next = workspace.snapshot().live;
  assert.equal(next.oee.availability, 1, 'downtime of the old model does not count against the new one');
  assert.equal(next.oee.performance, 1); assert.equal(next.oee.quality, 1, 'the old model\'s rejects stay with it');
  assert.equal(next.totalReject, 3, 'the shift total still shows every reject');
  assert.equal(next.modelReject, 0);
});

test('SDY1 waterjet and forming totals reach the live state; older Pi programs leave them empty', t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const { broker, workspace } = make(db, 'ABB7'); t.after(() => workspace.close());
  broker.message('smartchecksheet/live', live('ABB7'));
  assert.equal(workspace.snapshot().live.waterjet, null); assert.equal(workspace.snapshot().live.forming, null);
  assert.equal(workspace.connectionStatus().sheets.supported, false);
  broker.message('smartchecksheet/live', live('ABB7', { waterjet_output: 30, forming_output: 28, google_sheets_url_source: 'default', google_queue_length: 2 }));
  const state = workspace.snapshot().live;
  assert.equal(state.waterjet, 30); assert.equal(state.forming, 28); assert.equal(state.shiftActual, 30);
  assert.deepEqual(workspace.connectionStatus().sheets, { supported: true, source: 'default', queue: 2, result: null });
});

test('the Google Sheets link is published retained to <line>/config and re-sent on every broker connect', async t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const broker = new Broker(), url = 'https://script.google.com/macros/s/AKfycbTESTDEPLOYMENT123/exec';
  const workspace = createLiveWorkspace({ db, config: { line: 'SDY1', ...catalog, mqttUrl: 'mqtt://pi', requireLineCode: true, productionLine: 'SendayanLine1', ingestToken: 't' }, mqttConnect: () => broker, piSettings: () => ({ googleWebAppUrl: url }) });
  t.after(() => workspace.close());
  broker.emit('connect');
  assert.ok(broker.topics.includes('sdy1/config_result'));
  const first = broker.sent.at(-1);
  assert.equal(first.topic, 'sdy1/config'); assert.deepEqual(first.options, { qos: 1, retain: true });
  assert.equal(JSON.parse(first.payload).google_web_app_url, url);
  assert.equal(await workspace.publishSettings({ googleWebAppUrl: '' }), true);
  assert.equal(JSON.parse(broker.sent.at(-1).payload).google_web_app_url, '');
  broker.message('sdy1/config_result', { line_code: 'SDY1', status: 'applied', google_web_app_url_source: 'smartchecksheet', google_web_app_url: url });
  const sheets = workspace.connectionStatus().sheets;
  assert.equal(sheets.result.status, 'applied'); assert.equal(sheets.source, 'smartchecksheet');
  broker.connected = false;
  assert.equal(await workspace.publishSettings({ googleWebAppUrl: url }), false);
});

test('a live line without a catalog file offers the names saved in Names & models', t => {
  const db = openStore(':memory:'); t.after(() => db.close());
  const broker = new Broker();
  let saved = null;
  const workspace = createLiveWorkspace({ db, config: { line: 'SDY1', models: catalog.models, people: null, mqttUrl: 'mqtt://pi', productionLine: 'SDY1' }, mqttConnect: () => broker, savedPeople: () => saved });
  t.after(() => workspace.close());
  assert.deepEqual(workspace.snapshot().people.supervisors, []);
  saved = { supervisors: ['HAIDIR'], leaders: ['SAI ZAW'], forming: ['ZAW HTET', 'AUNG LIN'], waterjet: ['ZAW HTET', 'SAN HTET'], assembly: ['PREM ROKA'], quality: ['NAY'] };
  const people = workspace.snapshot().people;
  assert.deepEqual([people.supervisors, people.forming, people.operators], [['HAIDIR'], ['ZAW HTET', 'AUNG LIN'], ['ZAW HTET', 'AUNG LIN', 'SAN HTET', 'PREM ROKA']]);
});
