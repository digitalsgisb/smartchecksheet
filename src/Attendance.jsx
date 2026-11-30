import SmoothSelect from './SmoothSelect.jsx';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Search, Users } from 'lucide-react';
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
  const [group, setGroup] = useState('');
  const [data, setData] = useState(null);
  const [groups, setGroups] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  const generation = useRef(0), flip = useFlip();
  useEffect(() => {
    const current = ++generation.current;
    let disposed = false, timer, controller;
    async function load() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      setBusy(true);
      try {
        const response = await fetch(`/api/attendance?line=${encodeURIComponent(line || '')}${group ? `&group=${encodeURIComponent(group)}` : ''}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const result = await readApiResponse(response);
        if (disposed || current !== generation.current) return;
        if (result.groups) setGroups(result.groups);
        setData(result); setError('');
      } catch (e) {
        if (!disposed && current === generation.current) {
          if ([401, 403].includes(e.status)) setData(null);
          if (Array.isArray(e.data?.groups)) setGroups(e.data.groups);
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
  }, [group, attempt, line]);
  const outdated = data && (Boolean(error) || now - Date.parse(data.updatedAt) > 30000);
  const people = data?.employees || [];
  const visible = people.filter(e => (filter === 'ALL' || e.status === filter) && `${e.name} ${e.team} ${e.line} ${e.attendanceGroup || ''} ${e.team ? `shift ${e.team}` : ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const shiftOf = e => ['A', 'B', 'C', 'D', 'N'].includes(e.team) ? e.team : null, byShift = (a, b) => (shiftOf(a) || 'Z').localeCompare(shiftOf(b) || 'Z');
  const sections = [['IN', 'Present', visible.filter(e => e.status === 'IN').sort(byShift)], ['OUT', 'Absent', visible.filter(e => e.status !== 'IN').sort(byShift)]].filter(([, , list]) => list.length);
  function select(value) { setData(null); setError(''); setGroup(value); }
  const card = e => <article data-flip={e.id} className={`attendance-person person-${e.status.toLowerCase()} ${e.checksheetShift?.state === 'finished' ? 'shift-finished' : ''}`} key={e.id}><Portrait employee={e} updatedAt={data.updatedAt}/><div className="attendance-person-details"><strong>{e.name}</strong>{data.group.id === 'all' && e.attendanceGroup && <small>{e.attendanceGroup}</small>}{e.checksheetShift && <small>{e.checksheetShift.state === 'finished' ? 'Shift finished' : e.checksheetShift.state === 'grace' ? 'Shift ending' : 'On shift'} · {e.checksheetShift.line} · {e.checksheetShift.overtime ? 'WITH OT' : 'NO OT'}</small>}<small>{e.productionGroup?.label || 'Production group not assigned'}</small>{e.assignment && <small>Planned: {e.assignment.line} · {e.assignment.shift_name}</small>}<small>{e.team ? `Team ${e.team}` : 'Team unassigned'} · {e.line}</small>{e.clockedInAt && <small>Clocked in {new Date(e.clockedInAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}</small>}</div></article>;
  return <section ref={flip} className="attendance-page">
    <div className="section-head"><div><h1>Attendance</h1><p>Current clock-in status for your production group. Refreshes every 15 seconds.</p></div><button className="btn secondary" disabled={busy} onClick={() => setAttempt(v => v + 1)}><RefreshCw size={18}/><Swap id={busy}>{busy ? 'Refreshing…' : 'Refresh'}</Swap></button></div>
    {groups.length > 1 && <label className="field attendance-group"><span>Production group</span><SmoothSelect ariaLabel="Production group" items={groups.map(g => ({value:g.id,label:g.label}))} value={group || data?.group.id || groups[0].id} onChange={select}/></label>}
    {error && <div className="connection-banner" role="alert">{error}{data && ' Showing the last successful update; these counts may be outdated.'}</div>}
    {!data && !error && <PageSkeleton variant="people" label="Loading attendance"/>}
    {data && <><div className="attendance-caption"><strong><Users size={20}/>{data.group.label}</strong><span role="status">{outdated ? 'Outdated · ' : ''}Updated {time(data.updatedAt)} MYT</span></div>
      <div className={`attendance-stats ${outdated ? 'attendance-outdated' : ''}`}>{[['in', 'Present'], ['out', 'Absent']].map(([key, label]) => <article key={key} className={`attendance-stat attendance-${key}`}><span>{label}</span><strong><Num value={data[key]}/></strong></article>)}</div>
      <p className="hint">Present = clocked in now (Smart Attendance). Absent includes people on the other shift or rest day.{data.canSetShiftTeam ? ' Set each person’s shift and line in Executive Workspace → Shift and line.' : ''}</p>
      <div className="attendance-tools"><label className="attendance-search"><Search size={18}/><input aria-label="Search employees" placeholder="Search name, team or shift…" value={search} onChange={e => setSearch(e.target.value)}/></label><SlideGroup className="attendance-filters" aria-label="Filter attendance" selector="[aria-pressed=true]">{[['ALL', 'Everyone'], ['IN', 'Present'], ['OUT', 'Absent']].map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</SlideGroup></div>
      <span className="attendance-result-count">{visible.length} of {data.total} employees</span>
      {!data.total ? <div className="notice">No active production employees match this attendance group. Ask your administrator to check the line mapping.</div> : !visible.length ? <div className="notice">No employees match this search and status.</div> : sections.map(([status, label, list]) => <section key={status} className={`attendance-section attendance-section-${status.toLowerCase()}`}><h2 data-flip={`s:${status}`}>{label} · {list.length}</h2>{[['A', 'Shift A'], ['B', 'Shift B'], ['N', 'Normal hours (N)'], [null, 'Shift not set']].map(([team, title]) => [title, list.filter(e => shiftOf(e) === team)]).filter(([, group]) => group.length).map(([title, group]) => <div className="attendance-shift-group" key={title}><h3 data-flip={`g:${status}:${title}`}>{title} · {group.length}</h3><div className={`attendance-people ${outdated ? 'attendance-outdated' : ''}`}>{group.map(card)}</div></div>)}</section>)}
    </>}
  </section>;
}
