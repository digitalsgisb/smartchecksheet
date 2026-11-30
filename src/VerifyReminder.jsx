import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { lineUrl } from './api.js';
import './verify-reminder.css';

const CHECK_EVERY = 5 * 60000, REMIND_AGAIN = 30 * 60000, SHOW_FOR = 5000;
// Kept across page visits so returning to the checksheet does not repeat a reminder shown in the last 30 minutes.
const reminded = new Map();

// A short reminder on the checksheet when repairs on this line are waiting for production to verify.
// It appears on arrival, when a new repair comes in, and again every 30 minutes while any remain; it closes itself after 5 seconds.
export default function VerifyReminder({ line, paused, go }) {
  const [jobs, setJobs] = useState(null), [shown, setShown] = useState(false), [closing, setClosing] = useState(false);
  const last = useRef(null); if (!reminded.has(line)) reminded.set(line, { count: 0, at: 0 }); last.current = reminded.get(line);
  useEffect(() => {
    let disposed = false, timer, controller;
    async function load() {
      controller = new AbortController();
      try {
        const response = await fetch(lineUrl('/cmms/work-orders', line), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (response.ok) { const data = await response.json(); if (!disposed) setJobs((data.orders || []).filter(o => o.status === 'resolved').sort((a, b) => Date.parse(b.resolvedAt || b.updatedAt) - Date.parse(a.resolvedAt || a.updatedAt))); }
      } catch {} // CMMS unavailable or not set up: stay quiet on the checksheet.
      finally { if (!disposed) timer = setTimeout(load, CHECK_EVERY); }
    }
    load(); return () => { disposed = true; clearTimeout(timer); controller?.abort(); };
  }, [line]);
  useEffect(() => {
    const due = () => jobs?.length && !paused && (jobs.length > last.current.count || Date.now() - last.current.at >= REMIND_AGAIN);
    if (due()) { Object.assign(last.current, { count: jobs.length, at: Date.now() }); setClosing(false); setShown(true); }
    else if (jobs) last.current.count = Math.min(last.current.count, jobs.length); // a verified job lowers the count, so the next new one reminds again
    const timer = setInterval(() => { if (due()) { Object.assign(last.current, { count: jobs.length, at: Date.now() }); setClosing(false); setShown(true); } }, 60000);
    return () => clearInterval(timer);
  }, [jobs, paused]);
  useEffect(() => { if (!shown) return; const timer = setTimeout(() => setClosing(true), closing ? 0 : SHOW_FOR); return () => clearTimeout(timer); }, [shown, closing]);
  useEffect(() => { if (!closing) return; const timer = setTimeout(() => setShown(false), 220); return () => clearTimeout(timer); }, [closing]);
  if (!shown || !jobs?.length) return null;
  const first = jobs[0], photo = first.photos?.find(p => p.kind === 'after') || first.photos?.[0];
  const names = [...new Set(jobs.map(j => j.machineName || j.title).filter(Boolean))];
  const open = () => { try { sessionStorage.setItem('work-orders-view', 'verify'); } catch {} setClosing(true); go('work-orders'); };
  return <div className={`verify-reminder ${closing ? 'closing' : ''}`} role="status" style={{ '--show-for': `${SHOW_FOR}ms` }}>
    <button className="verify-reminder-body" onClick={open}>
      <span className="verify-reminder-thumb">{photo ? <img src={lineUrl(`/cmms/work-orders/${encodeURIComponent(first.id)}/photos/${encodeURIComponent(photo.id)}`, line)} alt=""/> : <ShieldCheck size={26}/>}</span>
      <span className="verify-reminder-text"><strong>{jobs.length === 1 ? '1 repair to verify' : `${jobs.length} repairs to verify`}</strong><small>{names.slice(0, 2).join(', ')}{names.length > 2 ? ` +${names.length - 2}` : ''}</small><em>Tap to check</em></span>
    </button>
    <button className="verify-reminder-close" aria-label="Close reminder" onClick={() => setClosing(true)}><X size={18}/></button>
    <i className="verify-reminder-timer" aria-hidden="true"/>
  </div>;
}
