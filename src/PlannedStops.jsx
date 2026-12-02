import { useEffect, useRef, useState } from 'react';
import { CalendarClock, CirclePause, Plus, Trash2, X } from 'lucide-react';
import { api } from './api.js';
import { bookingReasons, maxBookings, liveBookings, bookingAt, nextBooking } from '../shared/plannedStops.js';
import { clockText, countdown, useServerNow, chime } from './RestNotice.jsx';
import { TimeWheel } from './TimeWheel.jsx';
import './planned-stops.css';

// Planned stops booked in advance (agreed 2026-12-02). Right after the shift form: "Any planned stop this shift?"; later from
// the checksheet. The shift is drawn as one bar (rests yellow, bookings blue) and the stop being booked shows on it while it
// is chosen, so a wrong time is seen before saving. A booking can be cancelled until it starts.
const durations = [10, 15, 30, 45, 60];
const hm = t => clockText(t);
// The next whole quarter hour at least 10 minutes away, inside the shift: a sensible first start time.
const firstStart = (shift, now) => { const q = 15 * 60000, t = Math.ceil((now + 10 * 60000) / q) * q; return hm(Math.min(t, Date.parse(shift.endAt) - q)); };
const startMs = (shift, hhmm) => { if (!/^\d\d:\d\d$/.test(hhmm)) return NaN; const start = Date.parse(shift.startAt), day = Date.parse(`${shift.date}T${hhmm}:00+08:00`); return day < start ? day + 86400000 : day; };
const stateOf = (b, now) => b.cancelledAt ? 'cancelled' : b.outcome === 'not taken' ? 'missed' : b.to <= now ? 'done' : b.from <= now ? 'now' : 'booked';
const stateText = { booked: 'Booked', now: 'Now', done: 'Done', missed: 'Not taken', cancelled: 'Cancelled' };

function ShiftBar({ shift, rests, bookings, draft, now }) {
  const from = Date.parse(shift.startAt), to = Date.parse(shift.endAt), span = to - from, pos = t => `${Math.max(0, Math.min(100, (t - from) / span * 100))}%`, width = (a, b) => `${Math.max(0.4, (Math.min(b, to) - Math.max(a, from)) / span * 100)}%`;
  const hours = []; for (let t = Math.ceil(from / 3600000) * 3600000; t < to; t += 3600000) hours.push(t);
  return <div className="stop-bar" aria-hidden="true">
    <div className="stop-bar-track">
      {hours.map(t => <i key={t} className="stop-bar-hour" style={{ left: pos(t) }}/>)}
      {rests.map(r => <b key={r.from} className="stop-bar-rest" style={{ left: pos(r.from), width: width(r.from, r.to) }}/>)}
      {bookings.map(b => <b key={b.id} className={`stop-bar-stop ${stateOf(b, now)}`} style={{ left: pos(b.from), width: width(b.from, b.to) }}><span>{b.reason}</span></b>)}
      {draft && <b className={`stop-bar-stop draft${draft.bad ? ' bad' : ''}`} style={{ left: pos(draft.from), width: width(draft.from, draft.to) }}/>}
      {now > from && now < to && <i className="stop-bar-now" style={{ left: pos(now) }}/>}
    </div>
    <div className="stop-bar-scale">{hours.filter((_, i) => hours.length < 10 || i % 2 === 0).map(t => <span key={t} style={{ left: pos(t) }}>{hm(t).slice(0, 2)}</span>)}</div>
  </div>;
}

