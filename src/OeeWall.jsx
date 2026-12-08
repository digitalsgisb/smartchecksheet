import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GitBranch, Monitor, Package, Users, Wrench } from 'lucide-react';
import { api, readApiResponse } from './api.js';
import { Chart, colors as logColors, defaultShown } from './ProductionLog.jsx';
import { C, Progress, Tile, at, oeeColor, seconds, statuses } from './OeeBoard.jsx';
import TvLive from './TvLive.jsx';
import { SlideGroup } from './ui.jsx';
import './oee-wall.css';

// Overall Wall: every line the account may see, on one screen, looping OEE -> 4M -> checksheet -> production log every 20 s (tapping a view
// jumps to it and restarts the loop). Each running line is a panel drawn like that line's TV board: the OEE board's
// Grafana tiles, the 4M board's cards, the TV live checksheet. Each plant is one row. Executive, management and developer only (the server checks too).
// Plant choice: the route (#tv/oee-wall/sendayan) wins, otherwise the last choice on this screen.
const PLANTS = [{ id: 'all', label: 'All plants' }, { id: 'port-klang', label: 'Port Klang', site: 'Port Klang' }, { id: 'sendayan', label: 'Sendayan', site: 'Sendayan' }];
const COUNT_LINES = new Set(['SDY1', 'SDY2']);
const remembered = () => { try { return localStorage.getItem('oee-wall-plant') || 'all'; } catch { return 'all'; } };
const VIEWS = [{ id: 'oee', label: 'OEE', title: 'Line OEE' }, { id: '4m', label: '4M', title: '4M board' }, { id: 'checksheet', label: 'Checksheet', title: 'Live checksheet' }, { id: 'log', label: 'Production log', title: 'Production log' }];
const VIEW_SECONDS = 20;
// Phones: no loop. The manager picks a view: a short card per line, the live checksheet, or the production log graph.
const PHONE_VIEWS = [{ id: 'summary', label: 'Summary' }, { id: 'checksheet', label: 'Checksheet' }, { id: 'log', label: 'Production log' }];
const rememberedPhoneView = () => { try { const id = localStorage.getItem('oee-wall-phone-view'); return PHONE_VIEWS.some(item => item.id === id) ? id : 'summary'; } catch { return 'summary'; } };
const mean = values => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

