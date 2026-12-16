import express from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { liveConfigs, lineCodePattern } from './machineConfig.js';
import { createLiveWorkspace } from './liveWorkspace.js';
import { openStore, hashPassword, verifyPassword, publicUser, digest, syncDeveloperLines } from './store.js';
import { freshHenkaten, seedState, models as demoModels, people as demoPeople } from './seed.js';
import { canWrite, canManage, roles, finiteNumber, requireText, requireOvertime, slotNow, emptyTimer, shiftSchedule, requireNoOverlap } from './domain.js';
import { renderReport } from './pdf.js';
import { buildPrsWorkbook, prsFileName } from './prsWorkbook.js';
import { createPrsPdf } from './prsPdf.js';
import { attendanceConfig, createAttendanceBridge } from './attendance.js';
import { updatePage } from './updatePage.js';
import { createManualWorkspace } from './manualWorkspace.js';
import { createRestTimes } from './restTimes.js';
import { createModelChangeTimes } from './modelChangeTimes.js';
import { createPlannedStops } from './plannedStops.js';
import { createCmmsBridge } from './cmms.js';
import { createManpowerBridge, fetchManpower } from './manpower.js';
import { createAppsScriptSettings } from './appsScriptSettings.js';
import { sessionCookie } from './sessionPolicy.js';
import { createMachineConnections } from './machineConnections.js';
import { createLineRegistry } from './lineRegistry.js';
import { createStaffDirectory } from './staffDirectory.js';
import { createStaffLists } from './staffLists.js';
import { createExecutiveWorkspace, executiveUser, attendanceProductionGroup, lineGroupMap, shiftRotation } from './executive.js';
import { createPush } from './push.js';
import { createModelSettings } from './models.js';
import { createLineLists } from './lineLists.js';
import { createDriveBackup } from './driveBackup.js';
import { createShiftBoard } from './shiftBoard.js';
import { createShiftOverride } from './shiftOverride.js';
import { createTvTimers } from './tvTimers.js';
import { createRelayStatus } from './relayStatus.js';
import { createShiftHistory } from './shiftHistory.js';
import { createProductionLog, logRoles } from './productionLog.js';
import { createLogComments } from './logComments.js';
import { createHenkatenLog, applyHenkatenEdit, overlayIssues, editRoles } from './henkatenLog.js';
import { productionGroup } from '../shared/productionGroups.js';
import { withModelChangeTarget } from '../shared/downtimeCodes.js';
import { createSseHub } from './sseHub.js';

const mode = process.env.APP_MODE || 'attendance';
if (!['attendance', 'demo', 'live'].includes(mode)) throw new Error('APP_MODE must be attendance, demo or live.');
const dbPath = process.env.DATABASE_PATH || `./data/production-${mode}.sqlite`;
if (mode === 'live' && /demo/i.test(dbPath)) throw new Error('Live mode must use a separate production database.');
if (mode === 'live' && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12)) throw new Error('Set ADMIN_PASSWORD to at least 12 characters before starting live mode.');
// Pi connections come from machines.json (live mode) and from lines connected in the app (Lines & machines page).
const fileMachines = mode === 'live' && (process.env.MACHINE_CONNECTIONS_PATH || process.env.MQTT_URL) ? liveConfigs() : new Map();
const machines = new Map(fileMachines);

const catalog = mode === 'demo' ? { models: demoModels, people: demoPeople } : { models: [], people: { supervisors: [], leaders: [], operators: [], quality: [] } };
const { models, people } = catalog;
if (mode === 'demo' && (!Array.isArray(models) || !models.length || models.some(m => !m.name || !Number.isFinite(m.cycle) || m.cycle <= 0 || !Number.isFinite(m.pcsHr) || m.pcsHr <= 0) || !people || ['supervisors', 'leaders', 'operators', 'quality'].some(key => !Array.isArray(people[key]) || !people[key].length))) throw new Error('Catalog must contain valid models and manpower lists.');
const db = openStore(dbPath === ':memory:' ? dbPath : resolve(dbPath));
const registry = createLineRegistry({ db, fileMachines, fileLines: () => [...(siteLines.length ? [] : ['ABB2']), ...siteLines, ...attendanceConfig().groups.flatMap(g => g.accountLines), ...fileMachines.keys()],
  onLinesChange: () => { syncDeveloperLines(db, configuredAccountLines()); for (const line of configuredAccountLines()) workspaceFor(line); broadcast(); }, onMachineChange: line => reconnectLine(line),
  publishSettings: async (line, settings) => machines.has(line) && settings ? workspaceFor(line).publishSettings(settings) : false });
