import { memo, useCallback, useEffect, useState } from 'react';
import { Check, Clock3 } from 'lucide-react';
import { WheelColumn } from './DurationWheel.jsx';
import './time-wheel.css';

// A time of day set by scrolling, like a phone alarm (the downtime timer's wheel). Hours run in shift order from `from` to
// `to` (a night shift goes past midnight: 20, 21 … 23, 00 … 08), minutes in steps of `step`.
const hourOf = t => Number(String(t).slice(0, 2)), minuteOf = t => Number(String(t).slice(3, 5));
const pad = n => String(n).padStart(2, '0');
export const shiftHours = (from, to) => { const list = [], end = hourOf(to); for (let h = hourOf(from), i = 0; i < 25; h = (h + 1) % 24, i++) { list.push(h); if (h === end) break; } return list; };

export const TimeWheel = memo(function TimeWheel({ value, onChange, from = '00:00', to = '23:00', step = 5, label = 'Time' }) {
  const valid = /^\d\d:\d\d$/.test(value || ''), hours = shiftHours(from, to);
  const h = valid ? hourOf(value) : hours[0], m = valid ? minuteOf(value) : 0;
  const minutes = Array.from({ length: 60 / step }, (_, i) => i * step); if (!minutes.includes(m)) minutes.push(m), minutes.sort((a, b) => a - b);
  const hourList = hours.includes(h) ? hours : [h, ...hours];
  const setHour = useCallback(next => onChange(`${pad(next)}:${pad(m)}`), [onChange, m]);
  const setMinute = useCallback(next => onChange(`${pad(h)}:${pad(next)}`), [onChange, h]);
  return <div className="time-wheel" role="group" aria-label={label}><div className="duration-wheel-frame time-wheel-frame"><div className="duration-wheel-selection" aria-hidden="true"/>
    <WheelColumn label="Hour" values={hourList} value={h} onChange={setHour}/><span className="duration-wheel-colon" aria-hidden="true">:</span><WheelColumn label="Minute" values={minutes} value={m} onChange={setMinute}/>
  </div></div>;
});

// A time shown as a big button; tapping it opens the wheel. For forms with several times (Rest times).
export function TimeField({ value, onChange, from, to, step = 5, label }) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(value);
  useEffect(() => { if (!open) return; const esc = e => { if (e.key === 'Escape') setOpen(false); }; window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [open]);
  return <>
    <button type="button" className="time-field" aria-label={`${label}: ${value || 'not set'}. Change`} onClick={() => { setDraft(/^\d\d:\d\d$/.test(value || '') ? value : from); setOpen(true); }}><Clock3 size={18} aria-hidden="true"/>{value || '--:--'}</button>
    {open && <div className="modal-overlay time-field-overlay" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
      <section className="modal time-field-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <h2>{label}</h2>
        <TimeWheel value={draft} onChange={setDraft} from={from} to={to} step={step} label={label}/>
        <div className="time-field-actions"><button type="button" className="btn secondary" onClick={() => setOpen(false)}>Cancel</button><button type="button" className="btn primary" autoFocus onClick={() => { onChange(draft); setOpen(false); }}><Check size={20}/>Set {draft}</button></div>
      </section>
    </div>}
  </>;
}