export default function PlannedStopSheet({ state, first = false, writable, onClose }) {
  const shift = state.shift, now = useServerNow(state.serverTime), all = state.bookings || [], live = liveBookings(all);
  const [adding, setAdding] = useState(!first && writable && !live.length ? true : false);
  const [start, setStart] = useState(() => firstStart(shift, Date.now())), [minutes, setMinutes] = useState(30), [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const dialog = useRef(null);
  useEffect(() => { const esc = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [onClose]);
  const from = startMs(shift, start), draft = adding && Number.isFinite(from) ? { from, to: from + minutes * 60000 } : null;
  // What is wrong with the stop being chosen, said before Book is pressed (the server checks the same).
  const clash = draft && ((state.rests || []).find(r => r.from < draft.to && draft.from < r.to) || live.find(b => b.from < draft.to && draft.from < b.to));
  const problem = !draft ? '' : draft.from < Date.parse(shift.startAt) || draft.to > Date.parse(shift.endAt) ? `It must end by ${hm(Date.parse(shift.endAt))}, the end of the shift.` : draft.from <= now ? 'That time has passed. Choose a later start.' : clash ? (clash.id ? `It overlaps the planned stop at ${hm(clash.from)}.` : `It overlaps rest ${hm(clash.from)} – ${hm(clash.to)}.`) : '';
  if (draft) draft.bad = !!problem;
  async function save(event) {
    event.preventDefault(); if (busy) return; setBusy(true); setError('');
    try { await api('/planned-stops', { start, minutes, reason }); setAdding(false); setReason(''); setStart(s => hm(startMs(shift, s) + minutes * 60000 + 30 * 60000)); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function cancel(b) {
    if (!window.confirm(`Cancel the planned stop at ${hm(b.from)} (${b.reason})?`)) return;
    try { await api(`/planned-stops/${encodeURIComponent(b.id)}`, {}, 'DELETE'); } catch (e) { setError(e.message); }
  }
  const shown = all.filter(b => !b.cancelledAt).sort((a, b) => a.from - b.from), full = live.length >= maxBookings;
  return <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="modal stop-sheet" role="dialog" aria-modal="true" aria-labelledby="stop-sheet-title" ref={dialog}>
      <header><h2 id="stop-sheet-title">{first ? 'Any planned stop this shift?' : 'Planned stops'}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}><X size={22}/></button></header>
      <div className="modal-body">
        <p className="stop-sheet-lead">{shift.shift} shift · {hm(Date.parse(shift.startAt))} – {hm(Date.parse(shift.endAt))}. The plan stays flat during a booked stop, even if it is not started.</p>
        <ShiftBar shift={shift} rests={state.rests || []} bookings={shown} draft={draft} now={now}/>
        {shown.length > 0 && <ul className="stop-list">{shown.map(b => { const st = stateOf(b, now); return <li key={b.id} className={st}>
          <span className="stop-list-time">{hm(b.from)} – {hm(b.to)}</span><span className="stop-list-what"><strong>{b.reason}</strong><small>{b.minutes} min · by {b.by}</small></span><em>{stateText[st]}</em>
          {st === 'booked' && writable && <button type="button" className="icon-btn" aria-label={`Cancel planned stop at ${hm(b.from)}`} onClick={() => cancel(b)}><Trash2 size={20}/></button>}
        </li>; })}</ul>}
        {adding ? <form className="stop-form" onSubmit={save}>
          <div className="stop-start"><span>Starts at</span><TimeWheel value={start} onChange={next => { setStart(next); setError(''); }} from={hm(Date.parse(shift.startAt))} to={hm(Date.parse(shift.endAt) - 60000)} label="Planned stop start"/></div>
          <fieldset className="stop-chips"><legend>How long</legend>{durations.map(d => <button type="button" key={d} aria-pressed={minutes === d} onClick={() => { setMinutes(d); setError(''); }}>{d} min</button>)}
            <label className="stop-other"><span className="sr-only">Other minutes</span><input type="number" inputMode="numeric" min="5" max="240" value={durations.includes(minutes) ? '' : minutes} placeholder="Other" onChange={e => setMinutes(Number(e.target.value) || 0)}/></label></fieldset>
          <fieldset className="stop-chips"><legend>Reason</legend>{bookingReasons.map(r => <button type="button" key={r} aria-pressed={reason === r} onClick={() => { setReason(r); setError(''); }}>{r}</button>)}</fieldset>
          {draft && <p className={`stop-preview${draft.bad ? ' bad' : ''}`}><CirclePause size={18}/>{hm(draft.from)} – {hm(draft.to)}{reason ? ` · ${reason}` : ''}{problem && <small>{problem}</small>}</p>}
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="stop-actions"><button type="submit" className="btn primary" disabled={busy || !reason || !(minutes >= 5) || !!problem}><Plus size={20}/>{busy ? 'Booking…' : 'Book planned stop'}</button><button type="button" className="btn secondary" onClick={() => { setAdding(false); setError(''); }}>Back</button></div>
        </form> : <>
          {error && <div className="form-error" role="alert">{error}</div>}
          {!shown.length && !first && <p className="hint">No planned stop booked for this shift.</p>}
          <div className="stop-actions">
            {writable && !full && <button type="button" className={`btn ${first && !shown.length ? 'secondary' : 'primary'}`} onClick={() => setAdding(true)}><CalendarClock size={20}/>{shown.length ? 'Add another' : 'Add planned stop'}</button>}
            {first && !shown.length ? <button type="button" className="btn primary" autoFocus onClick={onClose}>No planned stop</button> : <button type="button" className="btn secondary" onClick={onClose}>Done</button>}
          </div>
          {full && <p className="hint">Up to {maxBookings} planned stops per shift.</p>}
        </>}
      </div>
    </section>
  </div>;
}

// Reminders, in planned-stop blue (the rest notice's pattern): a card 5 min before; at the start a dialog with the stop ready
// to start ("Not yet" brings it back 5 min later, until the booking ends). The line's own Planned Stop timer is the record.
const SOON_MS = 5 * 60000, SNOOZE_MS = 5 * 60000;
export function PlannedStopNotice({ state, canStart, sound = false, paused = false, startStop, openTimer }) {
  const now = useServerNow(state.serverTime), list = state.bookings || [];
  const [closed, setClosed] = useState({}), [snoozed, setSnoozedState] = useState(() => { try { return JSON.parse(sessionStorage.getItem('planned-stop-snooze') || '{}'); } catch { return {}; } }), [busy, setBusy] = useState(false), [error, setError] = useState('');
  // "Not yet" is kept for this tab, so opening another page or reloading does not bring the popup straight back.
  const setSnoozed = change => setSnoozedState(prev => { const next = change(prev); try { sessionStorage.setItem('planned-stop-snooze', JSON.stringify(next)); } catch { /* per-tab convenience only */ } return next; });
  const heard = useRef(new Set());
  const due = bookingAt(list, now), soon = !due && nextBooking(list, now), t = state.timer;
  const stopping = state.live?.mode === 'PLANNED STOP' || t?.status === 'running' && t.category === 'Planned Stop';
  const phase = due ? (stopping || state.live?.mode === 'REST' ? null : (snoozed[due.id] || 0) > now ? null : 'due') : soon && soon.from - now <= SOON_MS ? 'soon' : null;
  const b = due || soon;
  useEffect(() => { if (!phase || !b) return; const id = `${b.id}:${phase}:${snoozed[b.id] || 0}`; if (heard.current.has(id)) return; heard.current.add(id); if (sound) chime(phase === 'due' ? 'start' : 'soon'); }, [phase, b?.id, sound, snoozed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!phase || !b || paused) return null;
  if (phase === 'soon') {
    if (closed[b.id]) return null;
    return <div className="rest-card stop-card" role="status">
      <span className="rest-card-icon"><CirclePause size={26}/></span>
      <span className="rest-card-text"><strong>Planned stop at {hm(b.from)}</strong><small>{b.reason} · {b.minutes} min · in {countdown(b.from - now)}</small></span>
      <button className="rest-card-close" aria-label="Close reminder" onClick={() => setClosed(c => ({ ...c, [b.id]: true }))}><X size={18}/></button>
    </div>;
  }
  const otherTimer = t && t.status !== 'idle';
  async function start() {
    setBusy(true); setError('');
    try { await startStop(b, Math.max(1, Math.round((b.to - now) / 60000))); setSnoozed(s => ({ ...s, [b.id]: b.to })); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <div className="modal-overlay stop-due-overlay">
    <section className="modal stop-due" role="alertdialog" aria-modal="true" aria-labelledby="stop-due-title" aria-describedby="stop-due-text">
      <span className="stop-due-icon"><CirclePause size={40}/></span>
      <h2 id="stop-due-title">Planned stop now</h2>
      <p id="stop-due-text"><strong>{b.reason}</strong> {hm(b.from)} – {hm(b.to)}<br/><span>Booked by {b.by}. Ends in {countdown(b.to - now)}.</span></p>
      {otherTimer && <p className="stop-due-note">A downtime timer is open. Log it first, then start the planned stop.</p>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="stop-due-actions">
        {canStart && (otherTimer ? <button className="btn primary" onClick={openTimer}>Open timer</button> : <button className="btn primary" autoFocus disabled={busy} onClick={start}><CirclePause size={22}/>{busy ? 'Starting…' : 'Start planned stop'}</button>)}
        <button className="btn secondary" onClick={() => setSnoozed(s => ({ ...s, [b.id]: now + SNOOZE_MS }))}>Not yet</button>
      </div>
      <small className="stop-due-foot">The plan stays flat until {hm(b.to)} either way.</small>
    </section>
  </div>;
}