// One line: the main OEE board cut down to the tiles that matter at a glance, on a 12 x 16 grid.
const lineStatus = item => !item.machine ? ['Manual', '#464c54'] : !(item.machine && item.connected) ? ['No Data', '#464c54'] : statuses[item.statusCode] || ['Waiting', C.darkRed];
// The line's name and machine state: the same bar on top of every view, so a line is easy to find as the views change.
const StatusBar = ({ item }) => { const [text, color] = lineStatus(item), label = `${item.line} ${text}`; return <Tile x={0} y={0} w={12} h={3} color={color} value={label} fit={Math.min(13, 158 / Math.max(1, label.length))} className="oee-status"/>; };
function LinePanel({ item }) {
  const fresh = item.machine && item.connected;
  const [statusText, statusColor] = lineStatus(item);
  const oee = fresh ? Math.round(item.oee) : 0;
  const counts = COUNT_LINES.has(item.line) || item.forming != null || item.waterjet != null;
  const time = value => seconds(fresh ? value : 0);
  const shift = item.shift ? `${item.shift.shift}${item.shift.overtime ? ' + OT' : ''}` : '';
  return <article className="oee-board wall-panel" style={{ '--status': statusColor, '--oee': oeeColor(oee) }} aria-label={`${item.line}: ${statusText}, OEE ${fresh ? `${oee} percent` : 'not available'}`}>
    <div className="oee-grid wall-grid">
      <StatusBar item={item}/>
      <section className="oee-g oee-model" style={at(0, 3, 8, 2)}><strong key={item.model}>{item.model || '—'}</strong></section>
      <Tile x={8} y={3} w={4} h={2} color="#ccccdc" value={shift ? `${shift} shift` : '—'} flat/>
      <Tile title="OEE" x={0} y={5} w={6} h={6} color={oeeColor(oee)} value={oee} unit="%" className="oee-main"/>
      <Tile title="Availability" x={6} y={5} w={2} h={6} color={C.darkGreen} value={fresh ? Math.round(item.availability) : 0} unit="%"/>
      <Tile title="Performance" x={8} y={5} w={2} h={6} color={C.darkYellow} value={fresh ? Math.round(item.performance) : 0} unit="%"/>
      <Tile title="Quality" x={10} y={5} w={2} h={6} color={C.darkBlue} value={fresh ? Math.round(item.quality) : 0} unit="%"/>
      {counts ? <>
        <Tile title="Forming Output" x={0} y={11} w={3} h={3} color={C.formingTeal} value={item.modelForming ?? item.forming ?? 0} note={item.modelForming != null ? `Shift: ${item.forming ?? 0}` : ''}/>
        <Tile title="Waterjet Output" x={3} y={11} w={3} h={3} color={C.waterjetTeal} value={item.modelWaterjet ?? item.waterjet ?? 0} note={item.modelWaterjet != null ? `Shift: ${item.waterjet ?? 0}` : ''}/>
      </> : <>
        <Tile title="Total Product Count" x={0} y={11} w={3} h={3} color={C.darkBlue} value={item.output}/>
        <Tile title="Machine Run Time" x={3} y={11} w={3} h={3} color={C.darkGreen} value={time(item.runTime)[0]} unit={time(item.runTime)[1]}/>
      </>}
      <Tile title="Machine Down Time" x={6} y={11} w={3} h={3} color={C.darkRed} value={time(item.downTime)[0]} unit={time(item.downTime)[1]}/>
      <Tile title="Total Reject" x={9} y={11} w={3} h={3} color={C.darkRed} value={item.rejects}/>
      <section className="oee-g oee-progress" style={at(0, 14, 12, 2)}><h3>Progress (%)</h3><div className="oee-progress-row"><Progress value={fresh ? item.progress : 0}/><strong>{fresh ? item.progress : 0}<small>%</small></strong></div></section>
    </div>
  </article>;
}

// 4M: the line TV's 4M board cards (same classes and colours), under the line's name. No totals: the cards say it all.
// Icons and names match the categories in App.jsx.
const FOUR_M = [['man', 'Man', Users], ['machine', 'Machine', Wrench], ['material', 'Material', Package], ['method', 'Method', GitBranch]];
function HenkatenPanel({ item }) {
  return <article className="wall-board" aria-label={`${item.line} 4M`}><h3 className="wall-board-line">{item.line}</h3>
    <div className="simple-board"><div className="henkaten-grid">{FOUR_M.map(([key, name, Icon], index) => { const card = item.henkaten?.[key] || {}, status = ['OK', 'NG'].includes(card.status) ? card.status : 'WAITING';
      return <article key={key} className={`henkaten-card status-${status.toLowerCase()}`} style={{ '--card-order': index }}><span className="board-category"><Icon size={64}/><span className="board-category-name">{name}</span></span>
        <div key={status} className="henkaten-status">{status === 'WAITING' ? 'WAIT' : status}</div><p className="board-problem">{status === 'NG' ? card.issue : status === 'WAITING' ? 'Not checked yet' : ''}</p></article>; })}</div></div>
  </article>;
}

// Checksheet: the line TV's live checksheet (totals, then the PRS sheet, paged), fed from the wall's data for this line.
function ChecksheetPanel({ item, now }) {
  return <article className="wall-board" aria-label={`${item.line} checksheet`}><h3 className="wall-board-line">{item.line}</h3>
    {item.checksheet ? <TvLive state={{ ...item.checksheet, serverTime: now }}/> : <div className="tv-live-empty" role="status"><strong>NO PROD</strong><span>No checksheet entered for the current shift.</span></div>}
  </article>;
}

