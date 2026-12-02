import { useEffect, useMemo, useRef, useState } from 'react';
import { Coffee, Play, X } from 'lucide-react';
import { restAt, nextRest } from '../shared/restSchedule.js';
import './rest-notice.css';

// Fixed rest reminders (agreed 2026-12-02), on tablets and TVs. Rest starts and ends by itself; nothing here needs a tap.
//   5 min before: a small card "Rest at 11:30".
//   At the start: the whole screen turns rest yellow with a big countdown. One tap (or 7 s) folds it into a strip,
//   so operators can still enter rejects during rest.
//   2 min before the end: "Back to work at 12:15".
// Tablets play a short tone at each step (TVs stay quiet).
const SOON_MS = 5 * 60000, ENDING_MS = 2 * 60000, TAKEOVER_MS = 7000;
export const clockText = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const countdown = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`; };

// The server's clock, ticking every second (tablet clocks drift; rest follows the Pi's and server's time).
export function useServerNow(serverTime) {
  const offset = useMemo(() => Number.isFinite(serverTime) ? serverTime - Date.now() : 0, [serverTime]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return now + offset;
}

// Where the line is in its rest schedule at time t.
export function restPhase(rests, t) {
  const current = restAt(rests, t);
  if (current) return { phase: current.to - t <= ENDING_MS ? 'ending' : 'resting', rest: current };
  const next = nextRest(rests, t);
  if (next && next.from - t <= SOON_MS) return { phase: 'soon', rest: next };
  return { phase: null, rest: next };
}

export function chime(kind) {
  try {
    const Context = window.AudioContext || window.webkitAudioContext; if (!Context) return;
    const ctx = new Context(), notes = kind === 'start' ? [784, 988, 1175] : kind === 'ending' ? [1175, 988] : [988];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), at = ctx.currentTime + i * 0.22;
      osc.type = 'sine'; osc.frequency.value = freq; gain.gain.setValueAtTime(0.0001, at); gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(gain).connect(ctx.destination); osc.start(at); osc.stop(at + 0.55);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  } catch { /* sound is a nice-to-have; the screen still shows the reminder */ }
}

export default function RestNotice({ rests, serverTime, sound = false, strip = true }) {
  const now = useServerNow(serverTime);
  const { phase, rest } = restPhase(rests, now);
  const key = rest ? `${rest.from}-${rest.to}` : '';
  const [closed, setClosed] = useState({});
  const heard = useRef(new Set());
  useEffect(() => {
    if (!phase || !key) return;
    const id = `${key}:${phase === 'resting' ? 'start' : phase}`;
    if (heard.current.has(id)) return;
    heard.current.add(id);
    if (sound) chime(phase === 'resting' ? 'start' : phase);
  }, [phase, key, sound]);
  if (!phase || !rest) return null;
  const close = what => setClosed(c => ({ ...c, [`${key}:${what}`]: true }));
  const minutes = Math.round((rest.to - rest.from) / 60000);
  if (phase === 'soon') {
    if (closed[`${key}:soon`]) return null;
    return <div className="rest-card" role="status">
      <span className="rest-card-icon"><Coffee size={26}/></span>
      <span className="rest-card-text"><strong>Rest at {clockText(rest.from)}</strong><small>{minutes} min · starts in {countdown(rest.from - now)}</small></span>
      <button className="rest-card-close" aria-label="Close reminder" onClick={() => close('soon')}><X size={18}/></button>
    </div>;
  }
  // The takeover: the first 7 s of a rest, until someone taps it away.
  if (phase === 'resting' && now - rest.from < TAKEOVER_MS && !closed[`${key}:takeover`]) {
    return <button type="button" className="rest-takeover" onClick={() => close('takeover')} aria-label={`Rest until ${clockText(rest.to)}. Tap to continue working on the screen.`}>
      <span className="rest-takeover-word">Rest</span>
      <span className="rest-takeover-until">until {clockText(rest.to)}</span>
      <span className="rest-takeover-count" role="timer">{countdown(rest.to - now)}</span>
      <span className="rest-takeover-hint">Output still counts. Tap to continue.</span>
    </button>;
  }
  if (phase === 'ending') {
    if (closed[`${key}:ending`]) return strip ? <RestStrip rest={rest} now={now}/> : null;
    return <div className="rest-card rest-card-ending" role="status">
      <span className="rest-card-icon"><Play size={24}/></span>
      <span className="rest-card-text"><strong>Back to work at {clockText(rest.to)}</strong><small>in {countdown(rest.to - now)}</small></span>
      <button className="rest-card-close" aria-label="Close reminder" onClick={() => close('ending')}><X size={18}/></button>
    </div>;
  }
  return strip ? <RestStrip rest={rest} now={now}/> : null;
}

function RestStrip({ rest, now }) {
  return <div className="rest-strip" role="status"><Coffee size={20}/><strong>Rest</strong><span>back at {clockText(rest.to)}</span><b role="timer">{countdown(rest.to - now)}</b></div>;
}

// Inside the checksheet's status banner: how long the rest still runs.
export function RestCountdown({ rests, serverTime }) {
  const now = useServerNow(serverTime), rest = restAt(rests, now);
  return <span className="rest-countdown">{rest ? <><small>Back at {clockText(rest.to)}</small><b role="timer">{countdown(rest.to - now)}</b></> : <small>Fixed rest</small>}</span>;
}
