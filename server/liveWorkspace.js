import { randomUUID } from 'node:crypto';
import mqtt from 'mqtt';
import { digest } from './store.js';
import { freshHenkaten, seedState } from './seed.js';
import { finiteNumber, requireText, requireOvertime, slotNow, emptyTimer, shiftSchedule, requireNoOverlap } from './domain.js';
import { oeeFromLive, timersFromLive, machineStatusNames } from '../shared/oee.js';
import { applyHenkatenEdit } from './henkatenLog.js';
import { restAt, restScheduleId } from '../shared/restSchedule.js';
import { trackBookingGap, bookingCut, overlapMs } from '../shared/plannedStops.js';
import { plannedModes } from './productionLog.js';
import { withModelChangeTarget, modelChangeMinutes } from '../shared/downtimeCodes.js';

// Each machine owns its MQTT client, telemetry clock, records and command queue.
// modelsFromSheet: true when this line has a Models Apps Script link; setup then takes the model list fetched by the route.
// piSettings: settings saved in the app for this line's Pi (Google Sheets link), re-sent retained on every broker connect.
export function createLiveWorkspace({ db, config, onChange = () => {}, mqttConnect = mqtt.connect, modelsFromSheet = () => false, piSettings = () => null, savedPeople = () => null, history = null, henkaten = null, production = null, restWindows = null, bookings = () => [], modelChangeTime = null }) {
  const { line } = config;
  // Shift History: what the server saw happen to the shift, in plain words.
  const note = (title, detail = '', actor = '', shiftId = state.shift?.id) => { try { history?.log(line, { shiftId, title, detail, actor }); } catch (error) { console.error('Shift history:', error.message); } };
  const shiftText = p => [p.shift, p.overtime === true ? 'WITH OT' : p.overtime === false ? 'NO OT' : '', p.workingTime || ''].filter(Boolean).join(' · ');
  // Names saved in Names & models win over the catalog file; the form's operator list is all three operator roles.
  const roster = () => { const own = savedPeople(); return own ? { ...own, operators: [...new Set([...own.forming, ...own.waterjet, ...own.assembly])] } : config.people; };
  let models = config.models;
  const mode = 'live';
  let state = JSON.parse(db.prepare('SELECT value FROM state WHERE line=?').get(line)?.value || JSON.stringify({ ...seedState(false), line }));
  let broker = null, mqttConnected = false, lastTelemetry = 0, lastReceivedTelemetry = 0;
  // What the Pi reports about its Google Sheets link: supported only once its telemetry carries google_sheets_url_source.
  let sheets = { supported: false, source: null, queue: null, result: null };
  const configTopic = line.toLowerCase() + '/config';
  function publishSettings(settings) {
    if (!broker?.connected) return Promise.resolve(false);
    // Retained so a Pi that restarts or reconnects later still receives it. Applying the same value twice is harmless.
    return new Promise(resolve => broker.publish(configTopic, JSON.stringify({ google_web_app_url: settings.googleWebAppUrl || '', request_id: randomUUID() }), { qos: 1, retain: true }, error => resolve(!error)));
  }
  // Last live payload of the running shift, saved to shift_oee at most once a minute and once more when the shift changes
  // (Python resets its timers at shift end, so the final row comes from the cached payload, not the next one).
  // oeeLast keeps the OEE worked out with it ({ p, k, rejects }): at a shift change the records are already the new shift's.
  let oeeLast = null, oeeSavedAt = 0;
  const broadcast = () => onChange(line);
  // OEE is the running model's: a model change starts a new book (the Pi's product_count and real operating time start again),
  // so the shift timers less where they stood when the model started, and the model's own rejects. Rejects are the checksheet's
  // NG + loft pieces, the count the checksheet and production log show (the Pi's total_reject is NG only).
  const rejectPieces = rows => rows.reduce((sum, r) => sum + (Number(r.ng) || 0) + (Number(r.loft) || 0), 0);
  function modelOee(p) {
    const shiftRejects = (state.rejects || []).filter(r => r.shiftId === p.shift_id), base = state.modelBase?.shiftId === p.shift_id && state.modelBase.timers || null;
    const less = (key, field) => Math.max(0, (Number(p[key]) || 0) - (base ? Number(base[field]) || 0 : 0));
    const modelRejects = base ? shiftRejects.filter(r => Date.parse(r.createdAt) > base.at) : shiftRejects;
    const k = oeeFromLive({ ...p, total_machine_time: less('total_machine_time', 'machine'), total_rest_time: less('total_rest_time', 'rest'), planned_stop_time: less('planned_stop_time', 'plannedStop'), model_change_time: less('model_change_time', 'modelChange'), downtime: less('downtime', 'downtime'), total_reject: rejectPieces(modelRejects) });
    return { k, rejects: rejectPieces(shiftRejects), modelRejects: rejectPieces(modelRejects) };
  }
  function saveOee(force) {
    if (!oeeLast || !force && Date.now() - oeeSavedAt < 60000) return;
    const { p, k, rejects } = oeeLast; oeeSavedAt = Date.now();
    db.prepare('INSERT INTO shift_oee VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(line,shift_id) DO UPDATE SET updated_at=excluded.updated_at, model=excluded.model, oee=excluded.oee, availability=excluded.availability, performance=excluded.performance, quality=excluded.quality, product_count=excluded.product_count, total_product_count=excluded.total_product_count, total_reject=excluded.total_reject, timers=excluded.timers')
      .run(line, p.shift_id, new Date().toISOString(), p.model || null, k.oee, k.availability, k.performance, k.quality, Number(p.product_count) || 0, Number(p.total_product_count) || 0, rejects, JSON.stringify(timersFromLive(p)));
  }
  function trackOee(p, figures) {
    const running = p.shift_id && p.shift_id !== 'NO PROD';
    if (oeeLast && oeeLast.p.shift_id !== p.shift_id) { saveOee(true); oeeLast = null; }
    if (running) { oeeLast = { p, ...figures }; saveOee(false); }
  }
  const telemetryFresh = () => mqttConnected && Date.now() - lastTelemetry < 8000;
  // Fixed rest times: the running shift's windows go to the Pi on checksheet/rest_schedule and the Pi rests by its own clock.
  // Setting a schedule twice is harmless, so unlike commands it is re-sent whenever the Pi reports a different one (at most every 20 s).
  let restSentAt = 0, restSentId = null;
  const changeMinutes = () => modelChangeTime ? modelChangeTime() : modelChangeMinutes(line);
  const currentRests = () => restWindows && state.shift?.status === 'active' ? restWindows(state.shift) : [];
  // Planned stops booked in advance: the Pi does not know them, so the server keeps the plan flat through them. Booked time
  // the line spent outside a planned state (state.bookingGaps) comes off the Pi's plan for that part of the hour.
  const currentBookings = () => { try { return state.shift ? bookings(state.shift) || [] : []; } catch (error) { console.error('Planned stops:', error.message); return []; } };
  let gapSeenAt = NaN;
  const hourFloor = t => t - t % 3600000;
  const cycleNow = p => Number(p?.standard_cycle_time) || Number(state.setup?.cycle) || 0;
  // A finished hour part from the Pi, less the booked time that ran without a planned stop (piPlan keeps the Pi's own figure).
  function hourRow(p, rows, target = state) {
    const to = Date.parse(p.finalized_at) || Date.now(), earlier = rows.filter(r => r.slot === p.hour_slot && Number.isFinite(r.to) && r.to < to).map(r => r.to);
    const from = Math.max(hourFloor(to - 1), ...earlier, Date.parse(target.shift?.startAt) || 0);
    const cut = target === state ? Math.min(Number(p.plan) || 0, bookingCut(state.bookingGaps, from, to, cycleNow(p))) : 0;
    return { id: hourId(p), shiftId: p.shift_id, slot: p.hour_slot, model: p.model, lot: p.lot_number, plan: (Number(p.plan) || 0) - cut, ...(cut ? { piPlan: p.plan } : {}), actual: p.actual, restMinutes: p.rest_time, to };
  }
  function syncRests(reported) {
    if (!restWindows || !broker?.connected || !state.shift || state.shift.status !== 'active') return;
    const windows = currentRests(), id = restScheduleId(state.shift.id, windows);
    if (reported === id || restSentId === id && Date.now() - restSentAt < 20000) return;
    restSentAt = Date.now(); restSentId = id;
    broker.publish('checksheet/rest_schedule', JSON.stringify({ line_code: line, shift_id: state.shift.id, schedule_id: id, windows: windows.map(w => ({ start_ms: w.from, end_ms: w.to })) }), { qos: 1, retain: false }, error => { if (error) restSentAt = 0; });
  }
  function persist() { db.prepare('INSERT INTO state(line,value) VALUES(?,?) ON CONFLICT(line) DO UPDATE SET value=excluded.value').run(line, JSON.stringify(state)); try { henkaten?.sync(line, state.shift?.id, state.issues, state.henkaten); } catch (error) { console.error('Henkaten history:', error.message); } }
  function snapshot() {
    return { ...state, line, mode, rests: currentRests(), bookings: currentBookings(), modelChangeMinutes: changeMinutes(), connected: telemetryFresh(), machineConnected: telemetryFresh(), serverTime: Date.now(), oeeUrl: config.oeeUrl || '', models: config.models, modelsFromSheet: modelsFromSheet(), people: roster() || { supervisors: [], leaders: [], operators: [], quality: [] },
      reports: db.prepare('SELECT id, shift_id AS shiftId, created_at AS createdAt FROM reports WHERE line=? ORDER BY created_at DESC LIMIT 100').all(line),
      oeeHistory: db.prepare('SELECT shift_id AS shiftId, updated_at AS updatedAt, model, oee, availability, performance, quality, total_product_count AS output, total_reject AS rejects FROM shift_oee WHERE line=? ORDER BY updated_at DESC LIMIT 6').all(line),
      commands: db.prepare('SELECT id,kind,status,created_at AS createdAt FROM commands WHERE line=? ORDER BY created_at DESC LIMIT 8').all(line) };
  }
  function commit(label, actor = 'System') {
    state.revision++; state.updatedAt = new Date().toISOString();
    if (label) state.audit.unshift({ id: randomUUID(), label, actor, createdAt: state.updatedAt });
    state.audit = state.audit.slice(0, 250); persist(); broadcast();
  }
  function issue(category, text, actor = 'System', action = '') {
    state.henkaten[category] = { status: 'NG', issue: text, action, count: (state.henkaten[category]?.count || 0) + 1 };
    state.issues.unshift({ id: randomUUID(), category, issue: text, action, status: 'pending', actor, createdAt: new Date().toISOString() });
  }
  function resolveCategory(category, action, actor) {
    for (const item of state.issues) if (item.category === category && item.status === 'pending') { item.status = 'resolved'; item.action = action; item.resolvedAt = new Date().toISOString(); item.resolvedBy = actor; }
    state.henkaten[category] = { ...state.henkaten[category], status: 'OK', issue: '', action, checkedAt: new Date().toISOString(), checkedBy: actor };
  }
  function createReport(actor) {
    if (!state.shift) throw new Error('A shift is required before generating a report.');
    const id = randomUUID();
    db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(id, state.shift.id, line, new Date().toISOString(), JSON.stringify(snapshot()));
    commit('PDF report generated', actor); return id;
  }
  function finalizeHour() {
    if (!state.shift || !state.setup || state.live.actual === 0 && state.live.plan === 0) return;
    state.hourly.push({ id: randomUUID(), shiftId: state.shift.id, slot: state.live.slot, model: state.setup.model, lot: state.setup.lot, plan: state.live.plan, actual: state.live.actual, restMinutes: 0 });
    state.live.actual = 0; state.live.plan = 0;
  }
  function activateShift(p, actor) {
    if (state.shift?.status === 'active' && state.shift.id !== p.id) { note('Shift ended', `Replaced by ${p.id}`, actor); state.shift.status = 'ended'; createReport(actor); }
    note('Shift started', shiftText(p), actor, p.id);
    state.shift = { ...p, status: 'active' }; state.pendingShift = null; state.setup = null;
    state.hourly = []; state.rejects = []; state.downtime = []; state.parameters = []; state.verification = []; state.bookingGaps = [];
    state.live = { actual: 0, modelActual: 0, shiftActual: 0, plan: 0, cycle: 0, mode: 'NORMAL', status: 'Waiting for setup', slot: slotNow(), timestamp: new Date().toISOString() };
    state.timer = emptyTimer(state.timer.revision + 1);
    // Each shift starts with a clean 4M board; the previous shift's problems are kept in its report.
    state.henkaten = freshHenkaten(); state.issues = [];
    issue('man', `Confirm manpower for ${p.shift} shift`, actor);
    // HTTP delivery can precede MQTT recovery after a server restart.
    for (const row of db.prepare('SELECT envelope FROM machine_events WHERE line=? ORDER BY rowid').all(line)) {
      const event = JSON.parse(row.envelope);
      if (event.shift_id === p.id) applyEvent(state, event);
    }
  }
  function validateShift(p) {
    const schedule = shiftSchedule(p.date, p.shift, requireOvertime(p.overtime));
    const operators = ['forming', 'waterjet', 'assembly'].flatMap(key => {
      if (!Array.isArray(p[key]) || !p[key].length) throw new Error(`Select at least one ${key} operator.`);
      return p[key].map(v => requireText(v, 'Operator', 80));
    });
    const quality = requireText(p.quality, 'Quality inspector', 80);
    // Lines connected in the app have no catalog file; their names come from the line's manpower sheet.
    const people = roster();
    if (people && (!people.supervisors.includes(p.supervisor) || !people.leaders.includes(p.leader) || !people.quality.includes(quality) || operators.some(name => !people.operators.includes(name)))) throw new Error('Select manpower from the configured line catalog.');
    if (new Set([...operators, quality]).size !== operators.length + 1) throw new Error('An operator cannot occupy multiple roles in one shift.');
    return { id: `${p.date.replaceAll('-', '')}-${p.shift}-${line}`, date: p.date, shift: p.shift, overtime: p.overtime === true, supervisor: requireText(p.supervisor, 'Supervisor', 80), leader: requireText(p.leader, 'Leader', 80), forming: p.forming, waterjet: p.waterjet, assembly: p.assembly, quality, ...schedule };
  }
  function validate(kind, p) {
    if (kind === 'shift-edit') {
      if (p.expectedShiftId !== state.shift?.id || p.expectedVersion !== (state.shift?.editVersion || 0)) throw new Error('Shift details changed. Reopen Edit shift and try again.');
      if (db.prepare("SELECT 1 FROM commands WHERE line=? AND kind='shift-edit' AND status='pending'").get(line)) throw new Error('A shift edit is still waiting for Python confirmation.');
      const next = validateShift(p);
      if (next.id !== state.shift.id || Date.parse(next.startAt) > Date.now() || Date.parse(next.endAt) <= Date.now()) throw new Error('Edit the current shift within its working hours.');
      if (state.pendingShift?.startAt && Date.parse(state.pendingShift.startAt) < Date.parse(next.endAt)) throw new Error('Updated hours overlap the next shift.');
      return next;
    }
    if (kind === 'shift') return requireNoOverlap(validateShift(p), state.shift);
    if (kind === 'restart-shift') {
      // Password checked by the route. Python ends the active shift and starts this one at once (checksheet/shift_override).
      if (state.timer.status !== 'idle') throw new Error('Log or cancel the downtime timer before ending the shift.');
      if (db.prepare("SELECT 1 FROM commands WHERE line=? AND kind IN ('shift','shift-edit','restart-shift') AND status='pending'").get(line)) throw new Error('A shift change is still waiting for Python confirmation.');
      const reason = requireText(p.reason, 'Reason', 200); const next = validateShift(p);
      if (Date.parse(next.endAt) <= Date.now()) throw new Error('This shift has already ended. Check the date and shift.');
      return { ...next, reason };
    }
    if (kind === 'setup') {
      const model = models.find(m => m.name === p.model); if (!model) throw new Error('Choose a known model.');
      if (!(model.cycle > 0)) throw new Error('This model is listed, but its standard cycle is missing. Update the model standard before saving setup.');
      if (!(model.pcsHr > 0) && !(Number(p.plan) > 0)) throw new Error('Enter an hourly target for this model before saving setup.');
      const plan = finiteNumber(p.plan, 'Hourly target', 1, 10000); if (!Number.isInteger(plan)) throw new Error('Hourly target must be a whole number.');
      return { model: model.name, lot: requireText(p.lot, 'Lot number', 80), plan, cycle: model.cycle };
    }
    if (kind === 'reject') {
      const result = { slab: finiteNumber(p.slab ?? 0, 'Slab length'), returnRoll: finiteNumber(p.returnRoll ?? 0, 'Return roll'), ng: finiteNumber(p.ng ?? 0, 'NG pieces'), loft: finiteNumber(p.loft ?? 0, 'Loft pieces'), code: requireText(p.code, 'Reject code', 120), oht: String(p.oht || '').slice(0, 80), slabCode: String(p.slabCode || p.code || '').slice(0, 120), ngCode: String(p.ngCode || p.code || '').slice(0, 120), loftCode: String(p.loftCode || p.code || '').slice(0, 120), remarks: String(p.remarks || '').slice(0, 500) };
      if (result.returnRoll > 0 && !result.oht.trim()) throw new Error('OHT number is required for return roll rejects.');
      if (result.slab + result.returnRoll + result.ng + result.loft <= 0) throw new Error('Enter at least one reject quantity.');
      if (!Number.isInteger(result.ng) || !Number.isInteger(result.loft)) throw new Error('Piece quantities must be whole numbers.');
      return result;
    }
    if (kind === 'condition') return { heating: finiteNumber(p.heating, 'Heating'), cooling: finiteNumber(p.cooling, 'Cooling'), shuttle: requireText(p.shuttle, 'Shuttle', 80), waterjet: requireText(p.waterjet, 'Waterjet', 80), rh: finiteNumber(p.rh, 'RH temperature', 0, 500), ctr: finiteNumber(p.ctr, 'CTR temperature', 0, 500), lh: finiteNumber(p.lh, 'LH temperature', 0, 500), glueStd: finiteNumber(p.glueStd, 'Standard glue'), glueActual: finiteNumber(p.glueActual, 'Actual glue') };
    if (kind === 'mode') throw new Error('Rest starts and ends by itself at the fixed rest times.');
    if (kind === 'adjust') { if (![1, -1].includes(p.adjust)) throw new Error('Adjustment must be +1 or -1.'); return { adjust: p.adjust, reason: requireText(p.reason, 'Adjustment reason') }; }
    if (kind === 'timer') {
      if (!['update', 'start', 'stop', 'log', 'cancel'].includes(p.action)) throw new Error('Invalid timer action.');
      if (p.action === 'start' && (state.live.mode === 'REST' || restAt(currentRests(), Date.now()))) throw new Error('Rest time now. Start the timer after rest.');
      if (p.revision !== state.timer.revision) throw new Error('The timer changed on another device. Refresh and try again.');
      if (['stop', 'cancel'].includes(p.action)) return p;
      if (!['Machine', 'Quality', 'Production', 'Schedule', 'Planned Stop'].includes(p.category)) throw new Error('Choose a downtime category.');
      return withModelChangeTarget(line, { ...p, reason: requireText(p.reason, 'Reason'), actionTaken: p.action === 'log' ? requireText(p.actionTaken, 'Action taken') : String(p.actionTaken || '').slice(0, 500), targetMinutes: finiteNumber(p.targetMinutes ?? 0, 'Timer target', 0, 1440), duration: finiteNumber(p.duration ?? 0, 'Duration', 0, 1440), remarks: String(p.remarks || '').slice(0, 500) }, changeMinutes());
    }
    if (kind === 'henkaten') { if (!['man', 'machine', 'material', 'method'].includes(p.category) || !['OK', 'NG'].includes(p.status)) throw new Error('Invalid Henkaten category or status.'); return { category: p.category, status: p.status, issue: p.status === 'NG' ? requireText(p.issue, 'Issue') : '', action: requireText(p.action, p.status === 'OK' ? 'Resolution action' : 'Action / next step') }; }
    if (kind === 'verify' && p.hour !== undefined) { const hour = requireText(p.hour, 'Hour', 20); if (state.verification.some(v => v.hour === hour && v.shiftId === state.shift?.id)) throw new Error(`Hour ${hour} is already signed.`); return { status: 'verified', hour, remarks: '' }; }
    if (kind === 'verify') { if (!['verified', 'issue'].includes(p.status)) throw new Error('Choose a verification result.'); return { status: p.status, remarks: p.status === 'issue' ? requireText(p.remarks, 'Issue details') : String(p.remarks || '').slice(0, 500) }; }
    if (['report', 'end'].includes(kind)) return {};
    throw new Error('Unknown action.');
  }
  function localAction(kind, p, actor) {
    if (kind === 'report') return { reportId: createReport(actor) };
    if (kind === 'henkaten') { if (p.status === 'NG') issue(p.category, p.issue, actor, p.action); else resolveCategory(p.category, p.action, actor); }
    if (kind === 'verify') state.verification.push({ id: randomUUID(), shiftId: state.shift.id, actor, createdAt: new Date().toISOString(), ...p });
    commit(kind + ' saved', actor); return { ok: true };
  }
  const liveOperators = value => Array.isArray(value) ? value : typeof value === 'string' && value !== '-' ? value.split(',').map(v => v.trim()).filter(Boolean) : [];
  const liveDateTime = value => value && !/(Z|[+-]\d\d:\d\d)$/.test(value) ? `${value}+08:00` : value;
  const hourId = p => digest(JSON.stringify([p.shift_id, p.hour_slot, p.model, p.lot_number, p.plan, p.actual, p.rest_time, p.finalized_at]));
  function mapShift(p) { return { id: p.shift_id || `${p.prodDate?.replaceAll('-', '')}-${p.shift}-${(p.productionLine || line).replaceAll(' ', '')}`, date: p.prodDate, shift: p.shift, overtime: p.overtime, workingTime: p.workingTime, supervisor: p.supervisor, leader: p.lineLeader, forming: liveOperators(p.formingOperator), waterjet: liveOperators(p.waterjetOperator), assembly: liveOperators(p.assemblyOperator), quality: p.qualityOperator }; }
  function applyTimer(p) {
    const t = p.state; if (!t) return;
    state.timer = { id: t.id, status: t.status, revision: t.revision, startedAt: t.started_ms, stoppedAt: t.stopped_ms, elapsedSeconds: (t.elapsed_ms || 0) / 1000, pausedMs: Number(t.paused_ms) || 0, pausedAt: Number(t.paused_at) || null, targetMinutes: Number(t.data?.presetTime || 0), category: t.data?.downtimeCategory || 'Machine', reason: t.data?.cleanReasonName || t.data?.machineIssue || '', action: t.data?.actionTaken || '', remarks: t.data?.remarks || '' };
  }
  function commandStatus(id, status, result) { if (id) db.prepare('UPDATE commands SET status=?, result=COALESCE(?, result) WHERE id=? AND line=?').run(status, typeof result === 'string' && result.trim() ? result.trim().slice(0, 300) : null, id, line); }
  function publishCommand(id, kind, p, actor) {
    let topic; let payload;
    if (['shift', 'shift-edit', 'restart-shift'].includes(kind)) { topic = kind === 'restart-shift' ? 'checksheet/shift_override' : 'nodered/newshift'; const hours = p.shift === 'Day' ? p.overtime ? '8:00 AM to 8:00 PM' : '8:00 AM to 4:15 PM' : p.overtime ? '8:00 PM to 8:00 AM' : '4:15 PM to 12:30 AM'; payload = { productionLine: config.productionLine, shift: p.shift, prodDate: p.date, overtime: p.overtime, supervisor: p.supervisor, lineLeader: p.leader, formingOperator: p.forming, waterjetOperator: p.waterjet, assemblyOperator: p.assembly, qualityOperator: p.quality, workingTime: hours, event_id: id, testMode: false, ...(kind === 'restart-shift' ? { overrideReason: p.reason, overrideBy: actor } : {}) }; }
    if (kind === 'setup') { topic = 'nodered/modeltarget'; const m = models.find(m => m.name === p.model); payload = { model: p.model, lot_number: p.lot, standard_cycle: p.cycle, hourly_plan: p.plan, pcs_hr: m.pcsHr, std_slab_width: m.slabWidth, std_slab_length: m.slabLength, model_changed: state.setup?.model !== p.model, change_type: state.setup?.model !== p.model ? 'model_change' : 'lot_update', event_id: id }; }
    if (kind === 'adjust') { topic = 'nodered/adjust_count'; payload = { adjust: p.adjust, reason: p.reason, operator: actor, event_id: id }; }
    if (kind === 'reject') { topic = 'nodered/reject'; payload = { totalSlabReject: p.slab, slabRejectCode: p.slabCode, totalReturnRoll: p.returnRoll, ohtNumber: p.oht, totalRejectNG: p.ng, ngRejectCode: p.ngCode, totalLoftLayerReject: p.loft, loftLayerRejectCode: p.loftCode, remarks: p.remarks, event_id: id }; }
    if (kind === 'condition') { topic = 'noderedparam/condition'; payload = { paramData: [{ model: state.setup.model, heating: p.heating, cooling: p.cooling, shuttle: p.shuttle, waterjet: p.waterjet }], tempData: [{ rh: p.rh, ctr: p.ctr, lh: p.lh }], glueData: [{ std: p.glueStd, act: p.glueActual }], event_id: id }; }
    if (kind === 'timer') { topic = 'nodered/downtime_session'; payload = { action: p.action, command_id: id, session_id: state.timer.id, revision: p.revision, data: { downtimeCategory: p.category, cleanReasonName: p.reason, machineIssue: p.reason, presetTime: p.targetMinutes, durationMinutes: p.duration, actionTaken: p.actionTaken, remarks: p.remarks } }; }
    if (!topic || !broker?.connected) throw new Error('The MQTT bridge is disconnected.');
    const baseline = { ...p, actor, expectedCount: kind === 'adjust' ? Math.max(0, state.live.shiftActual + p.adjust) : undefined };
    db.prepare('INSERT INTO commands(id,kind,status,created_at,payload,line) VALUES(?,?,?,?,?,?)').run(id, kind, 'pending', new Date().toISOString(), JSON.stringify(baseline), line);
    // Never retain commands or automatically replay them. Existing Python rejects/counts are not idempotent.
    broker.publish(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), { qos: 0, retain: false }, error => { if (error) { commandStatus(id, 'failed'); commit('MQTT command failed', actor); } });
    broadcast();
  }
  function connect() {
    broker = mqttConnect(config.mqttUrl, { username: config.username || undefined, password: config.password || undefined, reconnectPeriod: 3000, queueQoSZero: false, clean: true });
    broker.on('connect', () => { mqttConnected = true; broker.subscribe(['smartchecksheet/live', 'smartchecksheet/hourly', `${line.toLowerCase()}/shift_form_result`, `${line.toLowerCase()}/downtime_result`, `${line.toLowerCase()}/status`, `${line.toLowerCase()}/config_result`]); const saved = piSettings(); if (saved) publishSettings(saved); broadcast(); });
    broker.on('offline', () => { mqttConnected = false; lastTelemetry = 0; broadcast(); });
    broker.on('close', () => { mqttConnected = false; lastTelemetry = 0; broadcast(); });
    broker.on('error', error => console.error('MQTT:', error.message));
    broker.on('message', (topic, buffer, packet = {}) => {
      try {
        const p = JSON.parse(buffer.toString());
        if (!p || typeof p !== 'object' || Array.isArray(p)) return;
        if (p.line_code && p.line_code !== line) return;
        if (topic === 'smartchecksheet/live') {
          // Retained data must never make a stopped Python process appear online.
          if (packet.retain || !Number.isFinite(p.server_ms) || Math.abs(Date.now() - p.server_ms) > 8000) return;
          if (config.requireLineCode && p.line_code !== line) return;
        }
        if (topic === line.toLowerCase() + '/status' && p.status === 'OFFLINE') { lastTelemetry = 0; broadcast(); return; }
        if (topic === 'smartchecksheet/live') {
          lastTelemetry = Date.now(); lastReceivedTelemetry = lastTelemetry;
          if (typeof p.google_sheets_url_source === 'string') sheets = { ...sheets, supported: true, source: p.google_sheets_url_source, queue: Number.isFinite(p.google_queue_length) ? p.google_queue_length : null };
          if (p.shift_id && p.shift_id !== 'NO PROD') {
            if (state.shift?.id !== p.shift_id) {
              if (state.shift?.status === 'active') { note('Shift ended', `The Pi is now running ${p.shift_id}`, 'Python'); state.shift.status = 'ended'; createReport('Python recovery'); }
              activateShift({ id: p.shift_id, date: p.date, shift: p.shift, overtime: p.overtime, supervisor: p.supervisor, leader: p.leader, forming: liveOperators(p.forming_operator), waterjet: liveOperators(p.waterjet_operator), assembly: liveOperators(p.assembly_operator), quality: p.quality_inspector, workingTime: p.working_time }, 'Python');
            }
            const changed = state.shift.overtime !== p.overtime || state.shift.supervisor !== p.supervisor || state.shift.leader !== p.leader || state.shift.quality !== p.quality_inspector || JSON.stringify(state.shift.forming) !== JSON.stringify(liveOperators(p.forming_operator)) || JSON.stringify(state.shift.waterjet) !== JSON.stringify(liveOperators(p.waterjet_operator)) || JSON.stringify(state.shift.assembly) !== JSON.stringify(liveOperators(p.assembly_operator));
            if (changed) state.shift.editVersion = (state.shift.editVersion || 0) + 1;
            Object.assign(state.shift, { overtime: p.overtime, supervisor: p.supervisor, leader: p.leader, quality: p.quality_inspector, forming: liveOperators(p.forming_operator), waterjet: liveOperators(p.waterjet_operator), assembly: liveOperators(p.assembly_operator), workingTime: p.working_time });
            state.shift.endAt = liveDateTime(p.scheduled_end_at); state.shift.startAt = liveDateTime(p.scheduled_start_at);
            state.setup = p.model && !['-', 'PENDING', 'UNKNOWN', 'NO PROD'].includes(p.model) ? { model: p.model, lot: p.lot_number, plan: p.hourly_plan, cycle: p.standard_cycle_time } : null;
          } else if (state.shift?.status === 'active') { note('Shift ended', `The Pi stopped the shift${state.shift.endAt && Date.now() < Date.parse(state.shift.endAt) - 300000 ? ' before its scheduled end' : ''}`, 'Python'); state.shift.status = 'ended'; createReport('Python'); }
          // Per-model forming and waterjet (OEE board): the shift totals less where they stood when this model started.
          // The Pi's product_count is the model's own waterjet count; at first sight of a model it also gives forming's start.
          const own = Number(p.product_count) || 0, counts = Number.isFinite(p.forming_output) || Number.isFinite(p.waterjet_output);
          if (p.shift_id && p.shift_id !== 'NO PROD' && (!state.modelBase || state.modelBase.shiftId !== p.shift_id || state.modelBase.model !== p.model)) {
            // OEE timers start again only at a model change seen here. A model first seen mid-run (after a restart) keeps the shift's timers.
            const changed = state.modelBase?.shiftId === p.shift_id && !['-', 'PENDING', 'UNKNOWN', 'NO PROD', ''].includes(String(state.modelBase.model || '').toUpperCase());
            state.modelBase = { shiftId: p.shift_id, model: p.model, forming: Math.max(0, (Number(p.forming_output) || 0) - own), timers: changed ? { at: Date.now(), machine: Number(p.total_machine_time) || 0, rest: Number(p.total_rest_time) || 0, plannedStop: Number(p.planned_stop_time) || 0, modelChange: Number(p.model_change_time) || 0, downtime: Number(p.downtime) || 0 } : null };
          }
          const modelCounts = counts ? { modelForming: Number.isFinite(p.forming_output) ? Math.max(0, p.forming_output - (state.modelBase?.forming || 0)) : null, modelWaterjet: Number.isFinite(p.waterjet_output) ? own : null } : {};
          const figures = modelOee(p);
          if (p.shift_id === 'NO PROD' && state.shift?.status === 'ended') state.live = { ...state.live, status: 'Shift ended', timestamp: new Date().toISOString() };
          else state.live = { actual: p.hourly_output || 0, modelActual: p.product_count || 0, shiftActual: p.total_product_count || 0, plan: p.live_plan || 0, cycle: p.current_cycle_time || 0, mode: p.current_mode, status: machineStatusNames[p.machine_status] || 'Waiting', slot: p.hour_slot, timestamp: new Date().toISOString(),
            statusCode: Number.isInteger(p.machine_status) ? p.machine_status : null, waterjet: Number.isFinite(p.waterjet_output) ? p.waterjet_output : null, forming: Number.isFinite(p.forming_output) ? p.forming_output : null, standardCycle: Number(p.standard_cycle_time) || 0, hourTarget: Number(p.hourly_plan) || 0, ...modelCounts, totalReject: figures.rejects, modelReject: figures.modelRejects, timers: timersFromLive(p), oee: figures.k };
          trackOee(p, figures);
          if (state.shift?.status === 'active' && p.shift_id === state.shift.id) {
            const now = Date.now(); state.bookingGaps = trackBookingGap(state.bookingGaps || [], { bookings: currentBookings(), now, last: gapSeenAt, covered: plannedModes.includes(p.current_mode) }); gapSeenAt = now;
            // The running part of the hour: from the top of the hour, or the last part the Pi closed in it (model/lot change).
            const from = Math.max(hourFloor(now), ...state.hourly.filter(r => r.slot === p.hour_slot && Number.isFinite(r.to)).map(r => r.to), Date.parse(state.shift.startAt) || 0);
            const cut = bookingCut(state.bookingGaps, from, now, cycleNow(p)); if (cut) state.live.plan = Math.max(0, state.live.plan - cut);
          } else gapSeenAt = NaN;
          // Production log: the server notes when each counter goes up (see productionLog.js).
          try { production?.observe(line, p.shift_id, { output: p.total_product_count, forming: p.forming_output, waterjet: p.waterjet_output }, { date: p.date, shift: p.shift, startAt: state.shift?.startAt, endAt: state.shift?.endAt, cycle: p.standard_cycle_time, model: p.model, lot: p.lot_number, plan: p.hourly_plan, mode: p.current_mode === 'NORMAL' && p.machine_status === 2 ? 'DELAY' : p.current_mode }); } catch (error) { console.error('Production log:', error.message); }
          if (p.downtime_session) applyTimer({ state: p.downtime_session });
          state.live.restResumeMode = typeof p.rest_resume_mode === 'string' ? p.rest_resume_mode : null;
          syncRests(p.rest_schedule_id);
          state.pendingShift = p.pending_shift ? mapShift(p.pending_shift) : null;
          for (const c of db.prepare("SELECT * FROM commands WHERE status='pending' AND line=?").all(line)) {
            const data = JSON.parse(c.payload);
            if (['shift', 'shift-edit'].includes(c.kind) && state.shift?.id === data.id && state.shift.overtime === data.overtime) commandStatus(c.id, 'confirmed');
            if (c.kind === 'setup' && p.model === data.model && p.lot_number === data.lot) commandStatus(c.id, 'confirmed');
          }
        }
        if (topic === 'smartchecksheet/hourly') {
          const id = hourId(p);
          if (!state.hourly.some(r => r.id === id) && p.shift_id === state.shift?.id) state.hourly.push(hourRow(p, state.hourly));
        }
        if (topic === `${line.toLowerCase()}/shift_form_result`) {
          commandStatus(p.source_payload?.event_id, p.status === 'active' ? 'confirmed' : p.status === 'pending' ? 'scheduled' : p.status === 'ended' ? 'confirmed' : 'rejected', p.message);
          if (p.status === 'active' && p.source_payload) { const next = mapShift(p.source_payload); next.id = p.active_shift?.shift_id || next.id; if (state.shift?.id !== next.id || state.shift.status === 'ended') activateShift(next, 'Python'); }
          if (p.status === 'ended' && state.shift?.status === 'active') { note('Shift ended', 'Ended by "End and start new shift"', 'Python'); state.shift.status = 'ended'; createReport('Python'); }
          if (!['active', 'pending', 'ended'].includes(p.status)) note('Pi refused a shift form', [p.source_payload?.shift, p.source_payload?.prodDate, p.message].filter(Boolean).join(' · '), 'Python');
        }
        if (topic === `${line.toLowerCase()}/config_result`) { sheets = { ...sheets, supported: true, source: p.google_web_app_url_source || sheets.source, result: { status: p.status, message: p.message || '', url: p.google_web_app_url || '', at: new Date().toISOString() } }; broadcast(); return; }
        if (topic === `${line.toLowerCase()}/downtime_result`) {
          applyTimer(p); commandStatus(p.command_id, p.error ? 'rejected' : 'confirmed');
          if (p.log) { const id = p.log.event_id || digest(`${p.state?.id}:${p.state?.revision}:log`); if (!state.downtime.some(r => r.id === id)) { state.downtime.push({ id, shiftId: state.shift?.id, slot: p.log.hourSlot || slotNow(), category: p.log.category, code: p.log.code || '', reason: p.log.description, duration: p.log.durationMinutes, action: p.log.actionTaken, remarks: p.log.remarks || '', createdAt: new Date().toISOString(), actor: 'Python' }); if (['Machine', 'Production', 'Quality'].includes(p.log.category)) issue(p.log.category === 'Machine' ? 'machine' : 'method', p.log.description, 'Python', p.log.actionTaken); } }
        }
        // nodered/endshift is deliberately never published: Python also subscribes to it.
        // The original Node-RED OEE tab, telemetry and InfluxDB paths remain untouched.
        commit();
      } catch (e) { console.error('Ignored invalid MQTT message:', topic, e.message); }
    });
  }

  function applyEvent(target, e, sent = {}) {
    const p = e.payload;
    const record = { id: e.event_id, shiftId: e.shift_id || p.shift_id, slot: p.hour_slot || slotNow(), actor: sent.actor || 'Python', createdAt: e.occurred_at || new Date().toISOString() };
    if (record.shiftId !== target.shift?.id) return;
    if (e.event_type === 'hourly.finalized') {
      const id = hourId(p);
      if (!target.hourly.some(row => row.id === id)) target.hourly.push({ ...hourRow(p, target.hourly, target), shiftId: record.shiftId });
    }
    if (e.event_type === 'reject.recorded' && !target.rejects.some(row => row.id === record.id)) {
      const row = { ...record, slab: Number(p.slab_quantity || 0), returnRoll: Number(p.return_roll_quantity || 0), ng: Number(p.ng_quantity || 0), loft: Number(p.loft_quantity || 0), code: p.ng_code || p.slab_code || p.loft_code, remarks: sent.remarks || '' };
      target.rejects.push(row);
      if (target === state) issue(row.slab || row.returnRoll ? 'material' : 'method', `Reject recorded: ${row.code}`, record.actor);
    }
    if (e.event_type === 'parameter.recorded' && !target.parameters.some(row => row.id === record.id)) {
      target.parameters.push({ ...record, ...p, glueStd: p.glue_standard, glueActual: p.glue_actual });
      if (target === state) resolveCategory('method', 'Parameters confirmed by Python', record.actor);
    }
    if (e.event_type === 'downtime.recorded') {
      const row = { ...record, category: p.category, code: p.code || '', reason: p.description, duration: Number(p.duration_minutes || 0), action: p.action_taken || '', remarks: p.remarks || '' };
      const index = target.downtime.findIndex(item => item.id === record.id);
      if (index >= 0) target.downtime[index] = row;
      else {
        target.downtime.push(row);
        if (target === state && ['Machine', 'Production', 'Quality'].includes(p.category)) issue(p.category === 'Machine' ? 'machine' : 'method', p.description, record.actor, row.action);
      }
    }
    if (e.event_type === 'model.configured' && p.source_payload?.model_changed && target === state) issue('method', `Model changed to ${p.model}. Confirm parameters.`, record.actor);
    if (e.event_type === 'shift.ended') {
      target.shift.status = 'ended';
      target.live.shiftActual = Number(p.shift_total_output || 0);
      target.live.modelActual = Number(p.model_total_output || 0);
      if (Number.isFinite(p.waterjet_output)) target.live.waterjet = p.waterjet_output;
      if (Number.isFinite(p.forming_output)) target.live.forming = p.forming_output;
    }
  }
  function ingest(e) {
    if (!e || e.line_code !== line || typeof e.event_id !== 'string' || !e.event_id || typeof e.event_type !== 'string' || !e.payload || typeof e.payload !== 'object' || Array.isArray(e.payload)) throw new Error('A valid event envelope for this line is required.');
    const eventKey = line + ':' + e.event_id;
    if (db.prepare('SELECT id FROM events WHERE id=?').get(eventKey)) return { ok: true, duplicate: true };
    // The independent Pi relay or central forwarder delivers this durable envelope.
    db.exec('BEGIN');
    const before = structuredClone(state);
    try {
      const p = e.payload; const c = db.prepare('SELECT * FROM commands WHERE id=? AND line=?').get(e.event_id, line); const sent = c ? JSON.parse(c.payload) : {};
      applyEvent(state, e, sent);
      if (c?.kind === 'shift-edit' && state.shift?.id === e.shift_id) state.shift.editVersion = (state.shift.editVersion || 0) + 1;
      if (e.event_type === 'shift.ended' && before.shift?.id === e.shift_id && before.shift.status === 'active') {
        db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(randomUUID(), state.shift.id, line, new Date().toISOString(), JSON.stringify(snapshot()));
      }
      // Reconcile delayed delivery into saved reports for the corresponding shift.
      for (const report of db.prepare('SELECT id,snapshot FROM reports WHERE line=? AND shift_id=?').all(line, e.shift_id || p.shift_id)) {
        const saved = JSON.parse(report.snapshot); applyEvent(saved, e, sent);
        db.prepare('UPDATE reports SET snapshot=? WHERE id=? AND line=?').run(JSON.stringify(saved), report.id, line);
      }
      commandStatus(e.event_id, 'confirmed'); state.revision++; state.updatedAt = new Date().toISOString(); persist();
      db.prepare('INSERT INTO events VALUES(?,?)').run(eventKey, new Date().toISOString());
      db.prepare('INSERT INTO machine_events(line,event_id,envelope) VALUES(?,?,?)').run(line, e.event_id, JSON.stringify(e));
      db.exec('COMMIT'); broadcast(); return { ok: true };
    } catch (error) { db.exec('ROLLBACK'); state = before; throw error; }
  }
  connect();
  return {
    connectionStatus() { return { brokerConnected: mqttConnected, lastTelemetryAt: lastReceivedTelemetry ? new Date(lastReceivedTelemetry).toISOString() : null, connected: telemetryFresh(), sheets }; },
    publishSettings,
    snapshot, ingest,
    // Rest times were edited: send the new windows with the next telemetry.
    restsChanged() { restSentId = null; restSentAt = 0; broadcast(); },
    bookingsChanged() { broadcast(); },
    bookingGapMs(from, to) { return overlapMs(state.bookingGaps, from, to); },
    action(kind, payload, actor, sheetModels) {
      models = sheetModels || config.models;
      if (!telemetryFresh() && !['henkaten', 'report', 'verify'].includes(kind)) throw new Error(line + ' Python is disconnected. No command was sent.');
      if (!['shift', 'restart-shift', 'henkaten', 'report', 'verify'].includes(kind) && state.shift?.status !== 'active') throw new Error('Start an active shift first.');
      if (['condition', 'reject', 'adjust'].includes(kind) && !state.setup) throw new Error('Confirm model and lot setup first.');
      if (['report', 'verify'].includes(kind) && !state.shift) throw new Error('A shift is required.');
      const p = validate(kind, payload);
      if (['henkaten', 'report', 'verify'].includes(kind)) return localAction(kind, p, actor);
      if (kind === 'end') throw new Error('Python owns production shift endings.');
      if (['reject', 'condition', 'adjust'].includes(kind) && !config.ingestToken) throw new Error('Configure this line durable-event receiver first.');
      const id = randomUUID(); publishCommand(id, kind, p, actor);
      return { pending: true, commandId: id, message: 'Sent to ' + line + '. Waiting for the line to confirm.' };
    },
    report(id) { return db.prepare('SELECT snapshot FROM reports WHERE id=? AND line=?').get(id, line); },
    henkatenEdited(entry, actor) { if (applyHenkatenEdit(state, entry)) commit(`Henkaten ${entry.status === 'void' ? 'voided' : 'edited'}: ${entry.category}`, actor); },
    close() { broker?.end(); }
  };
}