// Phones: one short card per line with only what a manager checks on the move (state, OEE and its three parts, output,
// downtime, rejects, progress, the 4M result). Replaces the three rotating views, which are too dense for a phone.
const PARTS = [['availability', 'Availability', C.darkGreen], ['performance', 'Performance', C.darkYellow], ['quality', 'Quality', C.darkBlue]];
function PhoneLineCard({ item }) {
  const fresh = item.machine && item.connected, [statusText, statusColor] = lineStatus(item), oee = fresh ? Math.round(item.oee) : 0;
  const counts = COUNT_LINES.has(item.line) || item.forming != null || item.waterjet != null, down = seconds(fresh ? item.downTime : 0), progress = fresh ? Math.round(item.progress) || 0 : 0;
  const shift = item.shift ? `${item.shift.shift}${item.shift.overtime ? ' + OT' : ''}` : '';
  const stats = [...(counts ? [['Forming', item.forming ?? 0], ['Waterjet', item.waterjet ?? 0]] : [['Output', item.output ?? 0]]), ['Downtime', `${down[0]} ${down[1]}`], ['Rejects', item.rejects ?? 0]];
  const checks = FOUR_M.map(([key, name]) => { const card = item.henkaten?.[key] || {}; return [key, name, ['OK', 'NG'].includes(card.status) ? card.status : 'WAIT', card.issue]; }), ng = checks.filter(([, , status]) => status === 'NG');
  return <article className="wall-phone-card" style={{ '--status': statusColor, '--oee': fresh ? oeeColor(oee) : 'var(--text-3)' }} aria-label={`${item.line}: ${statusText}, OEE ${fresh ? `${oee} percent` : 'not available'}`}>
    <header><strong>{item.line}</strong><span className="wall-phone-state">{statusText}</span>{shift && <small>{shift} shift</small>}</header>
    <p className="wall-phone-model">{item.model || 'No model set'}</p>
    <div className="wall-phone-oee"><p><strong>{fresh ? oee : '—'}{fresh && <small>%</small>}</strong><span>OEE</span></p>
      <dl>{PARTS.map(([key, name, color]) => { const value = fresh ? Math.round(item[key]) || 0 : 0; return <div key={key} style={{ '--c': color, '--v': `${Math.max(0, Math.min(100, value))}%` }}><dt>{name}</dt><dd><i/><b>{fresh ? `${value}%` : '—'}</b></dd></div>; })}</dl></div>
    <dl className="wall-phone-stats">{stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <div className="wall-phone-progress" style={{ '--v': `${Math.max(0, Math.min(100, progress))}%` }}><span>Progress</span><i/><b>{progress}%</b></div>
    <ul className="wall-phone-4m" aria-label="4M check">{checks.map(([key, name, status]) => <li key={key} className={`m-${status.toLowerCase()}`}><span>{name}</span><b>{status}</b></li>)}</ul>
    {ng.length > 0 && <p className="wall-phone-issue">{ng.map(([key, name, , issue]) => <span key={key}><b>{name}:</b> {issue || 'Problem reported'}</span>)}</p>}
  </article>;
}
function usePhone() {
  const query = typeof matchMedia === 'undefined' ? null : matchMedia('(max-width:600px)');
  const [phone, setPhone] = useState(() => !!query?.matches);
  useEffect(() => { if (!query) return; const change = () => setPhone(query.matches); query.addEventListener?.('change', change); return () => query.removeEventListener?.('change', change); }, []);
  return phone;
}

// Production log: each line's running total against plan for the shift (the Production log page's graph, same data).
// Scroll on a graph to zoom, drag to move, double-click to reset; the loop waits while the pointer is on a graph.
function LogPanel({ item, onHold }) {
  const shiftId = item.checksheet?.shift?.id, plot = useRef(null), [height, setHeight] = useState(0), [log, setLog] = useState(null), [error, setError] = useState('');
  const [statusText, statusColor] = lineStatus(item), actual = (COUNT_LINES.has(item.line) ? item.waterjet : null) ?? item.output ?? 0;
  useLayoutEffect(() => { const el = plot.current; if (!el) return; const ro = new ResizeObserver(([e]) => setHeight(Math.floor(e.contentRect.height))); ro.observe(el); return () => ro.disconnect(); }, []);
  // Asked with this line's header, not the selected line: the wall shows every line at once.
  useEffect(() => { setLog(null); setError(''); if (!shiftId) return; let off = false; const load = () => fetch(`/api/production-log?shift=${encodeURIComponent(shiftId)}`, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Checksheet-Line': item.line } }).then(readApiResponse).then(next => { if (!off) { setLog(next); setError(''); } }).catch(failure => { if (!off) setError(failure.message); }); load(); const timer = setInterval(load, 20000); return () => { off = true; clearInterval(timer); }; }, [item.line, shiftId]);
  const shown = log ? defaultShown(log) : [], timed = log && Object.values(log.counters).some(c => c.ticks.some(t => !t.catchup && t.qty > 0));
  const note = !shiftId ? 'No shift running.' : error && !log ? error : !log ? 'Loading the graph…' : !timed ? 'The line appears when the first piece comes out.' : '';
  return <article className="wall-board wall-log" style={{ '--status': statusColor }} aria-label={`${item.line} production log`}>
    <header className="wall-log-head"><h3 className="wall-board-line">{item.line}</h3><span className="wall-log-state">{statusText}</span><span className="wall-log-model">{item.model || 'No model set'}</span><strong className="wall-log-count">{actual}<small>pcs</small></strong></header>
    {log && timed && <div className="production-legend wall-log-legend">{shown.map(key => <span key={key}><i style={{ background: logColors[key] }}/>{log.counters[key].label}</span>)}<span><i className="legend-plan-line"/>Plan</span></div>}
    <div className="wall-log-plot" ref={plot} onPointerEnter={() => onHold(true)} onPointerLeave={() => onHold(false)}>{note ? <p className="wall-log-note" role="status">{note}</p> : height > 0 && <Chart log={log} shown={shown} height={height}/>}</div>
  </article>;
}

const PANELS = { oee: LinePanel, '4m': HenkatenPanel, checksheet: ChecksheetPanel, log: LogPanel };
function PlantRow({ name, lines, view, now, phone, onHold }) {
  const running = lines.filter(item => item.running), idle = lines.filter(item => !item.running);
  const average = mean(running.filter(item => item.machine && item.connected).map(item => item.oee)), Panel = phone && view === 'summary' ? PhoneLineCard : PANELS[view];
  return <section className="wall-plant" aria-label={name}>
    <header className="wall-plant-head">
      <h2>{name}</h2>
      {(phone || view !== '4m') && <span className="wall-average" style={{ '--avg': average === null ? '#464c54' : oeeColor(average) }}>{average === null ? 'No OEE yet' : `${average}% average OEE`}</span>}
      <span>{running.length} of {lines.length} running</span>
      {idle.length > 0 && <span className="wall-idle">Not running: {idle.map(item => item.line).join(', ')}</span>}
    </header>
    {/* Each row splits the full width between its own running lines, so a plant with fewer lines still fills the screen. */}
    {running.length ? <div className="wall-lines" style={{ '--cols': running.length }}>{running.map(item => <Panel key={item.line} item={item} now={now} onHold={onHold}/>)}</div>
      : <div className="wall-empty" role="status"><strong>NO PROD</strong><span>No line in {name} has a shift running.</span></div>}
  </section>;
}

export default function OeeWall({ tv, plant: routePlant, go }) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [chosen, setChosen] = useState(remembered);
  const [view, setView] = useState(() => ({ id: 'oee', at: Date.now() })), [held, setHeld] = useState(false), phone = usePhone() && !tv;
  const [phoneView, setPhoneView] = useState(rememberedPhoneView);
  function choosePhoneView(id) { setPhoneView(id); try { localStorage.setItem('oee-wall-phone-view', id); } catch { /* per-screen convenience only */ } }
  useEffect(() => { if (phone || held) return; const timer = setTimeout(() => setView(({ id }) => ({ id: VIEWS[(VIEWS.findIndex(item => item.id === id) + 1) % VIEWS.length].id, at: Date.now() })), VIEW_SECONDS * 1000); return () => clearTimeout(timer); }, [view, phone, held]);
  // Someone is reading a graph: hold the loop, then give the view a fresh 20 s when they move off it.
  function hold(on) { setHeld(on); if (!on) setView(({ id }) => ({ id, at: Date.now() })); }
  const plantId = PLANTS.some(item => item.id === routePlant) ? routePlant : chosen;
  useEffect(() => {
    let disposed = false, timer;
    async function load() {
      if (document.visibilityState !== 'hidden') {
        try { const next = await api('/oee-wall'); if (!disposed) { setData({ ...next, receivedAt: Date.now() }); setError(''); } }
        catch (failure) { if (!disposed) setError(failure.status === 403 ? 'forbidden' : failure.message); }
      }
      if (!disposed) timer = setTimeout(load, 3000);
    }
    load();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);
  function choose(id) { setChosen(id); try { localStorage.setItem('oee-wall-plant', id); } catch { /* per-screen convenience only */ } if (routePlant) go(`${tv ? 'tv/' : ''}oee-wall/${id}`); }
  if (error === 'forbidden') return <div className="wall-empty" role="status"><strong>Executive access needed</strong><span>Ask a manager to open the Overall Wall for you.</span></div>;
  const lines = data?.lines || [];
  // Only offer plants this account actually has lines in.
  const plants = PLANTS.filter(item => !item.site || lines.some(line => line.plant === item.site));
  const current = plants.find(item => item.id === plantId) || PLANTS[0];
  const groups = current.site ? [[current.label, lines.filter(line => line.plant === current.site)]]
    : [...new Set(lines.map(line => line.plant))].sort((a, b) => !a - !b).map(site => [site || 'Other lines', lines.filter(line => line.plant === site)]);
  return <div className="wall">
    <div className="wall-bar">
      <h1>{phone ? 'All lines' : VIEWS.find(item => item.id === view.id).title}</h1>
      {/* The loop: the current view's pill fills over its 20 s, so the floor can see what comes next. Phones choose a view instead. */}
      {phone && <SlideGroup className="wall-views wall-phone-views" role="group" aria-label="View" selector="[aria-pressed=true]">{PHONE_VIEWS.map(item => <button key={item.id} type="button" aria-pressed={item.id === phoneView} onClick={() => choosePhoneView(item.id)}><span>{item.label}</span></button>)}</SlideGroup>}
      {!phone && <div className="wall-views" role="group" aria-label="View">{VIEWS.map(item => <button key={item.id} type="button" aria-pressed={item.id === view.id} onClick={() => setView({ id: item.id, at: Date.now() })}>{item.id === view.id && <i key={view.at} className={held ? 'held' : ''} style={{ '--view-s': `${VIEW_SECONDS}s` }}/>}<span>{item.label}</span></button>)}</div>}
      {plants.length > 2 && <SlideGroup className="wall-plants" role="group" aria-label="Plant" selector="[aria-pressed=true]">{plants.map(item => <button key={item.id} type="button" aria-pressed={item.id === current.id} onClick={() => choose(item.id)}>{item.label}</button>)}</SlideGroup>}
      {!tv && <button type="button" className="btn secondary wall-tv tv-open" onClick={() => go(`tv/oee-wall/${current.id}`)}><Monitor size={18}/>Open on TV</button>}
    </div>
    {error && <div className="notice" role="status">{error} Showing the last figures received.</div>}
    {!data ? !error && <div className="wall-empty" role="status"><strong>Loading lines</strong></div>
      : !lines.length ? <div className="wall-empty" role="status"><strong>No lines</strong><span>Your account has no production lines yet.</span></div>
      : <div className="wall-rows">{groups.map(([name, items]) => <PlantRow key={name} name={name} lines={items} view={phone ? phoneView : view.id} phone={phone} onHold={hold} now={Date.now() + (data.serverTime ? data.serverTime - data.receivedAt : 0)}/>)}</div>}
  </div>;
}
