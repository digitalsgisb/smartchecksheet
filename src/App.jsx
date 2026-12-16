import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Activity, CirclePause, Coffee, ListChecks, DatabaseBackup, FileSpreadsheet, ArrowDownToLine, ArrowRight, ArrowUpRight, Bell, Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp, ClipboardCheck, Clock3, Code2, Download, Expand, Eye, EyeOff, Factory, FileText, Gauge, LayoutDashboard, LogOut, Home, Menu, Monitor, MoreHorizontal, Play, Plus, Radio, Settings2, ScanFace, ShieldCheck, Smartphone, Square, Users, Wifi, WifiOff, Wrench, X, Zap, Package, GitBranch, Search, AlertTriangle, Minus, RefreshCw, Layers3, LoaderCircle, TrendingUp, History, Sun, Moon } from 'lucide-react';
import { api, setApiLine, lineUrl } from './api.js';
import ManualShiftFields from './ManualShiftFields.jsx';
import OvertimeChoice from './OvertimeChoice.jsx';
import { shiftOvertimeSummary } from './shiftOvertime.js';
import './workspace.css';
import './reports.css';
import { machineStatus } from './machineStatus.js';
import { RejectFields, DowntimeFields, DowntimeSaveButton, FourMFields } from './OperatorForms.jsx';
import HenkatenBoard from './HenkatenBoard.jsx';
import OeeWall from './OeeWall.jsx';
import InlineSetup from './InlineSetup.jsx';
import ShiftEndNotice from './ShiftEndNotice.jsx';
import Attendance from './Attendance.jsx';
import ExecutiveWorkspace from './ExecutiveWorkspace.jsx';
import OverviewShiftPlan from './OverviewShiftPlan.jsx';
import { productionGroups } from '../shared/productionGroups.js';
import { codedCategory, splitReason } from '../shared/downtimeCodes.js';
import WorkOrders from './WorkOrders.jsx';
import VerifyReminder from './VerifyReminder.jsx';
import AppsScriptSettings from './AppsScriptSettings.jsx';
import Backups from './Backups.jsx';
import LineLists from './LineLists.jsx';
import MachineConnections from './MachineConnections.jsx';
import Employees from './Employees.jsx';
import HeaderClock from './HeaderClock.jsx';
import FullscreenControl from './FullscreenControl.jsx';
import SelectOptions from './SelectOptions.jsx';
import SmoothSelect from './SmoothSelect.jsx';
import RestNotice, { RestCountdown } from './RestNotice.jsx';
import PlannedStopSheet, { PlannedStopNotice } from './PlannedStops.jsx';
import RestTimes from './RestTimes.jsx';
import { timerElapsedSeconds } from '../shared/restSchedule.js';
import './login.css';
import useAutoUpdates from './useAutoUpdates.js';
import { applyAppUpdate } from './appUpdate.js';
import { revalidateSession, confirmLogin, isSessionRejected } from './session.js';
import { Num, PageSkeleton, SlideGroup, Swap, morph, useIndicator } from './ui.jsx';
import TvRotation from './TvRotation.jsx';
import TvLive from './TvLive.jsx';
import OeeBoard from './OeeBoard.jsx';
import PrsSheet from './PrsSheet.jsx';
import TvShiftNotice from './TvShiftNotice.jsx';
import TvTimerSettings from './TvTimerSettings.jsx';
import ShiftHistory from './ShiftHistory.jsx';
import ProductionLog, { ProductionSummary } from './ProductionLog.jsx';
import HenkatenHistory from './HenkatenHistory.jsx';
import { tvRotation } from '../shared/tvTimers.js';
import { shiftGateMode, shiftSyncMode } from './shiftGate.js';
import { createLagCheck } from './streamLag.js';

