import { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Search, Users } from 'lucide-react';
import './attendance.css';
import { readApiResponse } from './api.js';
import { Num, PageSkeleton, SlideGroup, Swap, useFlip } from './ui.jsx';

const time = value => new Date(value).toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function Portrait({ employee, updatedAt }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [employee.id, employee.photoUrl, updatedAt]);
  return <div className="attendance-portrait">{employee.photoUrl && !failed
    ? <img src={employee.photoUrl} alt={employee.name} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
    : <span aria-label="Photo unavailable">{employee.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('')}<small>{employee.photoUrl ? 'Photo unavailable' : 'No photo'}</small></span>}</div>;
}

export default function Attendance({ line }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [showOff, setShowOff] = useState(false);
  const offRef = useRef(null);
  const generation = useRef(0), flip = useFlip();
  useEffect(() => {
    const current = ++generation.current;
    let disposed = false, timer, controller;
    async function load() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      setBusy(true);
      try {
        const response = await fetch(`/api/attendance?line=${encodeURIComponent(line || '')}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const result = await readApiResponse(response);
        if (disposed || current !== generation.current) return;
        setData(result); setError('');
      } catch (e) {
        if (!disposed && current === generation.current) {
          if ([401, 403].includes(e.status)) setData(null);
          setError(e.name === 'AbortError' ? 'Attendance request timed out.' : e.message === 'Failed to fetch' ? 'Attendance connection lost.' : e.message);
        }
      } finally {
        clearTimeout(timeout);
        if (!disposed && current === generation.current) { setBusy(false); timer = setTimeout(load, 15000); }
      }
    }
    load();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { disposed = true; clearTimeout(timer); clearInterval(tick); controller?.abort(); };
  }, [attempt, line]);
  const outdated = data && (Boolean(error) || now - Date.parse(data.updatedAt) > 30000);
  const people = data?.employees || [];
  // Absent = due at work now but not clocked in. Off shift = clocked out outside their working hours (other shift, rest day).
  const kind = e => e.status === 'IN' ? 'IN' : e.duty === 'off' ? 'OFF' : 'OUT';
  const matches = people.filter(e => `${e.name} ${e.team} ${e.line} ${e.attendanceGroup || ''} ${e.team ? `team ${e.team} shift ${e.team}` : ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const visible = matches.filter(e => kind(e) !== 'OFF' && (filter === 'ALL' || kind(e) === filter)), offList = matches.filter(e => kind(e) === 'OFF'), offOpen = showOff || Boolean(search.trim() && offList.length);
  const teams = ['A', 'B', 'C', 'D', 'N'], shiftOf = e => teams.includes(e.team) ? e.team : null;
  const byTeam = (status, list) => [...teams.map(team => [team, team === 'N' ? 'Normal hours (N)' : `Team ${team}`]), [null, 'Team not set']].map(([team, title]) => [title, list.filter(e => shiftOf(e) === team)]).filter(([, group]) => group.length).map(([title, group]) => <div className="attendance-shift-group" key={title}><h3 data-flip={`g:${status}:${title}`}>{title} · {group.length}</h3><div className={`attendance-people ${outdated ? 'attendance-outdated' : ''}`}>{group.map(card)}</div></div>);
  const sections = [['IN', 'Present'], ['OUT', 'Absent']].map(([status, label]) => [status, label, visible.filter(e => kind(e) === status)]).filter(([, , list]) => list.length);
  function openOff() { setShowOff(true); requestAnimationFrame(() => offRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }
  const clocked = value => { const at = new Date(value), day = d => d.toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' }); return `Clocked in ${day(at) === day(new Date(now)) ? '' : `${at.toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short' })} `}${at.toLocaleTimeString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit' })}`; };
  const card = e => <article data-flip={e.id} className={`attendance-person person-${kind(e).toLowerCase()} ${e.checksheetShift?.state === 'finished' ? 'shift-finished' : ''}`} key={e.id}><Portrait employee={e} updatedAt={data.updatedAt}/><div className="attendance-person-details"><strong>{e.name}</strong><small>{e.team ? `Team ${e.team}` : 'Team not set'} · {e.line}{data.group.id === 'all' && e.attendanceGroup && e.attendanceGroup !== e.line ? ` · ${e.attendanceGroup}` : ''}</small>{e.hours && <small className="attendance-hours">{kind(e) === 'OFF' ? `Off now · works ${e.hours}` : e.hours}</small>}{e.checksheetShift && <small>{e.checksheetShift.state === 'finished' ? 'Shift finished' : e.checksheetShift.state === 'grace' ? 'Shift ending' : 'On shift'} · {e.checksheetShift.line} · {e.checksheetShift.overtime ? 'With OT' : 'No OT'}</small>}{e.assignment && <small>Planned: {e.assignment.line} · {e.assignment.shift_name}</small>}{e.clockedInAt && <small>{clocked(e.clockedInAt)}</small>}</div></article>;
  return <section ref={flip} className="attendance-page">
    <div className="section-head"><div><h1>Attendance</h1><p>Who is clocked in now. Updates every 15 seconds.</p></div><button className="btn secondary" disabled={busy} onClick={() => setAttempt(v => v + 1)}><RefreshCw size={18}/><Swap id={busy}>{busy ? 'Refreshing…' : 'Refresh'}</Swap></button></div>
    {error && <div className="connection-banner" role="alert">{error}{data && ' Showing the last successful update; these counts may be outdated.'}</div>}
    {!data && !error && <PageSkeleton variant="people" label="Loading attendance"/>}
    {data && <><div className="attendance-caption"><strong><Users size={20}/>{data.group.label}</strong><span role="status">{outdated ? 'Outdated · ' : ''}Updated {time(data.updatedAt)} MYT</span></div>
      <div className={`attendance-stats ${outdated ? 'attendance-outdated' : ''}`}>{[['in', 'IN', 'Present', 'Clocked in', data.in], ['out', 'OUT', 'Absent', 'Should be here now, not clocked in', data.absent ?? data.out]].map(([key, value, label, note, count]) => <button type="button" key={key} aria-pressed={filter === value} onClick={() => setFilter(f => f === value ? 'ALL' : value)} className={`attendance-stat attendance-${key}`}><span>{label}</span><strong><Num value={count}/></strong><small>{note}</small></button>)}<button type="button" className="attendance-stat attendance-off" onClick={openOff}><span>Not on shift now</span><strong><Num value={data.offShift ?? 0}/></strong><small>Other shift or rest day · not counted as absent</small></button></div>
      <div className="attendance-tools"><label className="attendance-search"><Search size={18}/><input aria-label="Search employees" placeholder="Search name, team or line…" value={search} onChange={e => setSearch(e.target.value)}/></label><SlideGroup className="attendance-filters" aria-label="Filter people on shift" selector="[aria-pressed=true]">{[['ALL', 'On shift'], ['IN', 'Present'], ['OUT', 'Absent']].map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</SlideGroup></div>
      {people.some(e => e.status !== 'IN' && e.duty === 'unknown') && <span className="attendance-result-count">People with no team or working hours count as absent.{data.canSetShiftTeam ? ' Set teams in Executive Workspace → Shift and line.' : ''}</span>}
      {!data.total ? <div className="notice">No active production employees match this line. Ask your administrator to check the line mapping.</div> : <>{!visible.length ? <div className="notice">{search.trim() ? 'No one on shift matches this search.' : filter === 'OUT' ? 'No one is absent.' : 'No one is on shift now.'}</div> : sections.map(([status, label, list]) => <section key={status} className={`attendance-section attendance-section-${status.toLowerCase()}`}><h2 data-flip={`s:${status}`}>{label} · {list.length}</h2>{byTeam(status, list)}</section>)}
      {offList.length > 0 && <section ref={offRef} className={`attendance-section attendance-section-off ${offOpen ? 'open' : ''}`}><button type="button" className="attendance-off-toggle" aria-expanded={offOpen} onClick={() => setShowOff(v => !v)}><h2>Not on shift now · {offList.length}</h2><span>{offOpen ? 'Hide' : 'Show'}<ChevronDown size={18}/></span></button>{offOpen && byTeam('OFF', offList)}</section>}</>}
    </>}
  </section>;
}