if (mode !== 'demo') for (const [line, item] of registry.machines()) machines.set(line, item);
const relays = createRelayStatus({ db });
const history = createShiftHistory({ db });
const production = createProductionLog({ db });
const logComments = createLogComments({ db });
const henkaten = createHenkatenLog({ db });
let state = mode === 'attendance' ? seedState(false) : JSON.parse(db.prepare('SELECT value FROM state WHERE line = ?').get('ABB2')?.value || JSON.stringify(seedState(mode === 'demo')));
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 'loopback');
app.use('/api/cmms/work-orders', express.json({ limit: '12mb' }));
app.use(express.json({ limit: '128kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return res.status(403).json({ error: 'Cross-site requests are not allowed.' });
  next();
});
const adminName = process.env.ADMIN_USERNAME || 'developer';
// PRODUCTION_LINES (comma separated) lists a site's lines. When it is unset, ABB2 is still included so existing installations keep their line.
const siteLines = (process.env.PRODUCTION_LINES || '').split(',').map(line => line.trim()).filter(Boolean);
if (siteLines.some(line => !lineCodePattern.test(line) && line !== 'ROLL MAKING')) throw new Error('PRODUCTION_LINES must be a comma-separated list of line codes such as ABB2,SDY1.');
const configuredAccountLines = () => [...new Set([...(siteLines.length ? [] : ['ABB2']), ...siteLines, ...attendanceConfig().groups.flatMap(g => g.accountLines), ...registry.lines(), ...machines.keys()])];
if (!db.prepare('SELECT id FROM users WHERE username = ?').get(adminName)) {
  const password = process.env.ADMIN_PASSWORD || randomBytes(15).toString('base64url');
  db.prepare('INSERT INTO users(id, username, name, role, lines, password) VALUES(?,?,?,?,?,?)').run(randomUUID(), adminName, 'Developer', 'developer', JSON.stringify(configuredAccountLines()), hashPassword(password));
  if (!process.env.ADMIN_PASSWORD) console.log(`Local account: ${adminName}\nTemporary password: ${password}\nSet ADMIN_PASSWORD for deployment.`);
}
const shiftOverride = createShiftOverride({ password: process.env.SHIFT_OVERRIDE_PASSWORD || '' });
// Open live screens; see sseHub.js for why each gets at most one current frame a second.
const listeners = createSseHub({ snapshot: line => boardSnapshot(line), allowed: session => { const user = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND (s.expires=0 OR s.expires>?)').get(session.token, Date.now()); return !!user?.active && executiveUser(db, publicUser(user)).lines.includes(session.line); } });
const manualWorkspaces = new Map();
const liveWorkspaces = new Map();
// Names & models saved in the checksheet win over the line's Apps Script links; the links stay for import and side-by-side running.
// Nightly backup (local copy + Google Drive when configured); not for in-memory test databases.
const backups = dbPath !== ':memory:' ? createDriveBackup({ db, dbPath }) : null;
const lineLists = createLineLists({ db, lines: configuredAccountLines, importPeople: line => fetchManpower(appsScriptSettings.urlFor(line)), importModels: line => modelSettings.linked(line) });
// Start-shift names: the Employees master for lines that switched over, otherwise the line's saved list (then its Google link).
let staffLists = null;
const namesFor = line => staffLists?.people(line) || lineLists.people(line);
const modelSettings = createModelSettings({ db, lines: configuredAccountLines, stored: lineLists.models });
// Fixed rest times per line (Settings → Rest times); an edit reaches the running shift at once.
const restTimes = createRestTimes({ db, lines: configuredAccountLines, history, currentShift: line => (liveWorkspaces.get(line) || manualWorkspaces.get(line))?.snapshot().shift || null, onChange: line => (liveWorkspaces.get(line) || manualWorkspaces.get(line))?.restsChanged() });
// Model change time per line (Settings → Rest times); the next Model Change timer on the line uses it.
const modelChangeTimes = createModelChangeTimes({ db, lines: configuredAccountLines, history, currentShift: line => (liveWorkspaces.get(line) || manualWorkspaces.get(line))?.snapshot().shift || null, onChange: line => broadcast(line) });
// Planned stops booked in advance for the running shift; each line's workspace keeps the plan flat through them.
const plannedStops = createPlannedStops({ db, history, workspaceFor: line => workspaceFor(line), canBook: user => canWrite(user) || user?.role === 'executive', onChange: line => (liveWorkspaces.get(line) || manualWorkspaces.get(line))?.bookingsChanged?.() });
const bookingsFor = line => shift => plannedStops.list(line, shift?.id);
function workspaceFor(line) {
  if (machines.has(line)) {
    if (!liveWorkspaces.has(line)) liveWorkspaces.set(line, createLiveWorkspace({ db, config: machines.get(line), onChange: changed => broadcast(changed), modelsFromSheet: () => modelSettings.hasSource(line), piSettings: () => registry.piSettings(line), savedPeople: () => namesFor(line)?.data || null, history, henkaten, production, restWindows: shift => restTimes.restWindowsFor(line, shift), bookings: bookingsFor(line), modelChangeTime: () => modelChangeTimes.minutesFor(line) }));
    return liveWorkspaces.get(line);
  }
  if (mode === 'demo' && line === 'ABB2') return null;
  if (!manualWorkspaces.has(line)) manualWorkspaces.set(line, createManualWorkspace({ db, line, onChange: changed => broadcast(changed), history, henkaten, restWindows: shift => restTimes.restWindowsFor(line, shift), bookings: bookingsFor(line), modelChangeTime: () => modelChangeTimes.minutesFor(line) }));
  return manualWorkspaces.get(line);
}
// A Pi was connected, changed or disconnected in the app: swap the line's workspace without restarting the server.
function reconnectLine(line) {
  liveWorkspaces.get(line)?.close(); liveWorkspaces.delete(line); manualWorkspaces.delete(line);
  const item = mode === 'demo' || fileMachines.has(line) ? null : registry.machines().get(line);
  if (!fileMachines.has(line)) { if (item) machines.set(line, item); else machines.delete(line); }
  workspaceFor(line); broadcast();
}
const shiftBoard = createShiftBoard({ db, attendance: attendanceConfig(), lines: configuredAccountLines, snapshot: line => workspaceFor(line)?.snapshot() || snapshot(), token: process.env.CHECKSHEET_SHIFT_FEED_TOKEN || '', mode });
const tvTimers = createTvTimers({ db, onChange: changed => broadcast(changed) });
const boardSnapshot = line => ({ ...shiftBoard.decorate(line, workspaceFor(line)?.snapshot() || snapshot()), tvTimers: tvTimers.get(line), serverTime: Date.now() });
// Upgrade existing developers too, including accounts created before multi-line access.
syncDeveloperLines(db, configuredAccountLines());

const telemetryFresh = () => mode === 'demo';
function persist() { if (mode === 'demo') { db.prepare('INSERT INTO state(line,value) VALUES(?,?) ON CONFLICT(line) DO UPDATE SET value=excluded.value').run('ABB2', JSON.stringify(state)); try { henkaten.sync('ABB2', state.shift?.id, state.issues, state.henkaten); } catch (error) { console.error('Henkaten history:', error.message); } } }
function snapshot() {
  return { ...state, mode, connected: telemetryFresh(), serverTime: Date.now(),
    oeeUrl: process.env.OEE_DASHBOARD_URL || '', models, people,
    reports: mode === 'attendance' ? [] : db.prepare('SELECT id, shift_id AS shiftId, created_at AS createdAt FROM reports WHERE line = ? ORDER BY created_at DESC LIMIT 100').all('ABB2'),
    commands: mode === 'attendance' ? [] : db.prepare("SELECT id, kind, status, created_at AS createdAt FROM commands ORDER BY created_at DESC LIMIT 8").all() };
}
// With a line only that line's screens are due; without one (shared lists, settings, the 1-s tick) every screen is.
function broadcast(line) { listeners.mark(typeof line === 'string' ? line : null); listeners.flush(); }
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
  db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(id, state.shift.id, 'ABB2', new Date().toISOString(), JSON.stringify(snapshot()));
  commit('PDF report generated', actor); return id;
}
function finalizeHour() {
  if (!state.shift || !state.setup || state.live.actual === 0 && state.live.plan === 0) return;
  state.hourly.push({ id: randomUUID(), shiftId: state.shift.id, slot: state.live.slot, model: state.setup.model, lot: state.setup.lot, plan: state.live.plan, actual: state.live.actual, restMinutes: 0 });
  state.live.actual = 0; state.live.plan = 0;
}
function activateShift(p, actor) {
  if (state.shift?.status === 'active' && state.shift.id !== p.id) { finalizeHour(); state.shift.status = 'ended'; createReport(actor); }
  state.shift = { ...p, status: 'active' }; state.pendingShift = null; state.setup = null;
  state.hourly = []; state.rejects = []; state.downtime = []; state.parameters = []; state.verification = [];
  state.live = { actual: 0, modelActual: 0, shiftActual: 0, plan: 0, cycle: 0, mode: 'NORMAL', status: 'Waiting for setup', slot: slotNow(), timestamp: new Date().toISOString() };
  state.timer = emptyTimer(state.timer.revision + 1);
  // Each shift starts with a clean 4M board; the previous shift's problems are kept in its report.
  state.henkaten = freshHenkaten(); state.issues = [];
  issue('man', `Confirm manpower for ${p.shift} shift`, actor);
}
function validateShift(p) {
  const schedule = shiftSchedule(p.date, p.shift, requireOvertime(p.overtime));
  const operators = ['forming', 'waterjet', 'assembly'].flatMap(key => {
    if (!Array.isArray(p[key]) || !p[key].length) throw new Error(`Select at least one ${key} operator.`);
    return p[key].map(v => requireText(v, 'Operator', 80));
  });
  const quality = requireText(p.quality, 'Quality inspector', 80);
  if (!people.supervisors.includes(p.supervisor) || !people.leaders.includes(p.leader) || !people.quality.includes(quality) || operators.some(name => !people.operators.includes(name))) throw new Error('Select manpower from the configured ABB2 catalog.');
  if (new Set([...operators, quality]).size !== operators.length + 1) throw new Error('An operator cannot occupy multiple roles in one shift.');
  return { id: `${p.date.replaceAll('-', '')}-${p.shift}-ABB2`, date: p.date, shift: p.shift, overtime: p.overtime === true, supervisor: requireText(p.supervisor, 'Supervisor', 80), leader: requireText(p.leader, 'Leader', 80), forming: p.forming, waterjet: p.waterjet, assembly: p.assembly, quality, ...schedule };
}
function validate(kind, p) {
  if (kind === 'shift') return requireNoOverlap(validateShift(p), state.shift);
  if (kind === 'setup') {
    const model = models.find(m => m.name === p.model); if (!model) throw new Error('Choose a known model.');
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
  if (kind === 'mode') { if (!['NORMAL', 'REST'].includes(p.mode)) throw new Error('Invalid mode.'); return { mode: p.mode }; }
  if (kind === 'adjust') { if (![1, -1].includes(p.adjust)) throw new Error('Adjustment must be +1 or -1.'); return { adjust: p.adjust, reason: requireText(p.reason, 'Adjustment reason') }; }
  if (kind === 'timer') {
    if (!['update', 'start', 'stop', 'log', 'cancel'].includes(p.action)) throw new Error('Invalid timer action.');
    if (p.revision !== state.timer.revision) throw new Error('The timer changed on another device. Refresh and try again.');
    if (['stop', 'cancel'].includes(p.action)) return p;
    if (!['Machine', 'Quality', 'Production', 'Schedule', 'Planned Stop'].includes(p.category)) throw new Error('Choose a downtime category.');
    return withModelChangeTarget('ABB2', { ...p, reason: requireText(p.reason, 'Reason'), actionTaken: p.action === 'log' ? requireText(p.actionTaken, 'Action taken') : String(p.actionTaken || '').slice(0, 500), targetMinutes: finiteNumber(p.targetMinutes ?? 0, 'Timer target', 0, 1440), duration: finiteNumber(p.duration ?? 0, 'Duration', 0, 1440), remarks: String(p.remarks || '').slice(0, 500) });
  }
  if (kind === 'henkaten') { if (!['man', 'machine', 'material', 'method'].includes(p.category) || !['OK', 'NG'].includes(p.status)) throw new Error('Invalid Henkaten category or status.'); return { category: p.category, status: p.status, issue: p.status === 'NG' ? requireText(p.issue, 'Issue') : '', action: requireText(p.action, p.status === 'OK' ? 'Resolution action' : 'Action / next step') }; }
  if (kind === 'verify' && p.hour !== undefined) { const hour = requireText(p.hour, 'Hour', 20); if (state.verification.some(v => v.hour === hour && v.shiftId === state.shift?.id)) throw new Error(`Hour ${hour} is already signed.`); return { status: 'verified', hour, remarks: '' }; }
  if (kind === 'verify') { if (!['verified', 'issue'].includes(p.status)) throw new Error('Choose a verification result.'); return { status: p.status, remarks: p.status === 'issue' ? requireText(p.remarks, 'Issue details') : String(p.remarks || '').slice(0, 500) }; }
  if (['report', 'end'].includes(kind)) return {};
  throw new Error('Unknown action.');
}
function demoAction(kind, p, actor) {
  const record = { id: randomUUID(), shiftId: state.shift?.id, slot: state.live.slot, actor, createdAt: new Date().toISOString() };
  if (kind === 'shift') {
    if (state.shift?.status === 'active' && state.shift.id === p.id) throw new Error('This shift is already active.');
    if (Date.parse(p.endAt) <= Date.now()) throw new Error('This shift has already ended.');
    if (Date.parse(p.startAt) > Date.now()) { state.pendingShift = p; } else activateShift(p, actor);
  }
  if (kind === 'setup') {
    const changed = state.setup?.model !== p.model;
    if (state.setup && (changed || state.setup.lot !== p.lot)) finalizeHour();
    state.setup = { ...p, configuredAt: record.createdAt }; state.live.status = 'Running';
    if (changed) { state.live.modelActual = 0; issue('method', `Model changed to ${p.model}. Confirm parameter condition.`, actor); }
  }
  if (kind === 'reject') { state.rejects.push({ ...record, ...p }); issue(p.slab || p.returnRoll ? 'material' : 'method', `Reject recorded: ${p.code}`, actor, p.remarks); }
  if (kind === 'condition') { state.parameters.push({ ...record, ...p, model: state.setup.model }); resolveCategory('method', 'Parameter condition confirmed', actor); }
  if (kind === 'mode') { if (state.timer.status === 'running') throw new Error('Stop the shared downtime timer before changing mode.'); state.live.mode = p.mode; state.live.status = p.mode === 'REST' ? 'Rest' : 'Running'; }
  if (kind === 'adjust') { state.live.actual = Math.max(0, state.live.actual + p.adjust); state.live.modelActual = Math.max(0, state.live.modelActual + p.adjust); state.live.shiftActual = Math.max(0, state.live.shiftActual + p.adjust); }
  if (kind === 'timer') {
    const t = state.timer;
    if (p.action === 'start' && t.status !== 'idle') throw new Error('Log or cancel the current timer before starting another.');
    if (['start', 'update'].includes(p.action)) {
      if (p.action === 'update' && t.status !== 'idle') throw new Error('The active timer reason is locked.');
      Object.assign(t, { category: p.category, reason: p.reason, targetMinutes: p.targetMinutes, action: p.actionTaken, remarks: p.remarks });
      if (p.action === 'start') { t.id = randomUUID(); t.status = 'running'; t.startedAt = Date.now(); t.elapsedSeconds = 0; state.live.mode = p.category === 'Planned Stop' ? 'PLANNED STOP' : 'DOWN'; state.live.status = 'Downtime'; }
    }
    if (p.action === 'stop') { if (t.status !== 'running') throw new Error('No running timer to stop.'); t.elapsedSeconds = Math.max(0, (Date.now() - t.startedAt) / 1000); t.stoppedAt = Date.now(); t.status = 'stopped'; state.live.mode = 'NORMAL'; state.live.status = 'Running'; }
    if (p.action === 'log') {
      if (t.status === 'running') throw new Error('Stop the timer before logging.');
      const duration = t.status === 'stopped' ? Math.max(1, Math.ceil(t.elapsedSeconds / 60)) : p.duration;
      if (duration <= 0) throw new Error('Enter a positive duration or start a timer.');
      const category = t.status === 'stopped' ? t.category : p.category; const reason = t.status === 'stopped' ? t.reason : p.reason;
      state.downtime.push({ ...record, category, reason, duration, action: p.actionTaken, remarks: p.remarks });
      if (['Machine', 'Quality', 'Production'].includes(category)) issue(category === 'Machine' ? 'machine' : 'method', reason, actor, p.actionTaken);
      state.timer = emptyTimer(t.revision + 1); state.live.mode = 'NORMAL'; state.live.status = 'Running';
    } else if (p.action === 'cancel') { state.timer = emptyTimer(t.revision + 1); state.live.mode = 'NORMAL'; state.live.status = 'Running'; } else t.revision++;
  }
  if (kind === 'henkaten') { if (p.status === 'NG') issue(p.category, p.issue, actor, p.action); else resolveCategory(p.category, p.action, actor); }
  if (kind === 'verify') state.verification.push({ ...record, ...p });
  if (kind === 'report') return { reportId: createReport(actor) };
  if (kind === 'end') {
    if (state.timer.status !== 'idle') throw new Error('Log or cancel the downtime timer before ending the demo shift.');
    finalizeHour(); state.shift.status = 'ended'; state.live.status = 'Shift ended'; const id = createReport(actor); commit('Demo shift ended', actor); return { reportId: id };
  }
  commit(`${kind === 'adjust' ? `Count adjusted ${p.adjust > 0 ? '+1' : '-1'}: ${p.reason}` : kind === 'timer' ? `Downtime ${p.action}` : kind === 'henkaten' ? `${p.category} ${p.status}: ${p.action}` : `${kind[0].toUpperCase() + kind.slice(1)} saved`}`, actor);
  return { ok: true };
}

function cookieToken(req) { const entry = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('pd_session=')); return entry?.slice(11); }
function authenticate(req, res, next) {
  const token = cookieToken(req);
  const session = token ? db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND (s.expires=0 OR s.expires>?)').get(digest(token), Date.now()) : null;
  if (!session?.active) return res.status(401).json({ error: 'Please sign in.', code: token ? 'SESSION_INVALID' : 'SESSION_MISSING' });
  res.setHeader('Set-Cookie', sessionCookie(token));
  req.user = executiveUser(db, publicUser(session)); next();
}
function lineAccess(req, res, next) {
  const queryLine = req.query.line;
  const headerLine = req.get('X-Checksheet-Line');
  if (queryLine && headerLine && queryLine !== headerLine) return res.status(400).json({ error: 'The selected line changed. Refresh the workspace.' });
  const line = queryLine || headerLine || req.user.lines[0];
  if (typeof line !== 'string' || !configuredAccountLines().includes(line) || !req.user.lines.includes(line)) return res.status(403).json({ error: 'Your account has no access to this line.' });
  req.line = line; req.workspace = workspaceFor(line); next();
}
function startSession(res, user) {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires>0 AND expires<?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), user.id, 0);
  res.setHeader('Set-Cookie', sessionCookie(token));
  res.json({ user: executiveUser(db, publicUser(user)) });
}
app.get('/api/health', (_req, res) => res.json({ ok: true, mode, machines: Object.fromEntries([...liveWorkspaces].map(([line, workspace]) => [line, { connected: workspace.snapshot().connected }])) }));
app.get('/api/config', (_req, res) => res.json({ mode, demo: mode === 'demo' }));
app.get('/api/app-update', (_req, res) => res.type('html').send(updatePage));
const attempts = new Map();
app.post('/api/auth/login', (req, res) => {
  // Count per account name first, so one tablet's typing mistakes cannot lock every tablet that shares a proxy address.
  // A much higher per-address ceiling still stops guessing across many account names.
  const username = String(req.body.username || '').toLowerCase().slice(0, 80);
  const buckets = [{ key: `${req.ip}|${username}`, max: 10 }, { key: String(req.ip), max: 60 }].map(({ key, max }) => {
    const limit = attempts.get(key) || { count: 0, until: Date.now() + 900000 };
    if (limit.until < Date.now()) { limit.count = 0; limit.until = Date.now() + 900000; }
    return { key, max, limit };
  });
  if (buckets.some(({ limit, max }) => limit.count >= max)) return res.status(429).json({ error: 'Too many sign-in attempts. Wait 15 minutes, or ask your supervisor to reset the account.' });
  const user = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  if (!user?.active || !verifyPassword(req.body.password, user.password)) { for (const { key, limit } of buckets) { limit.count++; attempts.set(key, limit); } return res.status(401).json({ error: 'Incorrect username or password.' }); }
  attempts.delete(buckets[0].key); startSession(res, user);
});
app.post('/api/auth/demo', (_req, res) => { if (mode !== 'demo') return res.status(404).json({ error: 'Unavailable.' }); startSession(res, db.prepare('SELECT * FROM users WHERE username=?').get(adminName)); });
app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));
app.get('/api/account-lines', authenticate, (req, res) => res.json({ lines: req.user.role === 'executive' ? req.user.lines : configuredAccountLines() }));
app.post('/api/auth/logout', authenticate, (req, res) => { const token = digest(cookieToken(req)); db.prepare('DELETE FROM sessions WHERE token=?').run(token); for (const [client, session] of listeners.entries()) if (session.token === token) listeners.drop(client); res.setHeader('Set-Cookie', 'pd_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/state', authenticate, lineAccess, (req, res) => res.json(boardSnapshot(req.line)));
app.put('/api/tv-timers', authenticate, lineAccess, tvTimers.save);
// Group scope is decided per user in attendance.js (operators: their line; executive/management/developer: all).
let attendanceHandlers;
function attendanceHandlersFor() {
  if (!attendanceHandlers) {
    const config = { ...attendanceConfig(), productionGroup: group => attendanceProductionGroup(group, lineGroupMap(db)) };
    attendanceHandlers = { bridge: createAttendanceBridge({ ...config, rotation: groupId => shiftRotation(db, groupId), decorate: (summary, request) => {
      const now = new Date().toISOString();
      const assignments = db.prepare('SELECT employee_id,line,shift_name FROM shift_assignments WHERE start_at<=? AND end_at>?').all(now, now);
      for (const person of summary.employees) person.assignment = assignments.find(row => row.employee_id === String(person.id) && request.user.lines.includes(row.line)) || null;
      summary.canSetShiftTeam = ['executive', 'developer'].includes(request.user.role);
    } }) };
  }
  return attendanceHandlers;
}
const attendanceBridge = (req, res) => attendanceHandlersFor().bridge(req, res);
app.get('/api/integrations/shifts', shiftBoard.feed);
app.get('/api/shift-board/options', authenticate, lineAccess, shiftBoard.options);
app.get('/api/attendance', authenticate, lineAccess, attendanceBridge);
app.get('/api/attendance/photos/:employeeId', authenticate, lineAccess, attendanceBridge);
const executive = createExecutiveWorkspace({ db, lines: configuredAccountLines, attendance: attendanceConfig(), snapshot: line => workspaceFor(line)?.snapshot() || snapshot(), onChange: broadcast, teams: line => shiftBoard.people(line) });
const staff = createStaffDirectory({ attendance: attendanceConfig(), lines: configuredAccountLines, lineGroups: () => lineGroupMap(db), onSaved: () => { staffLists?.refresh(); } });
staffLists = createStaffLists({ db, directory: staff, lines: configuredAccountLines, lineGroups: () => lineGroupMap(db), onChange: broadcast,
  oldPeople: async line => { const own = lineLists.people(line); if (own) return { data: own.data, source: 'checksheet' }; try { return { data: await fetchManpower(appsScriptSettings.urlFor(line)), source: 'google' }; } catch { return null; } } });
if (mode !== 'demo' && attendanceConfig().url) staffLists.start();
app.get('/api/staff/lines/:line', authenticate, staffLists.status);
app.get('/api/staff/quality', authenticate, staffLists.quality);
app.put('/api/staff/quality/:site', authenticate, staffLists.saveQuality);
app.post('/api/staff/lines/:line/switch', authenticate, staffLists.switchOver);
app.delete('/api/staff/lines/:line/switch', authenticate, staffLists.switchBack);
app.get('/api/staff', authenticate, staff.list);
app.post('/api/staff', authenticate, staff.create);
app.put('/api/staff/:id', authenticate, staff.update);
app.get('/api/executive', authenticate, executive.list);
app.get('/api/oee-wall', authenticate, executive.wall);
app.put('/api/executive/line-groups', authenticate, executive.configure);
app.post('/api/executive/assignments', authenticate, executive.save);
app.delete('/api/executive/assignments/:id', authenticate, executive.remove);
app.put('/api/executive/shift-teams', authenticate, executive.shiftTeams);
app.put('/api/executive/rotation', authenticate, executive.rotation);
// Phone reminders (Web Push), executive accounts and above. The weekly check runs every 5 minutes; failures never stop the server.
const push = createPush({ db });
app.get('/api/push/key', authenticate, push.routes.key);
app.post('/api/push/subscribe', authenticate, push.routes.subscribe);
app.delete('/api/push/subscribe', authenticate, push.routes.unsubscribe);
app.post('/api/push/test', authenticate, (req, res, next) => push.routes.test(req, res).catch(next));
const pushTimer = setInterval(() => push.weeklyReminders().catch(error => console.error('Push reminder failed:', error.message)), 5 * 60000);
pushTimer.unref?.();
app.get('/api/shift-plan', authenticate, lineAccess, executive.plan);
app.get('/api/admin/model-scripts', authenticate, modelSettings.list);
app.patch('/api/admin/model-scripts/:line', authenticate, modelSettings.save);
app.post('/api/admin/model-scripts/:line/test', authenticate, modelSettings.test);
app.get('/api/models', authenticate, lineAccess, modelSettings.read);
const appsScriptSettings = createAppsScriptSettings({ db, lines: configuredAccountLines });
app.get('/api/admin/machine-connections', authenticate, createMachineConnections({ mode, lines: configuredAccountLines, machines, workspaceFor, registry, relays }));
app.post('/api/admin/lines', authenticate, registry.addLine);
app.delete('/api/admin/lines/:line', authenticate, registry.removeLine);
app.put('/api/admin/lines/:line/machine', authenticate, registry.saveMachine);
app.delete('/api/admin/lines/:line/machine', authenticate, registry.removeMachine);
app.get('/api/admin/lines/:line/pi-installer', authenticate, registry.downloadInstaller);
app.put('/api/admin/lines/:line/sheets-url', authenticate, registry.saveSheetsUrl);
app.get('/api/admin/apps-script', authenticate, appsScriptSettings.list);
app.patch('/api/admin/apps-script/:line', authenticate, appsScriptSettings.save);
app.post('/api/admin/apps-script/:line/test', authenticate, appsScriptSettings.test);
app.get('/api/manpower', authenticate, lineAccess, (req, res, next) => { const own = namesFor(req.line); return own ? res.json({ people: own.data, updatedAt: own.updatedAt, source: own.source || 'checksheet' }) : next(); }, createManpowerBridge({ resolveUrl: appsScriptSettings.urlFor }));
app.get('/api/admin/backups', authenticate, (req, res) => { if (!canManage(req.user)) return res.status(403).json({ error: 'Management access required.' }); if (!backups) return res.status(404).json({ error: 'Backups are off in this mode.' }); res.json(backups.status()); });
app.post('/api/admin/backups/run', authenticate, async (req, res) => { if (!canManage(req.user)) return res.status(403).json({ error: 'Management access required.' }); if (!backups) return res.status(404).json({ error: 'Backups are off in this mode.' }); res.json(await backups.run(req.user.name)); });
app.get('/api/admin/line-lists/:line', authenticate, lineLists.read);
app.put('/api/admin/line-lists/:line/:kind', authenticate, lineLists.save);
app.post('/api/admin/line-lists/:line/:kind/import', authenticate, lineLists.import);
const cmmsBridge = createCmmsBridge({ db });
app.get('/api/cmms/work-orders', authenticate, lineAccess, cmmsBridge);
app.get('/api/cmms/work-orders/:id', authenticate, lineAccess, cmmsBridge);
app.get('/api/cmms/work-orders/:id/photos/:photoId', authenticate, lineAccess, cmmsBridge);
app.post('/api/cmms/work-orders', authenticate, lineAccess, cmmsBridge);
app.patch('/api/cmms/work-orders/:id/verification', authenticate, lineAccess, cmmsBridge);
app.get('/api/shift-history', authenticate, lineAccess, history.route);
app.get('/api/rest-times', authenticate, restTimes.routes.list);
app.get('/api/planned-stops', authenticate, lineAccess, plannedStops.routes.list);
app.post('/api/planned-stops', authenticate, lineAccess, plannedStops.routes.add);
app.delete('/api/planned-stops/:id', authenticate, lineAccess, plannedStops.routes.cancel);
app.put('/api/rest-times', authenticate, restTimes.routes.save);
app.get('/api/model-change-times', authenticate, modelChangeTimes.routes.list);
app.put('/api/model-change-times', authenticate, modelChangeTimes.routes.save);
// Production log (executives and managers): piece times per counter, gaps, CSV. Manual lines have no sensor.
// Hourly view records: the running shift from the line's state, a finished shift from its newest saved report.
function productionRecords(line, shiftId) {
  // checksheet: the shift's PRS sheet as the checksheet shows it (the running hour too), so the production log can present it.
  const pick = s => s?.shift?.id === shiftId ? { hourly: s.hourly || [], downtime: s.downtime || [], rejects: s.rejects || [],
    checksheet: { line, shift: s.shift, setup: s.setup || null, live: { slot: s.live?.slot, plan: s.live?.plan || 0, actual: s.live?.actual || 0, shiftActual: s.live?.shiftActual || 0 }, hourly: s.hourly || [], downtime: s.downtime || [], rejects: s.rejects || [], verification: s.verification || [] } } : null;
  const workspace = workspaceFor(line), current = pick(workspace ? workspace.snapshot() : mode === 'demo' && line === 'ABB2' ? state : null);
  if (current) return current;
  const report = db.prepare('SELECT snapshot FROM reports WHERE shift_id=? AND line IN (?,?) ORDER BY created_at DESC LIMIT 1').get(shiftId, line, 'manual:' + line);
  try { return pick(report && JSON.parse(report.snapshot)) || {}; } catch { return {}; }
}
// Upcoming rests of a running shift: the production log keeps no OT flag, so a shift over 10 hours long is one with OT.
const productionRests = line => info => restTimes.restWindowsFor(line, { ...info, overtime: Date.parse(info.endAt) - Date.parse(info.startAt) > 36000000 });
const productionRoutes = production.routes(line => !machines.has(line) && !(mode === 'demo' && line === 'ABB2'), productionRecords, productionRests, line => shiftId => plannedStops.list(line, shiftId));
app.get('/api/production-log/shifts', authenticate, lineAccess, productionRoutes.shifts);
app.get('/api/production-log', authenticate, lineAccess, productionRoutes.log);
app.get('/api/production-log.csv', authenticate, lineAccess, productionRoutes.csv);
// Morning market: the 4M entries and OK checks of a shift (the production log's time panel), and comments pinned on the page.
app.get('/api/production-log/4m', authenticate, lineAccess, (req, res) => { if (!logRoles.includes(req.user?.role)) return res.status(403).json({ error: 'The production log is for executives and managers.' }); const shift = String(req.query.shift || ''); res.json({ shift, entries: henkaten.forShift(req.line, shift), checks: henkaten.checksForShift(req.line, shift) }); });
const commentRoutes = logComments.routes(() => db.prepare(`SELECT name FROM users WHERE active=1 AND role IN (${logRoles.map(() => '?').join(',')}) ORDER BY name`).all(...logRoles).map(r => r.name));
app.get('/api/log-comments', authenticate, lineAccess, commentRoutes.list);
app.get('/api/log-comments/counts', authenticate, lineAccess, commentRoutes.counts);
app.get('/api/log-comments/people', authenticate, lineAccess, commentRoutes.people);
app.post('/api/log-comments', authenticate, lineAccess, commentRoutes.add);
app.post('/api/log-comments/:id/replies', authenticate, lineAccess, commentRoutes.reply);
app.patch('/api/log-comments/:id', authenticate, lineAccess, commentRoutes.edit);
app.post('/api/log-comments/:id/resolve', authenticate, lineAccess, commentRoutes.resolve);
app.delete('/api/log-comments/:id', authenticate, lineAccess, commentRoutes.remove);
// Henkaten history: list, edit and void (executives and managers). The live 4M board follows an edit of the running shift.
const henkatenEditor = (req, res, next) => editRoles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'Henkaten history is for executives and managers.' });
function henkatenChanged(line, entry, actor) { const workspace = workspaceFor(line); if (workspace) workspace.henkatenEdited(entry, actor); else if (applyHenkatenEdit(state, entry)) commit(`Henkaten ${entry.status === 'void' ? 'voided' : 'edited'}: ${entry.category}`, actor); }
app.get('/api/henkaten-history', authenticate, lineAccess, henkatenEditor, (req, res) => { try { res.json(henkaten.list(req.line, String(req.query.from || ''), String(req.query.to || ''))); } catch (error) { res.status(400).json({ error: error.message }); } });
app.patch('/api/henkaten-history/:id', authenticate, lineAccess, henkatenEditor, (req, res) => { try { const entry = henkaten.edit(req.line, req.params.id, req.body || {}, req.user.name); henkatenChanged(req.line, entry, req.user.name); res.json(entry); } catch (error) { res.status(error.status || 400).json({ error: error.message }); } });
app.post('/api/henkaten-history/:id/void', authenticate, lineAccess, henkatenEditor, (req, res) => { try { const entry = henkaten.void(req.line, req.params.id, req.body?.reason, req.user.name); henkatenChanged(req.line, entry, req.user.name); res.json(entry); } catch (error) { res.status(error.status || 400).json({ error: error.message }); } });
app.get('/api/events', authenticate, lineAccess, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Connection', 'keep-alive'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
  listeners.add(res, { userId: req.user.id, token: digest(cookieToken(req)), line: req.line });
  req.on('close', () => listeners.remove(res));
});
// Step 1 of End shift: check the override password before the new-shift form opens. Wrong tries count towards the lock.
app.post('/api/shift-override/check', authenticate, lineAccess, (req, res) => {
  if (!canWrite(req.user) && req.user.role !== 'executive') return res.status(403).json({ error: 'This account is read-only.' });
  try { shiftOverride.check(req.line, req.body?.password); res.json({ ok: true }); } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/actions/:kind', authenticate, lineAccess, async (req, res) => {
  const kind = req.params.kind;
  if (kind === 'report' || kind === 'verify') { if (!canManage(req.user)) return res.status(403).json({ error: 'Management access is required.' }); }
  else if (!canWrite(req.user) && !(req.user.role === 'executive' && ['shift', 'shift-edit', 'restart-shift', 'end'].includes(kind))) return res.status(403).json({ error: 'This account is read-only.' });
  try {
    if (kind === 'restart-shift') {
      // Manual lines change here; live lines send one checksheet/shift_override to Python. The password is checked here and never stored.
      if (!['manual', 'live'].includes(req.workspace?.snapshot().mode)) throw new Error('End and start new shift is not available here.');
      const { overridePassword, ...body } = req.body || {}; shiftOverride.check(req.line, overridePassword); req.body = body;
    }
    if (kind === 'setup' && req.workspace?.snapshot().mode === 'manual' && modelSettings.hasSource(req.line)) {
      const catalog = await modelSettings.catalog(req.line);
      const model = catalog.models.find(item => item.name === req.body.model);
      if (!model) throw new Error('Select an active model from this line’s model list.');
      // The hourly target is the supervisor's own choice for the shift; only the cycle must match the sheet.
      if (req.body.cycle !== model.cycle) throw new Error('Model standards changed. Refresh the model list and select again.');
    }
    // Live lines with a Models link use that sheet list instead of the catalog file copied at setup.
    const sheetModels = kind === 'setup' && req.workspace?.snapshot().mode === 'live' && modelSettings.hasSource(req.line) ? (await modelSettings.catalog(req.line)).models : undefined;
    const selection = ['shift', 'shift-edit', 'restart-shift'].includes(kind) ? await shiftBoard.prepare(req.line, req.body) : null;
    shiftBoard.capture();
    if (req.workspace) { const result = req.workspace.action(kind, req.body, req.user.name, sheetModels); shiftBoard.save(req.line, req.body, selection); shiftBoard.capture(); return res.status(result.pending ? 202 : 200).json(result); }
    if (!['shift', 'henkaten'].includes(kind) && (!state.shift || state.shift.status !== 'active') && !['report', 'verify'].includes(kind)) throw new Error('Start an active shift first.');
    if (['condition', 'reject', 'adjust'].includes(kind) && !state.setup) throw new Error('Confirm model and lot setup first.');
    const payload = validate(kind, req.body);
    const result = demoAction(kind, payload, req.user.name); shiftBoard.save(req.line, req.body, selection); shiftBoard.capture(); return res.json(result);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
// PRS files come from the saved report snapshot, which late machine events keep up to date, so each download is current.
const prsPdf = createPrsPdf();
const savedReport = req => { const r = req.workspace ? req.workspace.report(req.params.id) : db.prepare('SELECT * FROM reports WHERE id=? AND line=?').get(req.params.id, req.line); if (!r) return null; const snapshot = JSON.parse(r.snapshot); return snapshot.shift?.id ? overlayIssues(snapshot, henkaten.forShift(req.line, snapshot.shift.id)) : snapshot; };
app.get('/api/reports/:id/prs.xlsx', authenticate, lineAccess, (req, res) => { const snapshot = savedReport(req); if (!snapshot) return res.status(404).json({ error: 'Report not found for this line.' }); try { const xlsx = buildPrsWorkbook(snapshot, req.line); res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', `attachment; filename="${prsFileName(snapshot, 'xlsx')}"`); res.send(xlsx); } catch (e) { console.error('PRS workbook failed:', e.message); res.status(500).json({ error: 'Could not build the PRS Excel file.' }); } });
// The PDF is the filled PRS form when LibreOffice is installed (Docker image); otherwise the plain system report.
app.get('/api/reports/:id/pdf', authenticate, lineAccess, async (req, res) => {
  const snapshot = savedReport(req); if (!snapshot) return res.status(404).json({ error: 'Report not found for this line.' });
  if (await prsPdf.ready()) try { const pdf = await prsPdf.convert(buildPrsWorkbook(snapshot, req.line, undefined, { pdf: true })); res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${prsFileName(snapshot, 'pdf')}"`); return res.send(pdf); } catch (e) { console.error('PRS PDF failed, sending the system report:', e.message); }
  renderReport(snapshot, res, req.params.id);
});
app.get('/api/users', authenticate, (req, res) => { if (!canManage(req.user)) return res.status(403).json({ error: 'Management access required.' }); res.json(db.prepare('SELECT * FROM users ORDER BY name').all().map(row => executiveUser(db, publicUser(row)))); });
app.post('/api/users', authenticate, (req, res) => {
  if (!canManage(req.user)) return res.status(403).json({ error: 'Management access required.' });
  try {
    const p = req.body; const username = requireText(p.username, 'Username', 40).toLowerCase(); if (!/^[a-z0-9._-]+$/.test(username)) throw new Error('Username can contain letters, numbers, dots, hyphens and underscores.');
    if (!roles.includes(p.role) || req.user.role !== 'developer' && ['developer', 'management'].includes(p.role)) throw new Error('You cannot assign this role.');
    if (typeof p.password !== 'string' || p.password.length < 12 || p.password.length > 200) throw new Error('Use a password of 12–200 characters.');
    const accountLines = new Set(configuredAccountLines());
    if (!Array.isArray(p.lines) || p.lines.some(line => !accountLines.has(line))) throw new Error('Select a configured account line.');
    if (p.role === 'executive' && !productionGroup(p.executiveGroup)) throw new Error('Choose an executive production group.');
    const lines = ['developer', 'executive'].includes(p.role) ? configuredAccountLines() : p.lines;
    db.prepare('INSERT INTO users(id,username,name,role,lines,password,executive_group) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), username, requireText(p.name, 'Name', 80), p.role, JSON.stringify(lines), hashPassword(p.password), p.role === 'executive' ? p.executiveGroup : null);
    commit(`Account created: ${username}`, req.user.name); res.status(201).json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message.includes('UNIQUE') ? 'That username already exists.' : e.message }); }
});
app.patch('/api/users/:id', authenticate, (req, res) => {
  if (!canManage(req.user)) return res.status(403).json({ error: 'Management access required.' });
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'You cannot change your own account here.' });
  if (req.user.role !== 'developer' && ['developer', 'management'].includes(user.role)) return res.status(403).json({ error: 'Only a developer can change this account.' });
  let transaction = false;
  try {
    const p = req.body;
    if (!p || !['name', 'username', 'role', 'lines', 'executiveGroup', 'password', 'active'].some(key => Object.hasOwn(p, key))) throw new Error('Specify account changes.');
    const name = p.name === undefined ? user.name : requireText(p.name, 'Name', 80);
    const username = p.username === undefined ? user.username : requireText(p.username, 'Username', 40).toLowerCase();
    if (!/^[a-z0-9._-]+$/.test(username)) throw new Error('Username can contain letters, numbers, dots, hyphens and underscores.');
    const role = p.role === undefined ? user.role : p.role;
    if (!roles.includes(role) || req.user.role !== 'developer' && ['developer', 'management'].includes(role)) throw new Error('You cannot assign this role.');
    const configured = configuredAccountLines();
    const selected = p.lines === undefined ? JSON.parse(user.lines) : p.lines;
    if (!Array.isArray(selected) || selected.some(line => !configured.includes(line))) throw new Error('Select a configured account line.');
    const lines = ['developer', 'executive'].includes(role) ? configured : [...new Set(selected)];
    const group = role === 'executive' ? (p.executiveGroup === undefined ? user.executive_group : p.executiveGroup) : null;
    if (role === 'executive' && !productionGroup(group)) throw new Error('Choose a valid executive production group.');
    if (p.active !== undefined && typeof p.active !== 'boolean') throw new Error('Specify an active flag.');
    const active = p.active === undefined ? user.active : Number(p.active);
    let password = user.password;
    if (p.password !== undefined && p.password !== '') {
      if (typeof p.password !== 'string' || p.password.length < 12 || p.password.length > 200) throw new Error('Use a password of 12–200 characters.');
      password = hashPassword(p.password);
    }
    db.exec('BEGIN'); transaction = true;
    db.prepare('UPDATE users SET name=?,username=?,role=?,lines=?,executive_group=?,active=?,password=? WHERE id=?').run(name, username, role, JSON.stringify(lines), group, active, password, user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    db.exec('COMMIT'); transaction = false;
    commit(`Account updated: ${username}`, req.user.name); res.json({ ok: true });
  } catch (error) {
    if (transaction) db.exec('ROLLBACK');
    res.status(400).json({ error: error.message.includes('UNIQUE') ? 'That username already exists.' : error.message });
  }
});

app.post('/api/integrations/events', (req, res) => {
  const config = machines.get(req.body?.line_code);
  if (mode === 'demo' || !config?.ingestToken || req.headers.authorization !== 'Bearer ' + config.ingestToken) return res.status(401).json({ error: 'Unauthorized.' });
  if (req.body.event_type === 'relay.heartbeat') { relays.heartbeat(config.line, req.body.payload); return res.json({ ok: true }); }
  try { const result = workspaceFor(config.line).ingest(req.body); relays.delivered(config.line); res.json(result); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

for (const line of configuredAccountLines()) workspaceFor(line);

let ticks = 0;
const interval = setInterval(() => {
  for (const workspace of manualWorkspaces.values()) workspace.tick();
  try { plannedStops.sweep(); } catch (error) { console.error('Planned stops:', error.message); }
  shiftBoard.capture();
  ticks++;
  if (mode === 'demo' && state.shift?.status === 'active') production.observe('ABB2', state.shift.id, { output: state.live.shiftActual }, { date: state.shift.date, shift: state.shift.shift, startAt: state.shift.startAt, endAt: state.shift.endAt, cycle: state.setup?.cycle, model: state.setup?.model, plan: state.setup?.plan });
  if (ticks % 3600 === 120) try { production.purge(); } catch (error) { console.error('Production log clean-up:', error.message); }
  if (ticks % 3600 === 140) try { logComments.purge(); } catch (error) { console.error('Comment clean-up:', error.message); }
  if (mode === 'demo' && state.pendingShift && Date.parse(state.pendingShift.startAt) <= Date.now()) { activateShift(state.pendingShift, 'Demo scheduler'); commit('Scheduled demo shift activated'); }
  if (mode === 'demo' && state.shift?.status === 'active' && state.shift.endAt && Date.parse(state.shift.endAt) <= Date.now() && state.timer.status === 'idle') demoAction('end', {}, 'Demo scheduler');
  if (mode === 'demo' && state.timer.status === 'running' && state.timer.targetMinutes > 0 && Date.now() - state.timer.startedAt >= state.timer.targetMinutes * 60000) { demoAction('timer', { action: 'stop' }, 'Demo timer'); }
  if (mode === 'demo' && state.shift?.status === 'active' && state.setup && state.live.mode === 'NORMAL' && ticks % 8 === 0) {
    if (state.live.slot !== slotNow()) { finalizeHour(); state.live.slot = slotNow(); }
    state.live.actual++; state.live.modelActual++; state.live.shiftActual++; state.live.plan = Math.max(state.live.plan, state.live.actual + 6); state.live.timestamp = new Date().toISOString(); commit();
  } else broadcast();
  if (backups && ticks % 60 === 30) backups.tick();
  if (ticks % 10 === 0) { db.prepare("UPDATE commands SET status='unconfirmed' WHERE status='pending' AND created_at < ?").run(new Date(Date.now() - 30000).toISOString()); }
}, 1000);
persist();
const dist = resolve('dist');
if (existsSync(dist)) { app.use(express.static(dist, { maxAge: '1h', setHeaders: (res, path) => { if (path.endsWith('sw.js') || path.endsWith('index.html') || path.endsWith('app-version.json')) res.setHeader('Cache-Control', 'no-cache'); } })); app.get('/{*path}', (req, res) => { if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Endpoint not found.' }); res.sendFile(resolve(dist, 'index.html')); }); }
app.use((error, _req, res, _next) => { console.error(error.message); res.status(400).json({ error: 'Invalid request.' }); });
const server = app.listen(Number(process.env.PORT || 3700), process.env.HOST || '127.0.0.1', () => console.log(`Production Digital (${mode}) on http://${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 3700}`));
function shutdown() { clearInterval(interval); clearInterval(pushTimer); for (const [res] of listeners.entries()) listeners.drop(res); for (const workspace of liveWorkspaces.values()) workspace.close(); server.close(() => { db.close(); process.exit(0); }); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
