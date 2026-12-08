import { useEffect, useState } from 'react';
import { Check, CopyPlus, Lock, Minus, Plus, RefreshCw, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react';
import { api } from './api.js';
import { PageSkeleton } from './ui.jsx';
import { cleanRestTable, maxRests, restMinutes } from '../shared/restSchedule.js';
import { cleanModelChangeMinutes } from '../shared/downtimeCodes.js';
import { TimeField } from './TimeWheel.jsx';
import './rest-times.css';

// Settings → Rest times: executives and managers see the times; only a developer changes them (read-only for the rest). Each shift is drawn as a bar from its start to its end with the
// rests on it in rest yellow, so a typo (16:15 instead of 12:15) shows at once. Saving applies straight away, also to the
// running shift; rests it has already started keep their times and count as its first rests (no second rest). Friday can have its own times (e.g. a longer rest for Friday prayers).
const when = value => new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' });
const minutesOf = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const span = { day: ['08:00', 495], night: ['16:15', 495], dayOt: ['08:00', 720], nightOt: ['20:00', 720] };
const offset = (kind, t) => (minutesOf(t) - minutesOf(span[kind][0]) + 1440) % 1440;
const valid = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
// The last hour of each shift, for the time wheel (a night shift runs past midnight).
const lastHour = kind => { const m = (minutesOf(span[kind][0]) + span[kind][1] - 1) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:00`; };

function ShiftTrack({ kind, rows }) {
  const [start, length] = span[kind], ticks = [];
  for (let m = 60 - minutesOf(start) % 60; m < length; m += 60) ticks.push(m);
  return <div className="rest-track" aria-hidden="true">
    {ticks.map(m => <i key={m} style={{ left: `${m / length * 100}%` }} data-hour={String((minutesOf(start) + m) / 60 % 24).padStart(2, '0')}/>)}
    {rows.filter(([a, b]) => valid(a) && valid(b)).map(([a, b], i) => { const left = offset(kind, a), width = restMinutes([a, b]); return left + width <= length && width > 0 ? <b key={i} style={{ left: `${left / length * 100}%`, width: `${width / length * 100}%` }}/> : null; })}
  </div>;
}

export default function RestTimes({ line }) {
  const [data, setData] = useState(null), [draft, setDraft] = useState(null), [also, setAlso] = useState([]), [day, setDay] = useState('normal');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState('');
  async function load() { try { const next = await api('/rest-times'); setData(next); const own = next.lines.find(l => l.line === line); setDraft(own ? structuredClone(own.table) : null); setAlso([]); } catch (e) { setError(e.message); } }
  useEffect(() => { setData(null); setError(''); setSaved(''); load(); }, [line]);
  if (error && !data) return <div className="page-content"><div className="form-error">{error}</div></div>;
  if (!data) return <PageSkeleton variant="table" label="Loading rest times"/>;
  const own = data.lines.find(l => l.line === line);
  if (!own || !draft) return <div className="page-content"><p className="hint">{line} is not one of your lines.</p></div>;
  const others = data.lines.map(l => l.line).filter(l => l !== line), locked = !data.canEdit;
  const friday = day === 'friday', table = friday ? draft.friday : draft;
  const edit = (kind, change) => { setSaved(''); setError(''); setDraft(d => friday ? { ...d, friday: { ...d.friday, [kind]: change(d.friday[kind]) } } : { ...d, [kind]: change(d[kind]) }); };
  const setFriday = value => { setSaved(''); setError(''); setDraft(d => ({ ...d, friday: value })); };
  let problem = ''; try { cleanRestTable(draft); } catch (e) { problem = e.message; }
  const changed = JSON.stringify(draft) !== JSON.stringify(own.table);
  async function save(event) {
    event.preventDefault(); if (busy || problem) return;
    setBusy(true); setError('');
    try { const targets = [line, ...also]; await api('/rest-times', { lines: targets, table: draft }, 'PUT'); setSaved(targets.length > 1 ? `Saved for ${targets.join(', ')}.` : 'Saved. The line follows the new times now.'); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <><form className={`rest-times${locked ? ' rest-locked' : ''}`} onSubmit={save}>
    <div className="page-intro"><div><h1>Rest times · {line}</h1><p>Rest starts and ends by itself at these times. Output keeps counting; the plan and operating time stop.</p></div></div>
    <p className="rest-times-source">{own.custom ? <><Check size={15}/>Saved by {own.updatedBy} · {when(own.updatedAt)}</> : 'Standard times for this line'}</p>
    {locked && <p className="rest-lock-note"><Lock size={16}/>Locked. Only a developer can change rest times.</p>}
    <div className="rest-day" role="group" aria-label="Which days">{[['normal', 'Sat – Thu'], ['friday', 'Friday']].map(([v, l]) => <button key={v} type="button" className={`btn ${day === v ? 'primary' : 'secondary'}`} aria-pressed={day === v} onClick={() => setDay(v)}>{l}{v === 'friday' && <small>{draft.friday ? 'Own times' : 'Same as other days'}</small>}</button>)}</div>
    {friday && !draft.friday && <div className="panel rest-friday-off"><p>Friday uses the same rest times as the other days.</p>{!locked && <button type="button" className="btn primary" onClick={() => setFriday(structuredClone(Object.fromEntries(data.kinds.map(k => [k.key, draft[k.key]]))))}><CopyPlus size={18}/>Set Friday rest times</button>}</div>}
    {friday && draft.friday && <p className="rest-friday-note">Used on Friday shifts (a night shift counts as Friday when it starts on Friday). {!locked && <button type="button" className="text-btn" onClick={() => setFriday(null)}><Undo2 size={16}/>Same as other days</button>}</p>}
    {table && <fieldset className="rest-kinds" disabled={locked}>{data.kinds.map(({ key, label: name, hours }) => {
      const rows = table[key], label = friday ? `Friday ${name}` : name;
      return <section key={key} className="panel rest-kind" aria-labelledby={`rest-${key}`}>
        <header><h2 id={`rest-${key}`}>{name}</h2><span>{hours}</span></header>
        <ShiftTrack kind={key} rows={rows}/>
        <ul>{rows.map(([from, to], i) => <li key={i}>
          <TimeField label={`${label} rest ${i + 1} start`} value={from} from={span[key][0]} to={lastHour(key)} onChange={next => edit(key, r => r.map((row, j) => j === i ? [next, row[1]] : row))}/>
          <span aria-hidden="true">to</span>
          <TimeField label={`${label} rest ${i + 1} end`} value={to} from={span[key][0]} to={lastHour(key)} onChange={next => edit(key, r => r.map((row, j) => j === i ? [row[0], next] : row))}/>
          <em>{valid(from) && valid(to) && restMinutes([from, to]) > 0 ? `${restMinutes([from, to])} min` : ''}</em>
          {!locked && <button type="button" className="icon-btn" aria-label={`Remove ${label} rest ${from} to ${to}`} onClick={() => edit(key, r => r.filter((_, j) => j !== i))}><Trash2 size={18}/></button>}
        </li>)}</ul>
        {!rows.length && <p className="hint">No rest in this shift.</p>}
        {!locked && rows.length < maxRests && <button type="button" className="text-btn rest-add" onClick={() => edit(key, r => [...r, r.length ? [r.at(-1)[1], r.at(-1)[1]] : [span[key][0], span[key][0]]])}><Plus size={16}/>Add rest</button>}
      </section>;
    })}</fieldset>}
    {!locked && others.length > 0 && <fieldset className="rest-also"><legend>Also use these times on</legend>{others.map(other => <label key={other}><input type="checkbox" checked={also.includes(other)} onChange={e => setAlso(a => e.target.checked ? [...a, other] : a.filter(x => x !== other))}/>{other}</label>)}<button type="button" className="text-btn" onClick={() => setAlso(also.length === others.length ? [] : others)}>{also.length === others.length ? 'None' : 'All lines'}</button></fieldset>}
    {(problem || error) && <div className="form-error" role="alert">{problem || error}</div>}
    {saved && <p className="list-success" role="status"><Check size={16}/>{saved}</p>}
    {!locked && <div className="rest-actions">
      <button type="submit" className="btn primary" disabled={busy || !!problem || !changed && !also.length}><Save size={18}/>{busy ? 'Saving…' : 'Save rest times'}</button>
      <button type="button" className="btn secondary" disabled={busy || JSON.stringify(draft) === JSON.stringify({ ...own.defaults, friday: draft.friday })} onClick={() => { setSaved(''); setDraft(d => ({ ...structuredClone(own.defaults), friday: d.friday })); }}><RotateCcw size={18}/>Standard times</button>
    </div>}
  </form><ModelChangeTime line={line}/></>;
}

// Model change time per line: the Model Change timer counts down from it and ends by itself. Applies to the next
// Model Change started on the line; one already running keeps its time.
function ModelChangeTime({ line }) {
  const [data, setData] = useState(null), [minutes, setMinutes] = useState(''), [also, setAlso] = useState([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState('');
  async function load() { try { const next = await api('/model-change-times'); setData(next); setMinutes(next.lines.find(l => l.line === line)?.minutes ?? ''); setAlso([]); } catch (e) { setError(e.message); } }
  useEffect(() => { setData(null); setError(''); setSaved(''); load(); }, [line]);
  const own = data?.lines.find(l => l.line === line);
  if (!own) return error ? <div className="form-error">{error}</div> : null;
  const others = data.lines.map(l => l.line).filter(l => l !== line);
  let problem = ''; try { cleanModelChangeMinutes(minutes); } catch (e) { problem = e.message; }
  const set = value => { setSaved(''); setError(''); setMinutes(value); };
  const step = by => set(Math.min(240, Math.max(1, (Number(minutes) || 0) + by)));
  async function save(event) {
    event.preventDefault(); if (busy || problem) return;
    setBusy(true); setError('');
    try { const targets = [line, ...also]; await api('/model-change-times', { lines: targets, minutes: Number(minutes) }, 'PUT'); setSaved(targets.length > 1 ? `Saved for ${targets.join(', ')}.` : 'Saved. The next model change uses this time.'); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <form className="rest-times model-change-time" onSubmit={save}>
    <section className="panel rest-kind" aria-labelledby="model-change-time">
      <header><h2 id="model-change-time"><RefreshCw size={20}/>Model change time · {line}</h2><span>Standard {own.standard} min</span></header>
      <p className="hint">Model Change counts down from this time and ends by itself. A model change already running keeps its time.</p>
      <div className="model-change-stepper">
        <button type="button" className="btn secondary" aria-label="5 minutes less" disabled={busy || Number(minutes) <= 1} onClick={() => step(-5)}><Minus size={20}/>5</button>
        <label><input type="number" inputMode="numeric" min={1} max={240} step={1} required aria-label="Model change minutes" value={minutes} onChange={e => set(e.target.value === '' ? '' : Number(e.target.value))}/><span>min</span></label>
        <button type="button" className="btn secondary" aria-label="5 minutes more" disabled={busy || Number(minutes) >= 240} onClick={() => step(5)}><Plus size={20}/>5</button>
      </div>
      <p className="rest-times-source">{own.custom ? <><Check size={15}/>Saved by {own.updatedBy} · {when(own.updatedAt)}</> : 'Standard time for this line'}</p>
    </section>
    {others.length > 0 && <fieldset className="rest-also"><legend>Also use this time on</legend>{others.map(other => <label key={other}><input type="checkbox" checked={also.includes(other)} onChange={e => setAlso(a => e.target.checked ? [...a, other] : a.filter(x => x !== other))}/>{other}</label>)}<button type="button" className="text-btn" onClick={() => setAlso(also.length === others.length ? [] : others)}>{also.length === others.length ? 'None' : 'All lines'}</button></fieldset>}
    {(problem || error) && <div className="form-error" role="alert">{problem || error}</div>}
    {saved && <p className="list-success" role="status"><Check size={16}/>{saved}</p>}
    <div className="rest-actions">
      <button type="submit" className="btn primary" disabled={busy || !!problem || Number(minutes) === own.minutes && !also.length}><Save size={18}/>{busy ? 'Saving…' : 'Save model change time'}</button>
      <button type="button" className="btn secondary" disabled={busy || Number(minutes) === own.standard} onClick={() => set(own.standard)}><RotateCcw size={18}/>Standard time</button>
    </div>
  </form>;
}