const navigation = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'checksheet', label: 'Smart Checksheet', icon: ClipboardCheck },
  { id: 'live', label: 'Live Checksheet', icon: Radio },
  { id: 'production-log', label: 'Production Log', icon: TrendingUp },
  { id: 'oee', label: 'OEE', icon: Activity },
  { id: 'oee-wall', label: 'Overall Wall', icon: Gauge },
  { id: 'executive', label: 'Executive Workspace', icon: Users },
  { id: 'attendance', label: 'Attendance', icon: Users },
  { id: 'henkaten', label: '4M Board', icon: GitBranch },
  { id: 'board', label: 'TV Board', icon: Monitor },
  { id: 'work-orders', label: 'Work Orders', icon: Wrench },
  { id: 'reports', label: 'PDF Reports', icon: FileText },
  { id: 'history', label: 'Shift History', icon: Clock3 },
  { id: 'henkaten-history', label: 'Henkaten History', icon: History }
];
const categories = { man: { name: 'Man', icon: Users, subtitle: 'People & manpower' }, machine: { name: 'Machine', icon: Wrench, subtitle: 'Equipment & reliability' }, material: { name: 'Material', icon: Package, subtitle: 'Parts & incoming quality' }, method: { name: 'Method', icon: GitBranch, subtitle: 'Process & parameters' } };
const time = value => new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit' });
const dateLabel = value => new Date(`${value}T00:00:00+08:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const initials = name => name.split(' ').map(s => s[0]).slice(0, 2).join('');
const writingRoles = ['operator', 'management', 'developer'];
const managementRoles = ['management', 'developer'];
// Executive accounts and above: the Overview shift plan, phone reminders and the phone bottom bar.
const execAndAbove = user => ['executive', 'management', 'developer'].includes(user?.role);
// Phone bottom bar (executive accounts and above): a floating glass pill inside the safe area, the main pages one tap away, More opens the full menu.
// A frosted bubble sits behind the current page. Touching the bar brings up a clear glass bubble under the finger; it can be dragged and
// lands on the tab where the finger lifts. While pressed, only the bubble moves (direct style writes, no React renders); a new touch takes over mid-flight.
// More opens the menu and a second press closes it; while it is open the bubble rests on More. Team and the rest stay under More. Keyboard users get the plain buttons (a click with detail 0).
const tabPages = { overview: 'Overview', checksheet: 'Checksheet', attendance: 'Attendance', 'oee-wall': 'Overall Wall' }, tabIcons = { attendance: ScanFace };
function MobileTabs({ items, page, go, more, menuOpen }) {
  const tabs = Object.keys(tabPages).map(id => items.find(item => item.id === id)).filter(Boolean), ids = [...tabs.map(t => t.id), 'more'];
  const here = menuOpen ? 'more' : page, ref = useIndicator('[data-here]'), lens = useRef(null), press = useRef(null), landing = useRef(0);
  useEffect(() => () => clearTimeout(landing.current), []);
  const pick = id => id === 'more' ? more() : go(id, 'instant');
  const face = id => { const Icon = id === 'more' ? Menu : tabIcons[id] || tabs.find(t => t.id === id).icon; return <><Icon size={22} aria-hidden="true"/><span>{id === 'more' ? 'More' : tabPages[id]}</span></>; };
  // Geometry in the bar's padding box, read once per touch: tab width w, lens W x H (wider than a tab, taller than the bar).
  const measure = nav => {
    const box = nav.getBoundingClientRect(), cw = nav.clientWidth, ch = nav.clientHeight, pad = 5, w = (cw - pad * 2) / ids.length, h = ch - pad * 2, W = w * 1.2, H = h * 1.34;
    lens.current.style.width = `${W}px`; lens.current.style.height = `${H}px`;
    return { left: box.left + nav.clientLeft, cw, ch, pad, w, W, H, T: pad + h / 2 - H / 2 };
  };
  // Centre the bubble on x (clamped to the bar); returns the tab under it.
  const place = (g, x) => {
    const c = Math.max(g.pad + g.w / 2, Math.min(g.cw - g.pad - g.w / 2, x));
    lens.current.style.translate = `${c - g.W / 2}px ${g.T}px`;
    return Math.max(0, Math.min(ids.length - 1, Math.floor((c - g.pad) / g.w)));
  };
  const down = event => {
    if (event.button > 0) return;
    const nav = event.currentTarget, g = measure(nav), x = event.clientX - g.left;
    // Shrunk bar (page scrolled down): the tap opens that tab and the bar grows back, no bubble.
    if (document.documentElement.classList.contains('chrome-hidden')) { document.documentElement.classList.remove('chrome-hidden'); pick(ids[Math.max(0, Math.min(ids.length - 1, Math.floor((x - g.pad) / g.w)))]); return; }
    try { nav.setPointerCapture(event.pointerId); } catch { /* the press still works without capture */ }
    clearTimeout(landing.current); press.current = { id: event.pointerId, start: event.clientX, g };
    // A fresh touch starts the bubble on the current tab and glides it to the finger, so a tap moves it instead of making it jump.
    const from = ids.indexOf(here);
    if (!nav.dataset.press) { lens.current.style.transition = 'none'; place(g, from < 0 ? x : g.pad + g.w * (from + 0.5)); void lens.current.offsetWidth; lens.current.style.transition = ''; }
    place(g, x);
    nav.dataset.press = 'on';
  };
  const move = event => {
    const p = press.current, nav = event.currentTarget; if (!p || p.id !== event.pointerId) return;
    if (nav.dataset.press !== 'drag' && Math.abs(event.clientX - p.start) > 6) nav.dataset.press = 'drag';
    if (nav.dataset.press === 'drag') place(p.g, event.clientX - p.g.left);
  };
  const up = event => {
    const p = press.current, nav = event.currentTarget; if (!p || p.id !== event.pointerId) return; press.current = null;
    const index = place(p.g, event.clientX - p.g.left); nav.dataset.press = 'land'; place(p.g, p.g.pad + p.g.w * (index + 0.5)); pick(ids[index]);
    landing.current = setTimeout(() => { delete nav.dataset.press; }, 360);
  };
  const cancel = event => { if (press.current?.id !== event.pointerId) return; press.current = null; delete event.currentTarget.dataset.press; };
  return <nav ref={ref} className="mobile-tabs" aria-label="Main pages" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel}>
    <i className="mobile-tabs-blob" aria-hidden="true"/>
    {ids.map(id => <button key={id} type="button" data-here={here === id || undefined} aria-current={page === id ? 'page' : undefined} aria-expanded={id === 'more' ? menuOpen : undefined} onClick={event => { if (event.detail === 0) pick(id); }}>{face(id)}</button>)}
    <i ref={lens} className="mobile-tabs-lens" aria-hidden="true"/>
  </nav>;
}
function Brand({ small = false }) { return <div className={`brand ${small ? 'small' : ''}`}><img src="/favicon.svg" alt=""/><div><strong>Production Digital</strong></div></div>; }
function Badge({ children, type = 'neutral', dot = false }) { return <span className={`badge ${type}`}>{dot && <i/>}{children}</span>; }
function Empty({ icon: Icon = ClipboardCheck, title, text, children }) { return <div className="empty"><Icon size={34}/><h3>{title}</h3><p>{text}</p>{children}</div>; }
function Field({ label, children, className = '' }) { return <label className={`field ${className}`}><span>{label}</span>{children}</label>; }
function Select({ items, value, onChange, required = true, multiple = false, disabled = false }) { if (!multiple) return <SmoothSelect items={items} value={value} onChange={onChange} required={required} disabled={disabled}/>; return <select required={required} multiple={multiple} disabled={disabled} value={value} onChange={e => onChange(multiple ? [...e.target.selectedOptions].map(o => o.value) : e.target.value)}>{!multiple && <option value="">Select…</option>}<SelectOptions items={items}/></select>; }
function Stat({ icon: Icon, label, value, unit, note, accent = '' }) { return <article className={`stat-card ${accent}`}><div className="stat-head"><span>{label}</span><span className="stat-icon"><Icon size={18}/></span></div><div className="stat-value"><Num value={value}/><small>{unit}</small></div><div className="stat-note">{note}</div></article>; }
function SectionHead({ eyebrow, title, text, children }) { return <div className="section-head"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{title}</h2>{text && <p>{text}</p>}</div>{children}</div>; }

function Login({ onLogin, demo, error: initialError }) {
  const [error, setError] = useState(initialError || ''); const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  async function submit(e, isDemo = false) { e?.preventDefault(); setBusy(true); setError(''); try { const f = e ? Object.fromEntries(new FormData(e.target)) : {}; await api(isDemo ? '/auth/demo' : '/auth/login', f); const result = await confirmLogin(() => api('/auth/me')); onLogin(result.user); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  return <div className="login"><aside><Brand/><div className="login-message"><h1>Production<br/><em>Digital</em></h1><p>Checksheet, production records and 4M board.</p><div className="login-features"><span><ClipboardCheck/>Enter checksheet records</span><span><Radio/>View live production</span><span><ShieldCheck/>Access by role and line</span></div></div><span className="login-footer">DIGITAL TRANSFORMATION UNIT</span></aside><main><div className="login-form"><h2>Sign in</h2><p>Enter your username and password.</p><form onSubmit={submit}><Field label="Username"><input name="username" autoComplete="username" required placeholder="Your username"/></Field><div className="field login-password-field"><label htmlFor="login-password">Password</label><div className="login-password-input"><input id="login-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required placeholder="Your password"/><button type="button" className="login-password-toggle" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} aria-controls="login-password" title={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(value => !value)}><Swap id={showPassword}>{showPassword ? <><EyeOff size={20} aria-hidden="true"/><span>Hide</span></> : <><Eye size={20} aria-hidden="true"/><span>Show</span></>}</Swap></button></div></div>{error && <div className="form-error" role="alert">{error}</div>}<button className="btn primary full" disabled={busy}><Swap id={busy}>{busy ? 'Signing in…' : 'Sign in'}</Swap><ArrowRight size={18}/></button></form>{demo && <div className="demo-entry"><div><span/>LOCAL DEMO WORKSPACE<span/></div><button className="btn secondary full" disabled={busy} onClick={() => submit(null, true)}>Open demo<ArrowUpRight size={18}/></button><p>Sample ABB2 data. Production equipment is not connected.</p></div>}<div className="login-support"><ShieldCheck size={16}/>Access is managed by your administrator.</div></div></main></div>;
}

function Dashboard({ state, user, go, open, writable }) {
  const totalPlan = state.hourly.reduce((a, r) => a + r.plan, 0) + (state.shift?.status === 'active' ? state.live.plan : 0);
  const totalActual = state.hourly.reduce((a, r) => a + r.actual, 0) + (state.shift?.status === 'active' ? state.live.actual : 0);
  const attainment = totalPlan ? Math.round(totalActual / totalPlan * 100) : 0;
  const reject = state.rejects.reduce((a, r) => a + r.ng + r.loft, 0);
  const pending = state.issues.filter(i => i.status === 'pending').length;
  // Lines with a sensor show the Production Log charts; manual lines keep the checksheet's plan and actual chart.
  const sensor = ['live', 'demo'].includes(state.mode);
  return <>
    <div className="page-intro"><div><h1>Production overview</h1><p>{dateLabel(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()))}<span className="intro-extra"> · Output, rejects and shift details.</span></p></div><div className="title-actions intro-cta"><button className="btn primary" onClick={() => go(writable ? 'checksheet' : 'live')}>{writable ? 'Open Smart Checksheet' : 'View live checksheet'}<ArrowRight size={18}/></button></div></div>
    {execAndAbove(user) && <OverviewShiftPlan line={state.line}/>}
    <div className="stat-grid"><Stat icon={Package} label="Production output" value={totalActual.toLocaleString()} unit="pcs" note={`${totalPlan.toLocaleString()} pcs planned · current record`}/><Stat icon={Activity} label="Target reached" value={attainment} unit="%" accent="green" note="Actual output against available-time plan"/><Stat icon={AlertTriangle} label="Open 4M problems" value={pending} unit={pending === 1 ? 'issue' : 'issues'} accent={pending ? 'amber' : ''} note={pending ? 'Needs your team’s attention' : 'All reported changes resolved'}/><Stat icon={ShieldCheck} label="After-forming rejects" value={reject} unit="pcs" note="NG + loft layer · metres tracked separately"/></div>
    {sensor && <ProductionSummary line={state.line} shiftId={state.shift?.id} go={go}/>}
    <div className={`dashboard-columns${sensor ? ' sensor' : ''}`}>{!sensor && <section className="panel production-panel"><SectionHead title="Hourly output" text="Plan and actual output from the checksheet."><div className="chart-legend"><span><i/>Plan</span><span><i/>Actual</span></div></SectionHead><ProductionChart rows={state.hourly} live={state.shift?.status === 'active' ? state.live : null}/><div className="panel-footer"><span/><button className="text-btn" onClick={() => go('live')}>View full record<ArrowUpRight size={16}/></button></div></section>}<section className="panel shift-panel"><div className="panel-title"><h2>{state.shift?.shift ? `${state.shift.shift} shift` : 'No shift'}</h2>{state.shift?.status === 'active' && <Badge type="success" dot>Active</Badge>}</div><p className="shift-working"><Clock3 size={16}/>{state.shift?.workingTime || 'Start a shift to begin'}</p><div className="model-block"><span>CURRENT MODEL</span><strong>{state.setup?.model || 'Awaiting setup'}</strong><span>LOT <b>{state.setup?.lot || '—'}</b></span></div><Person name={state.shift?.supervisor || 'Not assigned'} title="Supervisor"/><Person name={state.shift?.leader || 'Not assigned'} title="Line leader"/><button className="btn secondary full" onClick={() => go('checksheet')}>Shift workspace<ArrowRight size={16}/></button></section></div>
    <SectionHead title="Pages"/>
    <div className="workspace-grid">{navigation.filter(n => n.id !== 'overview').map(({ id, label, icon: Icon }, index) => <button className="workspace-card" key={id} onClick={() => go(id)}><span className={`workspace-icon tone-${index}`}><Icon size={25}/></span><ArrowUpRight className="workspace-arrow" size={19}/><h3>{label}</h3><p>{{ overview: 'View output, shifts and open issues.', checksheet: 'Manage setup, checks and production entries.', live: 'View this line’s saved production record.', henkaten: 'Track changes across the four Ms.', board: 'Show the 4M board, live checksheet and OEE on the line TV.', oee: 'Live OEE, machine times and recent shifts.', 'work-orders': 'Issue and track maintenance jobs in Sugihara CMMS.', reports: 'Generate, preview and download shift records.', history: 'Everything sent to and reported by the line, by date.', 'production-log': 'When each piece came out, hour by hour.', 'henkaten-history': 'Every 4M entry. Correct or void a wrong one.' }[id]}</p></button>)}</div>
    <section className="oee-note"><Activity size={23}/><div><strong>OEE dashboard</strong><p>Live OEE, machine times and recent shifts for this line.</p></div><button className="btn secondary" onClick={() => go('oee')}>Open OEE<ArrowUpRight size={16}/></button>{state.oeeUrl && <a className="btn secondary" href={state.oeeUrl} target="_blank" rel="noreferrer">Grafana<ArrowUpRight size={16}/></a>}</section>
  </>;
}
function Person({ name, title }) { return <div className="person"><span className="avatar">{initials(name)}</span><div><strong>{name}</strong>{title && <span>{title}</span>}</div></div>; }
function ProductionChart({ rows, live }) {
  const chartRows = [...rows.slice(-7), ...(live ? [{ slot: live.slot, plan: live.plan, actual: live.actual, isLive: true }] : [])];
  const max = Math.max(100, ...chartRows.map(r => Math.max(r.plan, r.actual)));
  if (!chartRows.length) return <Empty title="Production will appear here" text="Hourly records are finalized by the line service."/>;
  return <div className="chart"><div className="chart-scale">{[max, Math.round(max * .75), Math.round(max * .5), Math.round(max * .25), 0].map((n, i) => <span key={i}>{n}</span>)}</div><div className="chart-plot"><div className="chart-grid">{[0, 1, 2, 3, 4].map(i => <i key={i}/>)}</div><div className="chart-bars">{chartRows.map((r, i) => <div className="chart-column" key={r.id || `live-${i}`}><div className="bar-pair"><div className="bar plan" style={{ height: `${r.plan / max * 100}%` }} title={`Plan: ${r.plan}`}/><div className="bar actual" style={{ height: `${r.actual / max * 100}%` }} title={`Actual: ${r.actual}`}><span>{r.actual}</span></div></div><span className="chart-label">{r.slot?.split('-')[0]}{r.isLive && <i/>}</span></div>)}</div></div></div>;
}

function ChecksheetTimer({ timer, serverTime, connected, open, paused = false }) {
  const serverOffset = useMemo(() => serverTime - Date.now(), [serverTime]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (timer.status !== 'running') return;
    const interval = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(interval);
  }, [timer.status]);
  // Time paused for fixed rest does not count (shared/restSchedule.js).
  const elapsed = timerElapsedSeconds(timer, now + serverOffset);
  const seconds = Math.floor(timer.targetMinutes > 0 ? Math.max(0, timer.targetMinutes * 60 - elapsed) : elapsed);
  const label = !connected ? 'Last known timer' : paused && timer.status === 'running' ? 'Paused for rest' : timer.status === 'running' ? 'Timer running' : 'Timer stopped';
  return <button type="button" className={'checksheet-timer timer-' + timer.status + (paused && timer.status === 'running' ? ' timer-paused' : '')} onClick={() => open('timer')} aria-label={'Open downtime. ' + label.toLowerCase()}>
    <span className="checksheet-timer-label"><Clock3 size={19}/>{label}</span>
    <span className="checksheet-timer-digits" role="timer" aria-live="off">{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</span>
    <span className="checksheet-timer-link">Open downtime<ChevronRight size={18}/></span>
  </button>;
}
// The "no active shift" popup. After Start new shift it follows the request: waiting for the line, then success or a clear failure.
function ShiftGate({ mode, line, scheduled, canStart, onStart }) {
  const copy = {
    idle: { icon: <Clock3 size={44}/>, title: 'No active shift', text: !canStart ? 'An operator or leader needs to start a shift. Records can be entered after that.' : scheduled ? `${scheduled} shift is scheduled. Start it now, or wait for its start time.` : 'Start a shift to begin entering records.' },
    waiting: { icon: <LoaderCircle className="shift-gate-spin" size={44}/>, title: 'Starting shift…', text: `Waiting for ${line} to confirm. This can take a few seconds.` },
    slow: { icon: <LoaderCircle className="shift-gate-spin" size={44}/>, title: 'Still starting…', text: `${line} has not answered yet. Check the machine is on. This updates by itself.` },
    success: { icon: <Check size={48}/>, title: 'Shift started', text: 'You can enter records now.' },
    failed: { icon: <AlertTriangle size={44}/>, title: 'Shift not started', text: 'The machine refused the shift. Check it, then try again.' }
  }[mode];
  const button = mode === 'failed' || mode === 'slow' || mode === 'idle' && canStart, loading = mode === 'waiting' || mode === 'slow';
  // The icon blurs from the spinner into the check (or warning); waiting → slow keeps the same spinner so it never restarts.
  return <div className={`shift-gate gate-${mode}`}><section className="shift-gate-card" role="dialog" aria-modal="true" aria-labelledby="shift-gate-title" aria-busy={loading}><span className="shift-gate-icon"><Swap id={loading ? 'loading' : mode}>{copy.icon}</Swap></span><Swap id={mode}><h2 id="shift-gate-title">{copy.title}</h2><p role="status">{copy.text}</p></Swap>{button && <button className={`btn ${mode === 'slow' ? 'secondary' : 'primary'} shift-gate-start`} autoFocus={mode !== 'slow'} onClick={onStart}><Play size={26}/>{mode === 'idle' ? 'Start new shift' : 'Try again'}</button>}</section></div>;
}
// The shift request's live status, on every page: a spinner until the line confirms, then it blurs into a check.
function ShiftSync({ mode, line, onDismiss }) {
  const copy = { waiting: ['Starting shift…', `Waiting for ${line}`], slow: ['Still starting…', `${line} has not answered yet`], success: ['Shift started', line], scheduled: ['Shift scheduled', `${line} starts it on time`], failed: ['Shift not started', `${line} refused it`] }[mode];
  const loading = mode === 'waiting' || mode === 'slow';
  return <div className={`toast shift-sync sync-${mode}`} role="status" aria-live="polite" aria-busy={loading}><span className="shift-sync-icon"><Swap id={loading ? 'loading' : mode}>{loading ? <LoaderCircle size={22} className="shift-gate-spin"/> : mode === 'failed' ? <AlertTriangle size={22}/> : <Check size={22}/>}</Swap></span><span className="shift-sync-text"><Swap id={mode}><b>{copy[0]}</b><small>{copy[1]}</small></Swap></span>{!loading && mode === 'failed' && <button aria-label="Dismiss" onClick={onDismiss}><X size={17}/></button>}</div>;
}
function Checksheet({ state, user, open, action, writable, shiftWritable = writable, go, connected, modalOpen = false, shiftRequest = null, clearShiftRequest = () => {}, openStops = () => {} }) {
  const [adjustReason, setAdjustReason] = useState('');
  const [extra, setExtra] = useState(null);
  const closeExtra = () => morph(() => setExtra(null), 'back');
  useEffect(() => {
    const escape = event => { if (event.key === 'Escape') setExtra(null); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  const active = state.shift?.status === 'active';
  // The request, its timeout and when it is forgotten live in App (useShiftSync), shared with the status toast.
  const shiftCommand = shiftRequest && state.commands.find(c => c.id === shiftRequest.id);
  // Fixed rest wins over everything on the banner; a running downtime timer shows beside it, paused.
  const resting = state.live?.mode === 'REST';
  const machine = resting ? { key: 'rest', label: 'Rest' } : state.mode === 'manual' ? { key: state.timer.status === 'running' ? 'down' : 'manual', label: state.timer.status === 'running' ? 'Recorded downtime' : 'Manual recording' } : machineStatus(state.live, connected, state.timer);
  const rejectPieces = state.rejects.reduce((sum, record) => sum + Number(record.ng || 0) + Number(record.loft || 0), 0);
  const tasks = [
    { kind: 'condition', label: 'Check parameters', help: 'Temperature, time and glue', icon: Settings2 },
    { kind: 'reject', label: 'Enter reject', help: 'Reject length or quantity', icon: AlertTriangle },
    { kind: 'timer', label: 'Record downtime', help: 'Start / stop timer or enter minutes', icon: Clock3 },
    { kind: 'henkaten', label: 'Report 4M change', help: 'Man, Machine, Material or Method', icon: GitBranch }
  ];
  const operator = user.role === 'operator';
  const gateMode = shiftGateMode({ request: shiftRequest, active, pendingShift: state.pendingShift, command: shiftCommand, timedOut: shiftRequest?.timedOut });
  const showGate = operator && (gateMode === 'success' || !active && !modalOpen);
  return <div className="operator-checksheet reference-checksheet">
    {showGate && <ShiftGate mode={gateMode} line={state.line} scheduled={state.pendingShift?.shift} canStart={shiftWritable} onStart={() => { clearShiftRequest(); open('shift'); }}/>}
    <section className={`machine-status-banner machine-${machine.key} ${state.timer.status !== 'idle' || resting ? 'has-timer' : ''}`} role={state.timer.status === 'idle' ? 'status' : undefined}><strong><Swap id={machine.key}>{resting ? 'REST' : state.mode === 'manual' ? machine.label.toUpperCase() : machine.key === 'planned' ? 'PLANNED STOP' : machine.key === 'change' ? 'MODEL CHANGE' : `MACHINE ${machine.label.toUpperCase()}`}</Swap></strong>{state.timer.status !== 'idle' && <ChecksheetTimer timer={state.timer} serverTime={state.serverTime} connected={connected} open={open} paused={resting}/>}{resting && <RestCountdown rests={state.rests} serverTime={state.serverTime}/>}</section>
    <div className="reference-title"><h1>{state.line} Checksheet</h1><span>{state.shift ? dateLabel(state.shift.date) : state.line}</span></div>
    {['executive', 'display'].includes(user.role) && <div className="notice"><ShieldCheck size={20}/>{user.role === 'executive' ? 'You can edit shift details. An operator or leader enters production records.' : 'View only. An operator or leader enters records.'}</div>}
    <section className="reference-shift"><div><strong>{active ? `${state.shift.shift} shift · ${state.shift.overtime ? 'WITH OT' : 'NO OT'}` : 'No active shift'}</strong><span>{state.shift?.workingTime || 'Start a shift to begin'}{state.pendingShift ? ` · Next: ${state.pendingShift.shift}` : ''}</span></div><button className="btn secondary" onClick={() => active ? morph(() => setExtra('shift'), 'open') : open('shift')} disabled={!active && !shiftWritable}>{active ? 'Shift details' : 'Start shift'}</button>{active && <button className="btn secondary stops-btn" onClick={openStops}><CirclePause size={19}/>Planned stops{(state.bookings || []).filter(b => !b.cancelledAt && b.to > (state.serverTime || Date.now())).length ? ` (${(state.bookings || []).filter(b => !b.cancelledAt && b.to > (state.serverTime || Date.now())).length})` : ''}</button>}{active && <button className="btn secondary" disabled={!shiftWritable} onClick={() => open('shift')}>Next shift</button>}</section>
    <div className="reference-people"><Detail label="Supervisor" value={state.shift?.supervisor}/><Detail label="Line leader" value={state.shift?.leader}/></div>
    <InlineSetup state={state} action={action} writable={writable} active={active}/>
    <div className="reference-cycles"><Detail label="Standard cycle (min / piece)" value={state.setup?.cycle ?? '—'}/><div className={state.setup && Number(state.live.cycle) > Number(state.setup.cycle) ? 'cycle-slow' : ''}><Detail label="Current cycle (min / piece)" value={Number(state.live.cycle || 0).toFixed(2)}/></div></div>
    <div className="reference-counts"><div><span>Shift output</span><strong><Num value={state.live.shiftActual}/><small> pcs</small></strong></div><div className="reject-count"><span>Rejects (NG + loft)</span><strong><Num value={rejectPieces}/><small> pcs</small></strong></div><div><span>This hour</span><strong><Num value={state.live.actual}/><small> pcs</small></strong></div>{state.live.waterjet != null && <div className="waterjet-count"><span>Total waterjet</span><strong><Num value={state.live.waterjet}/><small> pcs</small></strong></div>}{state.live.forming != null && <div className="forming-count"><span>Total forming</span><strong><Num value={state.live.forming}/><small> pcs</small></strong></div>}</div>
    {!active ? <p className="operator-help">Start a shift to enter records.</p> : !state.setup && <p className="operator-help">Set a model and lot before entering records.</p>}
    <div className="operator-task-grid">{tasks.map(({ kind, label, help, icon: Icon }) => <button key={kind} aria-label={`${label}. ${help}`} className={`operator-task task-${kind}`} disabled={!writable || !active || ['condition', 'reject'].includes(kind) && !state.setup} onClick={() => kind === 'henkaten' ? go('henkaten') : open(kind)}><Icon size={28}/><span><strong>{label}</strong><small>{help}</small></span><ChevronRight size={22}/></button>)}</div>
    <div className="operator-view-buttons"><button className="btn secondary" onClick={() => go('live')}><FileText size={20}/>View checksheet</button><button className="btn secondary" onClick={() => go('henkaten')}><GitBranch size={20}/>View 4M board</button><button className="btn secondary" disabled={!writable || !active || !state.setup} onClick={() => morph(() => setExtra('count'), 'open')}><Plus size={20}/>Correct count</button></div>
    {extra && <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) closeExtra(); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="operator-extra-title"><header><h2 id="operator-extra-title">{extra === 'shift' ? 'Shift details' : 'Correct output count'}</h2><button className="icon-btn" aria-label="Close dialog" onClick={closeExtra}><X size={22}/></button></header><div className="modal-body">{extra === 'shift' ? <><div className="detail-grid"><Detail label="Production date" value={dateLabel(state.shift.date)}/><Detail label="Working hours" value={state.shift.workingTime}/><Detail label="Supervisor" value={state.shift.supervisor}/><Detail label="Line leader" value={state.shift.leader}/><Detail label="Forming operators" value={state.shift.forming?.join(', ')}/><Detail label="Waterjet operators" value={state.shift.waterjet?.join(', ')}/><Detail label="Assembly operators" value={state.shift.assembly?.join(', ')}/><Detail label="Quality inspector" value={state.shift.quality}/></div>{['manual', 'live'].includes(state.mode) && active && shiftWritable && <button className="btn primary" onClick={() => { setExtra(null); open('shift-edit'); }}>Edit shift details</button>}{state.mode === 'demo' && active && shiftWritable && <div className="demo-end"><span>Demo only</span><button className="text-btn danger" onClick={() => { setExtra(null); open('end'); }}>End shift</button></div>}{['manual', 'live'].includes(state.mode) && active && shiftWritable && <div className="demo-end"><span>Password needed</span><button className="text-btn danger" onClick={() => { setExtra(null); open('restart-shift'); }}>End shift</button></div>}</> : <><p>Enter a reason. Then add or remove one piece.</p><div className="adjust-row"><input aria-label="Count adjustment reason" placeholder="Enter reason" value={adjustReason} onChange={e => setAdjustReason(e.target.value)}/><button className="btn secondary" disabled={!writable || !active || !state.setup || !adjustReason.trim()} onClick={() => action('adjust', { adjust: -1, reason: adjustReason })}><Minus size={20}/>Remove 1</button><button className="btn secondary" disabled={!writable || !active || !state.setup || !adjustReason.trim()} onClick={() => action('adjust', { adjust: 1, reason: adjustReason })}><Plus size={20}/>Add 1</button></div></>}</div><footer><button className="btn secondary" onClick={closeExtra}>Close</button></footer></section></div>}
  </div>;
}
function Detail({ label, value }) { return <div className="detail"><span>{label}</span><strong>{value || '—'}</strong></div>; }
function PageTitle({ title, text, children }) { return <div className="page-intro"><div><h1>{title}</h1><p>{text}</p></div><div className="title-actions">{children}</div></div>; }

function LiveChecksheet({ state, open, tv, manage, action }) {
  const [tab, setTab] = useState('prs');
  const tabs = [['prs', 'PRS sheet'], ['rejects', 'Rejects'], ['downtime', 'Downtime log'], ['parameters', 'Parameters']];
  const rows = [...state.hourly, ...(state.shift?.status === 'active' && state.setup ? [{ id: 'live', slot: state.live.slot, model: state.setup.model, lot: state.setup.lot, plan: state.live.plan, actual: state.live.actual, restMinutes: '—', live: true }] : [])];
  return <><PageTitle title="Live Checksheet" text={state.shift?.id || 'Awaiting shift'}>{!state.connected && <Badge type="amber" dot>Stale data</Badge>}</PageTitle>
    <div className="stat-grid"><Stat icon={Package} label="Shift output" value={state.live.shiftActual} unit="pcs" note={`${state.mode === 'manual' ? 'Manually recorded' : 'Machine count'} · all model segments`}/><Stat icon={AlertTriangle} label="NG + loft rejects" value={state.rejects.reduce((n, r) => n + r.ng + r.loft, 0)} unit="pcs" note="After-forming pieces"/><Stat icon={Clock3} label="Logged downtime" value={state.downtime.reduce((n, r) => n + Number(r.duration || 0), 0)} unit="min" note="All downtime categories"/><Stat icon={CheckCheck} label="Verification" value={`${new Set(state.verification.filter(v => v.hour).map(v => v.hour)).size} / ${new Set([...rows.map(r => r.slot), ...state.downtime.map(d => d.slot)].filter(Boolean)).size}`} unit="hours" note={state.verification.filter(v => !v.hour).at(-1) ? `Shift ${state.verification.filter(v => !v.hour).at(-1).status === 'verified' ? 'verified' : 'issue'} by ${state.verification.filter(v => !v.hour).at(-1).actor}` : 'Hours signed by SPV'}/></div>
    <section className="panel record-panel"><SlideGroup className="record-tabs slide-underline" role="tablist" selector="button.active">{tabs.map(([t, label]) => <button role="tab" aria-selected={tab === t} key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label}<span>{t === 'prs' ? rows.length : state[t]?.length || 0}</span></button>)}</SlideGroup>{tab === 'prs' && <PrsSheet state={state} rows={rows} manage={manage} tv={tv} open={open} action={action}/>}<div className="table-scroll">{tab === 'rejects' && <table><thead><tr><th>Hour</th><th>Slab (m)</th><th>Return roll (m)</th><th>NG (pcs)</th><th>Loft (pcs)</th><th>Code / remarks</th><th>Recorded by</th></tr></thead><tbody>{state.rejects.map(r => <tr key={r.id}><td>{r.slot}</td><td>{r.slab}</td><td>{r.returnRoll}</td><td>{r.ng}</td><td>{r.loft}</td><td>{r.code}<small className="cell-note">{r.remarks}</small></td><td>{r.actor}</td></tr>)}</tbody></table>}{tab === 'downtime' && <table><thead><tr><th>Hour</th><th>Category</th><th>Code</th><th>Reason</th><th>Duration</th><th>Action taken</th><th>Recorded by</th></tr></thead><tbody>{state.downtime.map(r => <tr key={r.id}><td>{r.slot}</td><td>{r.category}</td><td className="strong">{splitReason(r).code || '—'}</td><td>{splitReason(r).description}</td><td>{r.duration} min</td><td>{r.action}</td><td>{r.actor}</td></tr>)}</tbody></table>}{tab === 'parameters' && <table><thead><tr><th>Model</th><th>Heating / cooling</th><th>Shuttle / waterjet</th><th>RH / CTR / LH</th><th>Glue STD / ACT</th><th>Recorded by</th></tr></thead><tbody>{state.parameters.map(r => <tr key={r.id}><td>{r.model}</td><td>{r.heating} / {r.cooling} s</td><td>{r.shuttle} / {r.waterjet}</td><td>{r.rh} / {r.ctr} / {r.lh} °C</td><td>{r.glueStd} / {r.glueActual} g</td><td>{r.actor}</td></tr>)}</tbody></table>}</div>{tab !== 'prs' && !state[tab]?.length && <Empty title="No records yet" text="Saved entries will appear here automatically."/>}<div className="panel-footer"><span><Radio size={15}/>{state.mode === 'demo' ? 'Demo record' : state.mode === 'manual' ? 'Manual production record' : 'Machine data'} · Updated {time(state.updatedAt)} MYT</span></div></section>
  </>;
}

function Henkaten(props) { return <HenkatenBoard {...props} categories={categories}/>; }

const reportShiftPattern = /^(\d{4})(\d{2})(\d{2})-(Day|Night)-(.+?)(?:-R(\d+))?$/i;
function reportInfo(r) { const m = String(r.shiftId || '').match(reportShiftPattern); const created = new Date(r.createdAt); const date = m ? `${m[1]}-${m[2]}-${m[3]}` : (Number.isNaN(created.getTime()) ? '' : created.toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' })); const shift = m ? (m[4].toLowerCase() === 'night' ? 'Night' : 'Day') : ''; return { ...r, date, shift, revision: m?.[6] ? Number(m[6]) : 0, sortKey: `${date}|${shift === 'Night' ? 1 : 0}|${String(m?.[6] || 0).padStart(3, '0')}|${r.createdAt}`, dateText: date ? date.split('-').reverse().join('/') : 'Unknown date', createdText: Number.isNaN(created.getTime()) ? '' : created.toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) }; }
function Reports({ state, open, manage }) {
  const [search, setSearch] = useState(''); const [date, setDate] = useState(''); const [shift, setShift] = useState(''); const [sort, setSort] = useState('newest'); const [viewing, setViewing] = useState(null);
  const all = useMemo(() => state.reports.map(reportInfo), [state.reports]);
  const reports = useMemo(() => all.filter(r => r.shiftId.toLowerCase().includes(search.trim().toLowerCase()) && (!date || r.date === date) && (!shift || r.shift === shift)).sort((a, b) => sort === 'oldest' ? a.sortKey.localeCompare(b.sortKey) : b.sortKey.localeCompare(a.sortKey)), [all, search, date, shift, sort]);
  const filtered = search || date || shift;
  useEffect(() => { if (!viewing) return undefined; const onKey = e => { if (e.key === 'Escape') setViewing(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [viewing]);
  return <><PageTitle title="PDF Reports" text="Create, view or download a shift report."><button className="btn primary" disabled={!manage || !state.shift} onClick={() => open('report')}><Plus size={17}/>Generate report</button></PageTitle><div className="notice"><FileText size={18}/>Reports show the data saved at the time of creation.</div><section className="panel report-board"><div className="report-filters"><label className="field report-search"><span>Search</span><div className="search-input"><Search size={17}/><input aria-label="Search reports" placeholder="Shift ID…" value={search} onChange={e => setSearch(e.target.value)}/></div></label><label className="field"><span>Production date</span><input type="date" value={date} onChange={e => setDate(e.target.value)}/></label><label className="field"><span>Shift</span><select value={shift} onChange={e => setShift(e.target.value)}><option value="">All shifts</option><option value="Day">Day</option><option value="Night">Night</option></select></label><label className="field"><span>Sort dates</span><select value={sort} onChange={e => setSort(e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>{filtered && <button className="btn secondary report-clear" onClick={() => { setSearch(''); setDate(''); setShift(''); }}><X size={17}/>Clear</button>}</div><p className="report-count">{reports.length} of {all.length} report{all.length === 1 ? '' : 's'}</p>{reports.length ? <div className="report-cards">{reports.map(r => <article key={r.id} className={`report-card shift-${(r.shift || 'none').toLowerCase()}`}><header><div><h3>{r.dateText}</h3><span className={`report-shift ${r.shift === 'Night' ? 'night' : 'day'}`}>{r.shift === 'Night' ? <Moon size={15}/> : <Sun size={15}/>}{r.shift || 'Shift'}</span>{r.revision > 0 && <span className="report-rev">Revision {r.revision}</span>}</div><span className="pdf-icon"><FileText size={22}/><small>PDF</small></span></header><p className="report-id">{r.shiftId}</p><p className="report-meta"><Clock3 size={14}/>Created {r.createdText}<span>·</span>Version {r.id.slice(0, 8)}</p><div className="report-card-actions"><button className="btn primary" onClick={() => setViewing(r)}><Eye size={18}/>View PDF</button><a className="btn secondary" href={lineUrl(`/reports/${r.id}/prs.xlsx`, state.line)} download><FileSpreadsheet size={17}/>Excel</a></div></article>)}</div> : <Empty icon={FileText} title={filtered ? 'No matching reports' : 'No reports'} text={filtered ? 'Change the filters or press Clear.' : 'Generate a report from the current shift to get started.'}/>}</section>{viewing && <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) setViewing(null); }}><section className="modal pdf-modal" role="dialog" aria-modal="true" aria-labelledby="pdf-modal-title"><header><div><span className="eyebrow">{viewing.dateText} · {viewing.shift || 'Shift'}{viewing.revision > 0 ? ` · Revision ${viewing.revision}` : ''}</span><h2 id="pdf-modal-title">{viewing.shiftId}</h2></div><div className="pdf-modal-actions"><a className="btn secondary" href={lineUrl(`/reports/${viewing.id}/pdf`, state.line)} target="_blank" rel="noreferrer"><Download size={17}/>Open / download</a><a className="btn secondary" href={lineUrl(`/reports/${viewing.id}/prs.xlsx`, state.line)} download><FileSpreadsheet size={17}/>Excel</a><button className="icon-btn" aria-label="Close PDF" onClick={() => setViewing(null)}><X size={22}/></button></div></header><iframe title="Production record PDF preview" src={lineUrl(`/reports/${viewing.id}/pdf`, state.line)}/><p className="hint">If the PDF does not show on your tablet, press Open / download.</p></section></div>}</>;
}

function UserManagement({ user, notify, open, refreshUsers, users }) {
  const [optimistic, setOptimistic] = useState({});
  // Show the change at once. Clearing it when the server answers also rolls back a failed change.
  async function patch(u, change, done) { setOptimistic(old => ({ ...old, [u.id]: change })); try { await api(`/users/${u.id}`, change, 'PATCH'); await refreshUsers(); notify(done); } catch (e) { notify(e.message, true); } finally { setOptimistic(({ [u.id]: finished, ...rest }) => rest); } }
  return <><PageTitle title="User Management" text="Add accounts and select their line access."><button className="btn primary" onClick={() => open('user')}><Plus size={17}/>Add account</button></PageTitle><div className="role-grid">{[{ name: 'Operator', text: 'Production entry and Henkaten updates', icon: ClipboardCheck }, { name: 'Executive', text: 'Production visibility, shift planning and line assignments', icon: Activity }, { name: 'Management', text: 'Verification, reports and operator accounts', icon: ShieldCheck }, { name: 'Developer', text: 'All account roles and administration', icon: Code2 }, { name: 'Display', text: 'Read-only access for TV screens', icon: Monitor }].map(r => <div className="role-card" key={r.name}><r.icon size={22}/><strong>{r.name}</strong><p>{r.text}</p></div>)}</div><section className="panel"><SectionHead title={users ? `Accounts (${users.length})` : 'Accounts'}/>{!users ? <PageSkeleton variant="rows" label="Loading accounts"/> : <div className="table-scroll"><table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Line access</th><th>Status</th><th>Action</th></tr></thead><tbody>{users.map(saved => { const pending = saved.id in optimistic, u = { ...saved, ...optimistic[saved.id] }, locked = pending || u.id === user.id || user.role !== 'developer' && ['developer', 'management'].includes(u.role); return <tr key={u.id} className={pending ? 'row-pending' : ''} aria-busy={pending}><td><Person name={u.name} title={u.id === user.id ? 'Your account' : ''}/></td><td>{u.username}</td><td>{u.role}{u.role === 'executive' && <SmoothSelect ariaLabel={`Executive group for ${u.name}`} items={[{ value: '', label: 'Group not assigned' }, ...productionGroups.map(g => ({ value: g.id, label: g.label }))]} value={u.executiveGroup || ''} disabled={pending} onChange={value => { if (value && value !== u.executiveGroup) patch(saved, { executiveGroup: value }, 'Executive group updated. This user must sign in again.'); }}/>}</td><td>{u.role === 'developer' ? 'All configured lines (' + u.lines.join(', ') + ')' : u.lines.join(', ') || 'No lines assigned'}</td><td><Badge type={u.active ? 'success' : 'neutral'} dot><Swap id={u.active}>{u.active ? 'Active' : 'Disabled'}</Swap></Badge></td><td><button className="text-btn" disabled={locked} onClick={() => open('user', saved)}>Edit</button>{' · '}<button className="text-btn" disabled={locked} onClick={() => patch(saved, { active: !saved.active }, `Account ${saved.active ? 'disabled' : 'enabled'}.`)}><Swap id={u.active}>{u.active ? 'Disable' : 'Enable'}</Swap></button></td></tr>; })}</tbody></table></div>}</section><div className="notice"><Layers3 size={18}/>Attendance follows account line access: ABB2 → FC Line 1; ABB3 → FC Line 3; ABB7 → Mini Forming. FC Line 2 is unassigned and ABB4 is retired. Each line has independent checksheet records. Machine commands are commissioned separately.</div></>;
}

function EntryModal({ kind, preset, state, user, close, action, onUserCreated, fullPage = false, readOnly = false }) {
  const serverOffset = useMemo(() => state.serverTime - Date.now(), [state.serverTime]);
  const s = state.shift;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
  const defaults = {
    shift: { date: today, shift: 'Day', overtime: null, supervisor: '', leader: '', forming: [], waterjet: [], assembly: [], quality: '' },
    'shift-edit': { ...s, expectedShiftId: s?.id, expectedVersion: s?.editVersion || 0 },
    'restart-shift': { date: today, shift: s?.shift || 'Day', overtime: null, supervisor: s?.supervisor || '', leader: s?.leader || '', forming: s?.forming || [], waterjet: s?.waterjet || [], assembly: s?.assembly || [], quality: s?.quality || '', reason: '', overridePassword: '' },
    setup: { model: state.setup?.model || '', lot: state.setup?.lot || '', plan: state.setup?.plan || 73 },
    condition: { heating: '', cooling: '', shuttle: '2A', waterjet: '', rh: '', ctr: '', lh: '', glueStd: '', glueActual: '' },
    reject: { slab: 0, returnRoll: 0, ng: 0, loft: 0, code: '', oht: '', slabCode: '', ngCode: '', loftCode: '', remarks: '' },
    timer: { category: state.timer.category, reason: state.timer.reason, targetMinutes: state.timer.targetMinutes, duration: 0, actionTaken: state.timer.action, remarks: state.timer.remarks },
    henkaten: { category: preset.category || 'man', status: preset.status || 'NG', issue: '', action: '' },
    verify: { status: 'verified', remarks: '' }, user: { name: '', username: '', role: 'operator', executiveGroup: '', lines: [], ...preset, password: '' }, report: {}, end: {}
  };
  const [form, setForm] = useState(defaults[kind]); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [now, setNow] = useState(Date.now());
  const [rejectType, setRejectType] = useState(null);
  // End shift: step 1 checks the password, step 2 picks the new shift.
  const [unlocked, setUnlocked] = useState(false); const locked = kind === 'restart-shift' && !unlocked; const shiftForm = ['shift', 'shift-edit'].includes(kind) || kind === 'restart-shift' && unlocked;
  const [accountLines, setAccountLines] = useState([]);
  useEffect(() => { if (kind === 'user') api('/account-lines').then(r => setAccountLines(r.lines)).catch(e => setError(e.message)); }, [kind]);
  const [timerMethod, setTimerMethod] = useState('timer');
  const timerReasonRef = useRef(null);
  const [startAttempted, setStartAttempted] = useState(false);
  const timerBusy = busy || readOnly || kind === 'timer' && state.commands.some(command => command.kind === 'timer' && command.status === 'pending');
  const set = useCallback((k, v) => setForm(f => ({ ...f, [k]: v })), []);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 500); const onEscape = e => { if (e.key === 'Escape') close(); }; window.addEventListener('keydown', onEscape); return () => { clearInterval(timer); window.removeEventListener('keydown', onEscape); }; }, [close]);
  useEffect(() => { if (kind === 'timer' && state.timer.status !== 'idle') setForm(f => ({ ...f, category: state.timer.category, reason: state.timer.reason, targetMinutes: state.timer.targetMinutes })); }, [kind, state.timer.revision]);
  async function submit(e, timerAction) {
    e?.preventDefault(); setError('');
    if (locked) { if (!form.overridePassword || !form.reason.trim()) { setError('Enter the password and the reason.'); return; } setBusy(true); try { await api('/shift-override/check', { password: form.overridePassword }); setUnlocked(true); } catch (err) { setError(err.message); } finally { setBusy(false); } return; }
    if (readOnly) { setError('View only. Ask an operator to update downtime.'); return; }
    if (shiftForm && typeof form.overtime !== 'boolean') { setError('Choose NO OT or WITH OT for this shift.'); return; }
    if (kind === 'timer' && timerAction === 'start') {
      setStartAttempted(true);
      if (!form.category) { setError('Select a category.'); return; }
      if (!form.reason?.trim()) { setError(codedCategory(form.category) ? 'Select a code before starting.' : 'Enter the reason before starting.'); timerReasonRef.current?.focus(); return; }
    }
    if (kind === 'timer' && !timerAction && !form.reason?.trim()) { setStartAttempted(true); setError(codedCategory(form.category) ? 'Select a code before saving.' : 'Enter the reason before saving.'); timerReasonRef.current?.focus(); return; }
    if (kind === 'reject' && (!rejectType || Number(form[rejectType]) <= 0)) { setError('Select a reject type and enter a quantity greater than 0.'); return; }
    setBusy(true);
    try {
      if (kind === 'user') { const { name, username, role, executiveGroup, lines, password } = form; await api(preset.id ? `/users/${preset.id}` : '/users', { name, username, role, executiveGroup, lines, password }, preset.id ? 'PATCH' : 'POST'); await onUserCreated(Boolean(preset.id)); close(); return; }
      const result = await action(kind, kind === 'timer' ? { ...form, action: timerAction || 'log', revision: state.timer.revision } : form, true);
      if (kind !== 'timer' || ['log', 'cancel'].includes(timerAction || 'log')) close();
      if (result.pending && kind === 'timer') setError('Sent. Waiting for the machine. Please do not press again.');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const titles = { 'shift-edit': 'Edit shift details', shift: 'Set shift', setup: 'Set model and lot', condition: 'Check parameters', reject: 'Enter reject', timer: 'Record downtime', henkaten: 'Report 4M change', verify: 'Verify the production record', report: 'Generate a PDF report', 'restart-shift': 'End shift', user: preset.id ? 'Edit account' : 'Add account', end: 'End shift' };
  const input = (key, label, type = 'text', props = {}) => <Field label={label}><input type={type} required value={form[key]} onChange={e => set(key, type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)} {...(type === 'number' ? { min: 0, step: 'any' } : {})} {...props}/></Field>;
  const elapsed = timerElapsedSeconds(state.timer, now + serverOffset);
  const remaining = state.timer.targetMinutes > 0 ? Math.max(0, state.timer.targetMinutes * 60 - elapsed) : elapsed;
  return <div className={fullPage ? "downtime-page-shell" : "modal-overlay"} onMouseDown={e => { if (!fullPage && e.target === e.currentTarget && !busy) close(); }}><section className={`${fullPage ? "downtime-page" : "modal"} entry-modal entry-${kind} timer-state-${state.timer.status}`} role={fullPage ? "region" : "dialog"} aria-modal={fullPage ? undefined : true} aria-labelledby="modal-title"><header><div><span className="eyebrow">{state.line}{state.mode === 'demo' ? ' · Demo' : state.mode === 'manual' ? ' · Manual records' : ''}</span><h2 id="modal-title">{fullPage ? "Downtime" : titles[kind]}</h2></div>{!fullPage && <button className="icon-btn" aria-label="Close dialog" onClick={close} disabled={busy}><X size={22}/></button>}</header><form onSubmit={e => submit(e)}><div className="modal-body">
    {locked && <><div className="notice"><AlertTriangle size={22}/>Special case only. Enter the password to end this shift and start a new one.</div><div className="form-grid"><Field label="Password"><input type="password" required autoFocus autoComplete="off" maxLength={200} value={form.overridePassword} onChange={e => set('overridePassword', e.target.value)}/></Field><Field label="Reason"><input required maxLength={200} placeholder="Why end this shift early?" value={form.reason} onChange={e => set('reason', e.target.value)}/></Field></div></>}{kind === 'restart-shift' && unlocked && <div className="notice"><Check size={20}/>Password accepted. Choose the new shift. Saving ends the current shift and saves its PDF report.</div>}{shiftForm && (state.mode === 'manual' ? <ManualShiftFields form={form} set={set} line={state.line}/> : <><div className="notice"><Clock3 size={17}/>Select the date, shift and operator names. A future shift starts at its scheduled time.</div><div className="form-grid">{input('date', 'Production date', 'date')}<Field label="Shift"><Select items={['Day', 'Night']} value={form.shift} onChange={v => set('shift', v)}/></Field><OvertimeChoice shift={form.shift} value={form.overtime} onChange={value => set('overtime', value)} line={state.line} employeeIds={form.attendanceEmployeeIds}/><Field label="Supervisor"><Select items={state.people.supervisors} value={form.supervisor} onChange={v => set('supervisor', v)}/></Field><Field label="Line leader"><Select items={state.people.leaders} value={form.leader} onChange={v => set('leader', v)}/></Field>{['forming', 'waterjet', 'assembly'].map(key => <Field key={key} label={`${key[0].toUpperCase() + key.slice(1)} operators`}><div className="operator-picker">{(state.people[key] || state.people.operators).map(name => { const used = ['forming', 'waterjet', 'assembly'].some(k => k !== key && form[k].includes(name)) || form.quality === name; return <label key={name} className={used ? 'disabled' : ''}><input type="checkbox" disabled={used} checked={form[key].includes(name)} onChange={e => set(key, e.target.checked ? [...form[key], name] : form[key].filter(n => n !== name))}/>{name}</label>; })}</div></Field>)}<Field label="Quality inspector"><Select items={state.people.quality} value={form.quality} onChange={v => set('quality', v)}/></Field></div></>)}
    {kind === 'setup' && <><div className="form-grid"><Field label="Model"><Select items={state.models.map(m => m.name)} value={form.model} onChange={v => { set('model', v); set('plan', Math.max(1, Math.floor(state.models.find(m => m.name === v)?.pcsHr || 1))); }}/></Field>{input('lot', 'Lot number', 'text', { maxLength: 80 })}{input('plan', 'Hourly target (pcs)', 'number', { min: 1, max: 10000, step: 1 })}<Detail label="Standard cycle" value={`${state.models.find(m => m.name === form.model)?.cycle || '—'} min / pc`}/></div><div className="notice"><Settings2 size={18}/>Check the parameters after changing the model.</div></>}
    {kind === 'condition' && <><div className="form-model"><Factory size={21}/>{state.setup?.model} · Lot {state.setup?.lot}</div><div className="form-grid">{input('heating', 'Heating time (seconds)', 'number')}{input('cooling', 'Cooling time (seconds)', 'number')}{input('shuttle', 'Shuttle')}{input('waterjet', 'Waterjet code')}{input('rh', 'RH temperature (°C)', 'number', { max: 500 })}{input('ctr', 'CTR temperature (°C)', 'number', { max: 500 })}{input('lh', 'LH temperature (°C)', 'number', { max: 500 })}{input('glueStd', 'Standard glue (grams)', 'number')}{input('glueActual', 'Actual glue (grams)', 'number')}</div></>}
    {kind === 'reject' && <RejectFields form={form} set={set} setForm={setForm} selected={rejectType} choose={setRejectType}/>}
    {kind === 'timer' && <DowntimeFields form={form} set={set} state={state} method={timerMethod} setMethod={setTimerMethod} seconds={remaining} busy={timerBusy} submit={submit} fullPage={fullPage} reasonRef={timerReasonRef} startAttempted={startAttempted}/>}
    {kind === 'henkaten' && <FourMFields form={form} set={set} state={state}/>}
    {kind === 'verify' && <><div className="notice"><ShieldCheck size={18}/>Verification is saved with your account, the shift and timestamp.</div><Field label="Verification result"><Select items={[{ value: 'verified', label: 'Correct — verified' }, { value: 'issue', label: 'Issue found — follow-up required' }]} value={form.status} onChange={v => set('status', v)}/></Field><Field label="Remarks / issue details"><textarea required={form.status === 'issue'} maxLength={500} value={form.remarks} onChange={e => set('remarks', e.target.value)}/></Field></>}
    {kind === 'report' && <><div className="report-confirm"><FileText size={40}/><h3>{s?.id}</h3><p>The report includes hourly production, rejects, downtime, parameter checks, Henkaten history and verification.</p>{state.mode === 'demo' && <Badge type="amber">Demo data — marked in PDF</Badge>}</div></>}
    {kind === 'end' && <div className="notice"><AlertTriangle size={22}/>This ends the current shift and saves its PDF report. It does not send a command to production equipment.</div>}
    {kind === 'user' && <><div className="form-grid">{input('name', 'Full name', 'text', { maxLength: 80 })}{input('username', 'Username', 'text', { autoComplete: 'off', maxLength: 40 })}<Field label="Account role"><Select items={user.role === 'developer' ? ['operator', 'management', 'executive', 'developer', 'display'] : ['operator', 'executive', 'display']} value={form.role} onChange={v => set('role', v)}/></Field>{input('password', preset.id ? 'New password (optional)' : 'Initial password (12+ characters)', 'password', { required: !preset.id, minLength: 12, maxLength: 200, autoComplete: 'new-password' })}</div>{preset.id && <p className="hint">Leave the password blank to keep it. Saving signs this account out; its enabled or disabled status stays unchanged.</p>}{form.role === 'executive' && <Field label="Executive division and site"><Select items={productionGroups.map(g => ({ value: g.id, label: g.label }))} value={form.executiveGroup} onChange={value => set('executiveGroup', value)}/></Field>}{form.role !== 'executive' && <fieldset><legend>Account line access{form.role === 'developer' ? ' — all configured lines automatically' : ''}</legend>{accountLines.map(line => <label className="checkbox" key={line}><input type="checkbox" checked={form.role === 'developer' || form.lines.includes(line)} disabled={form.role === 'developer'} onChange={e => set('lines', e.target.checked ? [...form.lines, line] : form.lines.filter(value => value !== line))}/>{line}</label>)}</fieldset>}<p className="hint">Attendance and photos follow these account permissions. Each assigned line has its own checksheet. Machine commands are commissioned separately. Executives can view all lines mapped to their group and plan shifts. Display accounts are read-only. Configure line groups in Executive Workspace first.</p></>}
    {error && kind !== 'timer' && <div className="form-error" role="alert">{error}</div>}
  </div>{kind === 'timer' && error && <div className="form-error timer-action-error" role="alert">{error}</div>}<footer>{shiftForm && <div className="shift-save-summary" data-overtime={typeof form.overtime === 'boolean' ? String(form.overtime) : 'missing'} role="status">{shiftOvertimeSummary(form.shift, form.overtime)}</div>}<button type="button" className="btn secondary" onClick={close} disabled={busy}>{fullPage ? <><Home size={22}/>Home</> : "Close"}</button>{kind === 'timer' ? <DowntimeSaveButton state={state} method={timerMethod} busy={timerBusy} submit={submit}/> : <button className="btn primary save-action" disabled={busy || shiftForm && typeof form.overtime !== 'boolean' || kind === 'reject' && !rejectType}><Swap id={busy}>{busy ? 'Saving…' : kind === 'report' ? 'Generate PDF' : kind === 'restart-shift' ? (locked ? 'Continue' : 'End & start new shift') : kind === 'end' ? 'End shift' : kind === 'shift' ? (state.shift?.status === 'active' ? 'Save next shift' : 'Start shift') : kind === 'shift-edit' ? 'Save shift details' : kind === 'setup' ? 'Save model / lot' : kind === 'condition' ? 'Save parameters' : kind === 'reject' ? 'Save reject' : kind === 'henkaten' ? `Save ${form.status}` : 'Save'}</Swap><Check size={20}/></button>}</footer></form></section></div>;
}

export default function App() {
  const [user, setUser] = useState(null); const [config, setConfig] = useState(null); const [loading, setLoading] = useState(true); const [state, setState] = useState(null);
  const [selectedLine, setSelectedLine] = useState(() => { try { return sessionStorage.getItem('production-line') || ''; } catch { return ''; } });
  const [route, setRoute] = useState(location.hash.slice(1) || 'home'); const [sidebar, setSidebar] = useState(false); const [online, setOnline] = useState(navigator.onLine); const [streamConnected, setStreamConnected] = useState(false);
  const [modal, setModal] = useState(null); const [toast, setToast] = useState(null); const [users, setUsers] = useState(null); const [shiftRequest, setShiftRequest] = useState(null); const [stopSheet, setStopSheet] = useState(null); const [stopAsk, setStopAsk] = useState(null); const [installPrompt, setInstallPrompt] = useState(null); const [showActivity, setShowActivity] = useState(false); const [loadError, setLoadError] = useState('');
  const { needRefresh: [needRefresh] } = useRegisterSW({ immediate: true, onNeedReload() {} });
  const [updating, setUpdating] = useState(false);
  const updateInProgress = useRef(false);
  const navMode = useRef(); // 'open' or 'back' when a press should morph into, or out of, the next page
  const updateApp = useCallback(async () => {
    if (updateInProgress.current) return false;
    updateInProgress.current = true; setUpdating(true);
    try {
      const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('The server is unavailable. Try again when connected.');
      await applyAppUpdate({ serviceWorker: window.isSecureContext ? navigator.serviceWorker : undefined, reload: () => window.location.reload() });
      return true;
    } catch (error) {
      setToast({ message: `App update could not finish. ${error.message}`, error: true });
      return false;
    } finally { updateInProgress.current = false; setUpdating(false); }
  }, []);
  const automaticUpdate = useAutoUpdates({ activate: updateApp, blocked: !!modal || loading || updating });
  const manage = user && managementRoles.includes(user.role);
  // Executives may edit a line's names and models, but none of the other administration pages.
  const editLists = manage || user?.role === 'executive'; const canEdit = user && writingRoles.includes(user.role);
  const tv = route.startsWith('tv/'); const fullPage = tv ? route.slice(3) : route;
  // #oee-wall/sendayan fixes the wall to one plant (for a plant's TV).
  const requestedPage = fullPage.startsWith('oee-wall/') ? 'oee-wall' : fullPage, wallPlant = fullPage.startsWith('oee-wall/') ? fullPage.slice(9) : undefined;
  const wallAccess = !!user && (manage || user.role === 'executive');
  // No page in the address: managers start on the Overview, executives on their workspace, everyone else on the checksheet.
  // The Overview itself is open to executive and above.
  const home = !user || manage ? 'overview' : user.role === 'executive' ? 'executive' : 'checksheet';
  const page = requestedPage === 'home' ? home : requestedPage === 'overview' && user && !manage && user.role !== 'executive' ? 'checksheet' : requestedPage;
  // Executive and above (executive, management, developer) see the Overview and the production pages.
  const visibleNavigation = navigation.filter(item => !['overview', 'executive', 'oee-wall', 'history', 'production-log', 'henkaten-history'].includes(item.id) || manage || user?.role === 'executive');
  const writable = canEdit && online && streamConnected && state?.connected;
  const shiftWritable = (canEdit || user?.role === 'executive') && online && streamConnected && state?.connected;
  function switchLine(line) {
    if (line === selectedLine || !user.lines.includes(line)) return;
    if (modal && !window.confirm('Close the unsaved form and switch production line?')) return;
    setModal(null); setState(null); setStreamConnected(false); setShowActivity(false); setShiftRequest(null);
    setApiLine(line); setSelectedLine(line);
  }
  useEffect(() => {
    if (!user) return;
    const line = user?.lines.includes(selectedLine) ? selectedLine : user?.lines[0] || '';
    setApiLine(line);
    try { sessionStorage.setItem('production-line', line); } catch {}
    if (line !== selectedLine) { setState(null); setStreamConnected(false); setSelectedLine(line); }
  }, [user, selectedLine]);
  function notify(message, error = false) { setToast({ message, error }); }
  function go(next, mode) { if (location.hash.slice(1) !== next) navMode.current = mode; location.hash = next; setSidebar(false); setShowActivity(false); }
  function open(kind, preset = {}) { if (kind === 'timer') { go('downtime', 'open'); return; } morph(() => setModal({ kind, preset }), 'open'); }
  async function refreshUsers() { try { setUsers(await api('/users')); } catch (e) { notify(e.message, true); } }
  async function action(kind, payload, propagate = false) {
    if (!online || !streamConnected) { const error = new Error('Connection lost. Your action has not been sent.'); if (propagate) throw error; notify(error.message, true); return; }
    try { const result = await api(`/actions/${kind}`, payload); if (['shift', 'restart-shift'].includes(kind)) setStopAsk({ from: state?.shift?.status === 'active' ? state.shift.id : null, at: Date.now() }); if (kind === 'shift' && result.pending) { setShiftRequest({ id: result.commandId, at: Date.now(), line: state?.line, fromShiftId: state?.shift?.status === 'active' ? state.shift.id : null, hadPending: !!state?.pendingShift }); return result; } notify(result.pending ?({ mode: 'Mode requested.', setup: 'Model / lot sent.' }[kind] || result.message) : kind === 'report' ? 'PDF report generated. Open it in PDF Reports.' : kind === 'restart-shift' ? 'Shift ended. New shift started.' : 'Saved.'); if (result.reportId) go('reports'); return result; } catch (e) { if (propagate) throw e; notify(e.message, true); }
  }
  useEffect(() => {
    // 'instant' (phone tab bar): the new page renders at low priority so the bubble keeps moving smoothly.
    const hash = () => { const mode = navMode.current; navMode.current = undefined; if (mode === 'instant') { startTransition(() => setRoute(location.hash.slice(1) || 'home')); window.scrollTo(0, 0); return; } morph(() => { setRoute(location.hash.slice(1) || 'home'); window.scrollTo(0, 0); }, mode); }; const on = () => setOnline(true); const off = () => { setOnline(false); setStreamConnected(false); };
    const install = e => { e.preventDefault(); setInstallPrompt(e); };
    window.addEventListener('hashchange', hash); window.addEventListener('online', on); window.addEventListener('offline', off); window.addEventListener('beforeinstallprompt', install);

    let disposed = false, sessionRetry;
    async function restoreSession() {
      try {
        const nextConfig = await api('/config');
        if (disposed) return;
        setConfig(nextConfig);
        const result = await api('/auth/me');
        if (disposed) return;
        setUser(result.user); setLoadError(''); setLoading(false);
      } catch (error) {
        if (disposed) return;
        if (isSessionRejected(error)) { setLoadError(''); setLoading(false); }
        else {
          setLoadError('Reconnecting to Production Digital. Your session will resume when the server is reachable.');
          sessionRetry = setTimeout(restoreSession, 3000);
        }
      }
    }
    restoreSession();
    return () => { disposed = true; clearTimeout(sessionRetry); window.removeEventListener('hashchange', hash); window.removeEventListener('online', on); window.removeEventListener('offline', off); window.removeEventListener('beforeinstallprompt', install); };
  }, []);
  useEffect(() => {
    if (!user || !online || !selectedLine || !user.lines.includes(selectedLine)) return;
    // The server sends a state every second. The browser gives up for good after an HTTP error (proxy 502 during a deploy, Wi-Fi portal) and never notices a silently dead link, so reconnect ourselves: on error, after 10 s without data, when the tablet wakes or comes back online, and when the states arriving are old (see streamLag.js).
    let disposed = false, events, retry, attempt = 0, lastData = Date.now();
    const sessionExpired = () => { if (!disposed) { setLoadError('The server could not validate your sign-in session. Please sign in again. If this happens immediately, check that cookies are allowed and use the same HTTPS address.'); setUser(null); setState(null); } };
    function connect() {
      clearTimeout(retry); events?.close(); if (disposed) return; lastData = Date.now();
      events = new EventSource(lineUrl('/events', selectedLine)); const lagging = createLagCheck();
      events.addEventListener('state', e => { const next = JSON.parse(e.data); if (lagging(next.serverTime)) { setStreamConnected(false); attempt = 0; connect(); return; } lastData = Date.now(); attempt = 0; if (!disposed && next.line === selectedLine) { setState(next); setStreamConnected(true); setLoadError(''); } });
      const source = events; source.onerror = () => { if (source !== events) return; setStreamConnected(false); source.close(); let expired = false; revalidateSession(() => api('/auth/me'), () => { expired = true; sessionExpired(); }).then(() => { if (!expired && source === events) schedule(); }); };
    }
    function schedule() { if (disposed) return; clearTimeout(retry); retry = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 10000)); }
    const watchdog = setInterval(() => { if (Date.now() - lastData > 10000) { setStreamConnected(false); attempt = 0; connect(); } }, 2500);
    const wake = () => { if (document.visibilityState === 'visible' && Date.now() - lastData > 3000) { attempt = 0; connect(); } };
    connect();
    document.addEventListener('visibilitychange', wake); window.addEventListener('focus', wake); window.addEventListener('pageshow', wake);
    return () => { disposed = true; clearTimeout(retry); clearInterval(watchdog); events?.close(); document.removeEventListener('visibilitychange', wake); window.removeEventListener('focus', wake); window.removeEventListener('pageshow', wake); setStreamConnected(false); };
  }, [user, online, selectedLine]);
  useEffect(() => { if (page === 'users' && manage) refreshUsers(); }, [page, user]);
  useEffect(() => {
    if (!user) return;
    // Keep the persistent cookie fresh even on a TV with an uninterrupted SSE stream.
    const timer = setInterval(() => { api('/auth/me').catch(() => {}); }, 12 * 3600000);
    return () => clearInterval(timer);
  }, [user]);

  // The toast leaves with a short exit animation: mark it closing, then remove it.
  // A shift request keeps loading until the line confirms, then shows success for a moment and is forgotten.
  const shiftCommandStatus = shiftRequest && state?.commands?.find(c => c.id === shiftRequest.id)?.status;
  const shiftSync = shiftSyncMode({ request: shiftRequest, shift: state?.shift, pendingShift: state?.pendingShift, command: shiftCommandStatus && { status: shiftCommandStatus }, timedOut: shiftRequest?.timedOut });
  useEffect(() => { if (!shiftRequest || shiftRequest.timedOut) return; const timer = setTimeout(() => setShiftRequest(r => r && r.id === shiftRequest.id ? { ...r, timedOut: true } : r), Math.max(0, 35000 - (Date.now() - shiftRequest.at))); return () => clearTimeout(timer); }, [shiftRequest]);
  // After a shift form: once the new shift is running (and its "Shift started" toast is gone), ask about planned stops.
  useEffect(() => { if (!stopAsk) return; if (state?.pendingShift && !state?.shift?.id || Date.now() - stopAsk.at > 120000) { setStopAsk(null); return; } if (!shiftRequest && state?.shift?.status === 'active' && state.shift.id !== stopAsk.from) { setStopAsk(null); setStopSheet({ first: true }); } }, [stopAsk, shiftRequest, state?.shift?.id, state?.shift?.status, state?.pendingShift]);
  useEffect(() => { setStopSheet(null); setStopAsk(null); }, [selectedLine]);
  useEffect(() => { if (shiftSync !== 'success' && shiftSync !== 'scheduled') return; const timer = setTimeout(() => setShiftRequest(null), 2400); return () => clearTimeout(timer); }, [shiftSync]);
  const closeToast = useCallback(() => setToast(current => current && !current.closing ? { ...current, closing: true } : current), []);
  useEffect(() => { if (!toast) return; const timer = toast.closing ? setTimeout(() => setToast(null), 200) : setTimeout(closeToast, 5300); return () => clearTimeout(timer); }, [toast, closeToast]);
  async function logout() { if (!window.confirm('Sign out of Production Digital on this device?')) return; try { await api('/auth/logout', {}); setUser(null); setState(null); setModal(null); setShowActivity(false); go('overview'); } catch (e) { notify(e.message, true); } }
  if (loading) return <div className="boot"><Brand/>{loadError ? <p role="status">{loadError}</p> : <PageSkeleton variant="list" label="Opening your workspace"/>}</div>;
  if (!user) return <Login onLogin={setUser} demo={config?.demo} error={loadError}/>;
  if (!user.lines.length) return <div className="boot"><Brand/><Empty icon={ShieldCheck} title="No line assigned" text={user.role === 'executive' ? 'Ask your administrator to set your executive group and map its lines in Executive Workspace.' : 'Ask your administrator to assign line access to this account.'}><button className="btn secondary" onClick={logout}>Sign out</button></Empty></div>;
  const title = navigation.find(n => n.id === page)?.label || (page === 'machine-connections' ? 'Lines & machines' : page === 'staff' ? 'Employees' : page === 'apps-script' ? 'Apps Script links' : page === 'line-lists' ? 'Names & models' : page === 'backups' ? 'Backups' : page === 'rest-times' ? 'Rest & model change' : page === 'users' ? 'User Management' : page === 'downtime' ? 'Downtime' : page === 'board' ? 'TV board' : 'Overview');
  const connectionLabel = !online ? 'Offline' : !streamConnected ? 'Reconnecting' : config?.mode === 'attendance' || state?.connected ? 'Connected' : 'Line disconnected';
  return <div className={`app page-${page} ${tv ? 'tv-mode' : ''}${execAndAbove(user) && !tv ? ' has-tabbar' : ''}`}>
    {!tv && <><div className={`sidebar-backdrop ${sidebar ? 'visible' : ''}`} onClick={() => setSidebar(false)}/><aside className={`sidebar ${sidebar ? 'open' : ''}`}><Brand/><div className="workspace-select"><span className="line-mark"><Factory size={21}/></span><div><span>Production line</span><div className="workspace-line-choice">{user.lines.length > 1 ? <SmoothSelect ariaLabel="Production line" items={user.lines} value={selectedLine} onChange={switchLine}/> : <strong>{selectedLine}</strong>}</div></div></div><div className="sidebar-menu"><SlideGroup as="nav" selector="button.active">{visibleNavigation.map(({ id, label, icon: Icon }) => <button key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={21}/><span>{label}</span>{id === 'henkaten' && state?.issues.filter(i => i.status === 'pending').length > 0 && <b aria-label="open problems">{state.issues.filter(i => i.status === 'pending').length}</b>}</button>)}</SlideGroup>{editLists && <><div className="nav-group-label">Administration</div><SlideGroup as="nav" selector="button.active">{manage && <button className={page === 'users' ? 'active' : ''} aria-current={page === 'users' ? 'page' : undefined} onClick={() => go('users')}><Users size={21}/><span>User Management</span></button>}{manage && <button className={page === 'apps-script' ? 'active' : ''} aria-current={page === 'apps-script' ? 'page' : undefined} onClick={() => go('apps-script')}><Settings2 size={21}/><span>Apps Script links</span></button>}<button className={page === 'staff' ? 'active' : ''} aria-current={page === 'staff' ? 'page' : undefined} onClick={() => go('staff')}><Users size={21}/><span>Employees</span></button><button className={page === 'line-lists' ? 'active' : ''} aria-current={page === 'line-lists' ? 'page' : undefined} onClick={() => go('line-lists')}><ListChecks size={21}/><span>Names &amp; models</span></button>{user.role === 'developer' && <button className={page === 'rest-times' ? 'active' : ''} aria-current={page === 'rest-times' ? 'page' : undefined} onClick={() => go('rest-times')}><Coffee size={21}/><span>Rest &amp; model change</span></button>}{manage && <button className={page === 'backups' ? 'active' : ''} aria-current={page === 'backups' ? 'page' : undefined} onClick={() => go('backups')}><DatabaseBackup size={21}/><span>Backups</span></button>}{user.role === 'developer' && <button className={page === 'machine-connections' ? 'active' : ''} aria-current={page === 'machine-connections' ? 'page' : undefined} onClick={() => go('machine-connections')}><Radio size={21}/><span>Lines &amp; machines</span></button>}</SlideGroup></>}</div><div className="sidebar-bottom"><div className="sidebar-account"><span className="user-avatar">{initials(user.name)}</span><div><strong>{user.name}</strong><span>{user.role} · {selectedLine}</span></div></div><button className="sidebar-signout" onClick={logout}><LogOut size={16}/><span>Sign out</span></button></div></aside></>}
    <div className="app-body"><header className="topbar">{!tv && <button className="icon-btn mobile-menu" aria-label="Open menu" onClick={() => setSidebar(true)}><Menu size={22}/></button>}<div className="header-identity"><span className="company-round-logo"><img src="/company-logo.png" alt="Sugihara Grand"/></span><nav className="header-page-breadcrumb" aria-label="Current page"><span>{selectedLine}</span><span aria-hidden="true">/</span><strong>{title}</strong></nav></div><button className="btn home-button" onClick={() => go(canEdit ? 'checksheet' : 'overview')}><Home size={23}/>Home</button><div className="topbar-right"><HeaderClock tv={tv}/><Badge type={online && streamConnected && (config?.mode === 'attendance' || state?.connected) ? 'success' : 'amber'} dot><Swap id={connectionLabel}>{connectionLabel}</Swap></Badge>{state?.mode === 'demo' && <Badge type="amber">Demo</Badge>}{state?.mode === 'manual' && <Badge>Manual</Badge>}<FullscreenControl notify={notify}/>{tv ? <><button className="btn secondary" onClick={() => go(page)}>Exit TV</button></> : <><button className="icon-btn notification-button" aria-label="Recent activity" onClick={() => setShowActivity(v => !v)}><Bell size={19}/>{state?.issues.some(i => i.status === 'pending') && <i/>}</button><span className="topbar-divider"/><span className="user-avatar">{initials(user.name)}</span><div className="user-label"><strong>{user.name}</strong><span>{user.role}</span></div><button className="icon-btn" title="Sign out" onClick={logout}><LogOut size={18}/></button></>}</div></header>
    {showActivity && <aside className="activity-popover"><header><h3>Recent activity</h3><button className="icon-btn" aria-label="Close activity" onClick={() => setShowActivity(false)}><X size={18}/></button></header>{state?.audit.slice(0, 8).map(item => <div key={item.id}><span><Activity size={16}/></span><p><strong>{item.label}</strong><small>{item.actor} · {time(item.createdAt)}</small></p></div>)}</aside>}
    <main className="main-content">{(!online || !streamConnected || state && !state.connected) && <div className="connection-banner" role="status"><WifiOff size={19}/>{!online ? 'Offline. Entries are paused and figures may be out of date.' : !streamConnected ? `Not live${Number.isFinite(state?.serverTime) ? ` · last update ${new Date(state.serverTime).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit' })}` : ''}. Reconnecting… Entries are paused until the connection is back.` : `${selectedLine} is not sending machine data. Figures may be out of date.`}</div>}{(needRefresh || automaticUpdate) && <div className="notice"><RefreshCw size={17}/>New version ready. It installs by itself when the screen is idle.<button className="text-btn" disabled={updating} onClick={() => { if (!modal || window.confirm('Close the current unsaved form and update the app?')) updateApp(); }}>{updating ? 'Updating…' : 'Update now'}</button></div>}
    {page === 'executive' ? <ExecutiveWorkspace openLine={(line, nextPage) => { switchLine(line); go(nextPage); }}/> : page === 'staff' ? <div className="page-content">{editLists ? <Employees/> : <Empty icon={ShieldCheck} title="Executive access required" text="Employees are managed by executives and managers."/>}</div> : page === 'oee-wall' ? <div className="page-content">{wallAccess ? <OeeWall tv={tv} plant={wallPlant} go={go}/> : <Empty icon={ShieldCheck} title="Executive access required" text="The Overall Wall is for executives and managers."/>}</div> : !state ? <>{loadError && <div className="notice" role="status">{loadError}</div>}<PageSkeleton variant={{ checksheet: 'checksheet', downtime: 'checksheet', henkaten: 'board', attendance: 'people', 'work-orders': 'cards', 'machine-connections': 'cards', 'apps-script': 'cards', 'line-lists': 'cards', backups: 'cards' }[page] || 'table'} label={`Loading ${selectedLine} records`}/></> : <div className="page-content" key={`${selectedLine}:${page}`}>{page === 'attendance' && <Attendance line={selectedLine}/>}{page === 'work-orders' && <WorkOrders line={selectedLine} canCreate={canEdit && online}/>}{page === 'overview' && <Dashboard state={state} user={user} go={go} open={open} writable={writable}/>} {page === 'checksheet' && <Checksheet modalOpen={!!modal} shiftRequest={shiftRequest} clearShiftRequest={() => setShiftRequest(null)} state={state} user={user} shiftWritable={shiftWritable} go={go} open={open} action={action} writable={writable} connected={online && streamConnected && state.connected} openStops={() => setStopSheet({ first: false })}/>} {page === 'downtime' && <EntryModal fullPage readOnly={!writable} kind="timer" preset={{}} state={state} user={user} close={() => go('checksheet', 'back')} action={action}/>} {page === 'live' && <LiveChecksheet state={state} open={open} tv={tv} manage={manage} action={action}/>} {page === 'henkaten' && <Henkaten state={state} action={action} writable={canEdit && online && streamConnected} tv={tv}/>} {page === 'oee' && !tv && <PageTitle title="OEE" text="Live OEE of the running model. It starts again at each model change. Rejects are NG + loft from the checksheet."><button className="btn primary tv-open" onClick={() => go('tv/oee')}><Monitor size={18}/>Open on TV</button></PageTitle>} {page === 'oee' && <OeeBoard state={state}/>} {page === 'board' && !tv && <PageTitle title="TV Board" text="Rotates the 4M board, live checksheet and OEE on the line TV."><button className="btn primary tv-open" onClick={() => go('tv/board')}><Monitor size={18}/>Open on TV</button></PageTitle>} {page === 'board' && <TvRotation seconds={30} panels={tvRotation(state.tvTimers, state.mode === 'live').map(panel => ({ ...panel, node: panel.id === 'henkaten' ? <Henkaten state={state} action={action} writable={false} tv/> : panel.id === 'live' ? <TvLive state={state} seconds={panel.seconds}/> : <OeeBoard state={state} history={false}/> }))}/>} {page === 'board' && !tv && user.role === 'developer' && <TvTimerSettings line={selectedLine} timers={state.tvTimers} live={state.mode === 'live'}/>} {page === 'history' && (manage || user.role === 'executive' ? <ShiftHistory line={selectedLine}/> : <Empty icon={ShieldCheck} title="Supervisor access required" text="Shift history is for supervisors and managers."/>)} {page === 'production-log' && (manage || user.role === 'executive' ? <ProductionLog line={selectedLine} user={user}/> : <Empty icon={ShieldCheck} title="Executive access required" text="The production log is for executives and managers."/>)} {page === 'henkaten-history' && (manage || user.role === 'executive' ? <HenkatenHistory line={selectedLine} categories={categories}/> : <Empty icon={ShieldCheck} title="Executive access required" text="Henkaten history is for executives and managers."/>)} {page === 'reports' && <Reports state={state} open={open} manage={manage && online && streamConnected}/>} {page === 'machine-connections' && (user.role === 'developer' ? <MachineConnections/> : <Empty icon={ShieldCheck} title="Developer access required" text="Your account cannot view machine connections."/>)} {page === 'line-lists' && (editLists ? <LineLists line={selectedLine}/> : <Empty icon={ShieldCheck} title="Administrator access required" text="Your account cannot edit names and models."/>)}{page === 'rest-times' && (user.role === 'developer' ? <RestTimes line={selectedLine}/> : <Empty icon={ShieldCheck} title="Developer access required" text="Rest and model change times are locked. Ask a developer."/>)}{page === 'apps-script' && (manage ? <AppsScriptSettings/> : <Empty icon={ShieldCheck} title="Administrator access required" text="Your account cannot edit Apps Script links."/>)} {page === 'backups' && (manage ? <Backups/> : <Empty icon={ShieldCheck} title="Management access required" text="Your account cannot view backups."/>)} {page === 'users' && (manage ? <UserManagement user={user} users={users} refreshUsers={refreshUsers} notify={notify} open={open}/> : <Empty icon={ShieldCheck} title="Management access required" text="Your account cannot manage users."/>)} {!['attendance', 'overview', 'checksheet', 'downtime', 'live', 'henkaten', 'board', 'oee', 'work-orders', 'reports', 'history', 'production-log', 'henkaten-history', 'users', 'apps-script', 'machine-connections', 'line-lists', 'rest-times', 'backups'].includes(page) && <Empty title="Page not found" text="Choose a workspace from the menu."/>}</div>}
    {!tv && <footer className="app-footer"><span>Production Digital <i/>{selectedLine}</span><div>{installPrompt && <button className="text-btn" onClick={async () => { await installPrompt.prompt(); setInstallPrompt(null); }}><Smartphone size={15}/>Install app</button>}{['live', 'henkaten'].includes(page) && <button className="text-btn tv-open" onClick={() => go(`tv/${page}`)}><Monitor size={16}/>TV display<ArrowUpRight size={14}/></button>}</div></footer>}
    {state?.commands.some(c => ['pending', 'unconfirmed', 'rejected', 'failed'].includes(c.status)) && <div className="command-tray">{state.commands.filter(c => ['pending', 'unconfirmed', 'rejected', 'failed'].includes(c.status)).slice(0, 2).map(c => <span key={c.id}><Clock3 size={14}/>{c.kind}: {c.status === 'unconfirmed' ? 'Confirmation timed out — check the line before retrying' : c.status}</span>)}</div>}
    </main></div>{execAndAbove(user) && !tv && <MobileTabs items={visibleNavigation} page={page} go={go} menuOpen={sidebar} more={() => setSidebar(open => !open)}/>}{state && (page === 'board' || tv && page === 'oee') && <TvShiftNotice line={selectedLine} shift={state.shift} setup={state.setup}/>} {state && !tv && page !== 'oee-wall' && <ShiftEndNotice shift={state.shift} pendingShift={state.pendingShift} writable={writable} open={open} go={go}/>} {modal && state && <EntryModal key={modal.kind} kind={modal.kind} preset={modal.preset} state={state} user={user} close={() => morph(() => setModal(null), 'back')} action={action} onUserCreated={async edited => { await refreshUsers(); notify(edited ? 'Account updated. This user must sign in again.' : 'Account created.'); }}/>} {state?.shift?.status === 'active' && page !== 'oee-wall' && <RestNotice rests={state.rests} serverTime={state.serverTime} sound={!tv && canEdit} strip={page !== 'checksheet'}/>}{state?.shift?.status === 'active' && !tv && canEdit && page !== 'oee-wall' && <PlannedStopNotice state={state} canStart={writable} sound paused={!!stopSheet} startStop={(b, minutes) => action('timer', { action: 'start', revision: state.timer.revision, category: 'Planned Stop', reason: b.reason, targetMinutes: minutes }, true)} openTimer={() => open('timer')}/>}{stopSheet && state?.shift?.status === 'active' && <PlannedStopSheet state={state} first={stopSheet.first} writable={shiftWritable} onClose={() => setStopSheet(null)}/>}{page === 'checksheet' && !tv && canEdit && <VerifyReminder line={selectedLine} paused={!!modal} go={go}/>}{shiftSync && <ShiftSync mode={shiftSync} line={shiftRequest.line || state?.line} onDismiss={() => setShiftRequest(null)}/>}{toast && <div className={`toast ${toast.error ? 'error' : ''} ${toast.closing ? 'closing' : ''}`} role="status">{toast.error ? <AlertTriangle size={20}/> : <Check size={20}/>}<span>{toast.message}</span><button aria-label="Dismiss notification" onClick={closeToast}><X size={17}/></button></div>}
  </div>;
}
