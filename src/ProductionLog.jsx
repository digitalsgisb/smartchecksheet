import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Download, MessageSquare, RefreshCw } from 'lucide-react';
import { api, lineUrl } from './api.js';
import { PageSkeleton } from './ui.jsx';
import './production-log.css';
import { modeColors, modeNames } from '../shared/modeColors.js';
import { mergeWindows, overlapMs, liveBookings } from '../shared/plannedStops.js';
import './planned-stops.css';
import { ChartMarks, CommentLayer, FourMPanel, Pin, useMorningMarket } from './MorningMarket.jsx';
import PrsSheet from './PrsSheet.jsx';

// Production log: when each piece came out, as hourly bars and a running-total line per counter, with stops (gaps) shaded and listed.
// Tapping an hour filters the page to that hour. Time the server received nothing is hatched grey ("No data"), never shown as a stop.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(Date.now() - 8 * 3600000));
const clock = (ms, seconds = true) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23' });
const minutes = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`;
// Counters never use red (stopped) or amber (slow / short). Forming uses the primary blue like Output: a Sendayan line shows
// Forming and Waterjet (blue and green, clearly apart), and Output is hidden there unless switched on.
export const colors = { output: '#3987e5', forming: '#3987e5', waterjet: '#199e70', plan: '#7d8696' };
// Sendayan lines (forming and waterjet counters) show those two only, and judge each hour by waterjet, the later step.
// Port Klang lines have the one Output counter.
export const defaultShown = log => { const keys = Object.keys(log.counters), steps = keys.filter(k => k !== 'output'); return keys.some(k => k === 'forming' || k === 'waterjet') && steps.length ? steps : keys; };
const mainKey = (log, shown) => log.counters.waterjet ? 'waterjet' : log.counters.output ? 'output' : shown[0];
// Working time of an hour from its start to t: planned stops (rest, planned stop, model change) do not count, the Pi's plan rule.
const workMs = (h, t) => { const end = Math.min(t, h.to); return Math.max(0, end - h.from - (h.planned || []).reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, end) - a), 0)); };
// Planned pieces in an hour: the Pi's plan for a finished hour; for the running hour, the hourly target for the working time so far.
const hourPlan = h => h.inProgress ? (h.target > 0 ? Math.round(h.target * workMs(h, h.to) / 3600000) : null) : h.plan;
// Planned pieces done by time t: each hour's plan spread over its working time (the running hour at its full-hour target rate), flat through planned stops.
const planAt = (hours, t) => hours.reduce((sum, h) => { const rate = h.inProgress ? h.target : h.plan; if (!(rate > 0) || t <= h.from) return sum; return sum + rate * workMs(h, t) / (h.inProgress ? 3600000 : Math.max(1, workMs(h, h.to))); }, 0);
// Same rule as the server (productionLog.js gapRule): 3 x the standard cycle (minutes per piece), else 5 minutes.
const limitFor = (cycle, rule) => Number(cycle) > 0 ? Math.round(cycle * 60 * rule.cycleMultiple) : rule.fallbackSeconds;
const ends = { piece: 'Production restarted', now: 'Still stopped', 'no data': 'No data after this' };
// State log: the line's live mode. Planned ones (rest, planned stop, model change) keep the plan flat.
// Colours: shared/modeColors.js, the same as the graph bands. DELAY: running but no piece for a minute or more.
const stateNames = { NORMAL: 'Normal', ...modeNames, 'NOT RECORDED': 'Not recorded' };
const stateName = mode => stateNames[mode] || mode.charAt(0) + mode.slice(1).toLowerCase();
const stateKind = mode => mode === 'NORMAL' ? 'normal' : mode === 'NOT RECORDED' ? 'unrecorded' : modeColors[mode] ? 'coloured' : 'planned';
const StateChip = ({ mode }) => <span className={`state-chip ${stateKind(mode)}`}><i style={modeColors[mode] ? { background: modeColors[mode] } : undefined}/>{stateName(mode)}</span>;
const ago = s => s < 60 ? 'under a minute ago' : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${minutes(s)} ago`;
const hourLabel = h => `${clock(h.from, false)} – ${clock(h.to, false)}`;
// Piece times to the second: "45 s", "3 min 40 s"; longer ones in whole minutes.
const dur = s => s < 60 ? `${s} s` : s < 600 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : minutes(s);
const cycleText = c => `${Number(c.toFixed(2))} min`;
// Slow pieces: the time from the previous piece to this one is longer than the model's standard cycle time (minutes per piece).
// A piece right after a no-data stretch has no reliable start, so it is not judged.
function slowPieces(ticks, fallbackCycle) {
  const slow = []; let prev = null;
  for (const t of ticks) {
    if (t.catchup) { prev = null; continue; }
    if (t.qty <= 0) continue;
    const cycle = Number(t.cycle ?? fallbackCycle);
    if (prev && cycle > 0) { const seconds = Math.round((t.at - prev) / 1000); if (seconds > cycle * 60) slow.push({ from: prev, to: t.at, seconds, cycle, over: seconds - Math.round(cycle * 60) }); }
    prev = t.at;
  }
  return slow;
}

// Model runs on the whole-shift graph (agreed 2026-12-02): each run of one model is its own section, its pieces and its
// plan counted from 0 at its start. A lot change inside a run does not split it. Time before the first model joins the first run.
function modelSections(log, from, to) {
  const runs = [];
  for (const s of log.models || []) { const prev = runs.at(-1); if (prev && prev.model === s.model) prev.parts.push(s); else runs.push({ model: s.model, parts: [s] }); }
  return runs.map((r, i) => ({ model: r.model, parts: r.parts, from: i ? r.parts[0].from : Math.min(from, r.parts[0].from), to: runs[i + 1] ? runs[i + 1].parts[0].from : to })).filter(s => s.to > s.from);
}
// Planned pieces of a section by time t: each lot part at its model's standard rate (60 / minutes per piece, the fixed-plan
// rule), flat through planned stops (rest, planned stop, model change). Not the Pi's hourly_plan: it can be the whole-shift target.
function sectionPlan(log, s, t) {
  const planned = mergeWindows(log.planned || []), work = (a, b) => b <= a ? 0 : b - a - planned.reduce((sum, [p, q]) => sum + Math.max(0, Math.min(q, b) - Math.max(p, a)), 0);
  const perHour = cycle => Number(cycle) > 0 ? 60 / Number(cycle) : 0, fallback = perHour(log.shift.cycle);
  return s.parts.reduce((sum, p, i) => { const a = i ? p.from : s.from, b = Math.min(t, s.parts[i + 1] ? s.parts[i + 1].from : s.to), rate = perHour(p.cycle) || fallback; return sum + rate * work(a, b) / 3600000; }, 0);
}

// Scroll over the graph zooms in and out at the pointer (time axis; the pieces axis follows what is on screen), a mouse drag
// moves along the shift while zoomed, and Reset zoom or a double-click shows the whole range again. Fully zoomed out,
// scrolling down scrolls the page as usual.
export function Chart({ log, shown, focus, range, height, meeting }) {
  const box = useRef(null), svg = useRef(null), geo = useRef(null), drag = useRef(null), touches = useRef(new Map()), pinch = useRef(null), clipId = `chart-clip-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [width, setWidth] = useState(800), [hover, setHover] = useState(null), [view, setView] = useState(null);
  useLayoutEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(([e]) => setWidth(Math.max(300, e.contentRect.width))); ro.observe(el); return () => ro.disconnect(); }, []);
  const series = Object.entries(log.counters).filter(([key]) => shown.includes(key));
  const firstCover = log.coverage[0]?.from, lastCover = log.coverage.at(-1)?.to;
  // bx0..bx1 is the whole range (shift or hour); x0..x1 is what is on screen, the same unless zoomed.
  // The whole shift runs to its scheduled end (agreed 2026-12-02): data stops at dataEnd (now, or the last data of an ended
  // shift); after now the plan goes on as a fainter projection, with the rests and booked planned stops still to come.
  const dataEnd = log.live ? Date.now() : Math.max(...[lastCover, ...series.map(([, c]) => c.ticks.at(-1)?.at)].filter(Number.isFinite)), shiftEnd = Date.parse(log.shift.endAt);
  const bx0 = range ? range.from : Math.min(...[Date.parse(log.shift.startAt), firstCover].filter(Number.isFinite)), bx1 = range ? range.to : Math.max(dataEnd, Number.isFinite(shiftEnd) ? shiftEnd : dataEnd);
  const x0 = view ? Math.max(bx0, view.from) : bx0, x1 = view ? Math.min(bx1, view.to) : bx1;
  // Whole shift: the shift's running total; a line starts where its data starts (catch-up pieces are a starting level, not a jump from 0).
  // One hour: pieces in that hour counted up from 0, so the line ends at the hour's bar.
  // Whole shift with a model log: one section per model run, each counted from 0 (modelSections).
  const sections = range ? [] : modelSections(log, bx0, bx1), sectioned = sections.length > 0;
  const lines = series.map(([key, c]) => {
    const slow = slowPieces(c.ticks, log.shift.cycle);
    if (range) { let sum = 0; const pts = c.ticks.filter(t => !t.catchup && t.at >= bx0 && t.at <= bx1).map(t => ({ at: t.at, qty: t.qty, total: sum += t.qty })); return { key, label: c.label, slow, segs: [{ from: bx0, to: bx1, start: 0, pts }], pts }; }
    const start = c.ticks[0]?.catchup ? c.ticks[0].total : (c.ticks[0]?.total || 0) - (c.ticks[0]?.qty || 0), shiftAt = t => c.ticks.filter(p => p.at <= t).at(-1)?.total ?? start;
    const segs = sectioned ? sections.filter(s => s.from < dataEnd).map(s => { const base = shiftAt(s.from); return { from: s.from, to: Math.min(s.to, dataEnd), start: 0, pts: c.ticks.filter(p => p.at > s.from && p.at <= s.to).map(p => ({ ...p, total: p.total - base })) }; })
      : [{ from: c.ticks[0]?.catchup ? c.ticks[0].at : bx0, to: dataEnd, start, pts: c.ticks }];
    return { key, label: c.label, slow, segs, pts: segs.flatMap(g => g.pts), shiftAt };
  });
  const segAt = (l, t) => l.segs.find(g => t >= g.from && t <= g.to) || l.segs.at(-1);
  const valueAt = (l, t) => { const g = segAt(l, t); return g.pts.filter(p => p.at <= t).at(-1)?.total ?? g.start; };
  const sectionAt = t => sections.find(s => t >= s.from && t <= s.to) || sections.at(-1);
  // Plan: a dotted line of the planned pieces adding up (one hour: from 0 at the top of the hour; whole shift with models: from 0 at each model).
  const hours = log.hours || [], hasPlan = sectioned || hours.some(h => (h.inProgress ? h.target : h.plan) > 0), planBase = range ? planAt(hours, bx0) : 0;
  const planEdges = (a, b) => [a, ...(log.planned || []).flatMap(p => [p.from, p.to]).filter(t => t > a && t < b), b];
  const planTo = range ? x1 : Math.min(x1, dataEnd);
  const planLines = !hasPlan ? [] : sectioned ? sections.filter(s => s.from < dataEnd).map(s => planEdges(s.from, Math.min(s.to, dataEnd)).map(t => ({ at: t, total: sectionPlan(log, s, t) })))
    : [[x0, ...hours.flatMap(h => [h.from, h.to, ...(h.planned || []).flat()]).filter(t => t > x0 && t < planTo), planTo].sort((a, b) => a - b).map(t => ({ at: t, total: planAt(hours, t) - planBase }))];
  const pastPlan = t => sectioned ? sectionPlan(log, sectionAt(t), t) : planAt(hours, t) - planBase;
  // Projection: from now at the running model's standard rate, flat through the rests and booked stops still to come.
  const ahead = mergeWindows([...(log.rests || []), ...liveBookings(log.bookings)]), lastPart = sections.at(-1)?.parts.at(-1), rateNow = Number(lastPart?.cycle || log.shift.cycle) > 0 ? 60 / Number(lastPart?.cycle || log.shift.cycle) : 0;
  const projecting = !range && log.live && hasPlan && rateNow > 0 && bx1 > dataEnd, planNow = projecting ? pastPlan(dataEnd) : 0;
  const workAhead = t => Math.max(0, t - dataEnd - overlapMs(ahead, dataEnd, t));
  const projectAt = t => planNow + rateNow * workAhead(t) / 3600000;
  const projection = projecting ? [dataEnd, ...ahead.flat().filter(t => t > dataEnd && t < bx1), bx1].map(t => ({ at: t, total: projectAt(t) })) : [];
  const planValue = t => projecting && t > dataEnd ? projectAt(t) : pastPlan(t);
  // The shift's plan by its end: every model's plan so far plus the projection (the number under the end of the dotted line).
  const planByEnd = projecting ? Math.round((sectioned ? sections.filter(s => s.from < dataEnd).reduce((sum, s) => sum + sectionPlan(log, s, Math.min(s.to, dataEnd)), 0) : planNow) + rateNow * workAhead(bx1) / 3600000) : null;
  const planPts = [...planLines.flat(), ...projection];
  // The pieces axis covers what is on screen: each line's level at the left edge and every step inside the window.
  const visible = lines.flatMap(l => [view ? valueAt(l, x0) : l.segs[0].start, ...l.pts.filter(p => !view || p.at >= x0 && p.at <= x1).map(p => p.total)]);
  const yMax = Math.max(1, ...visible, ...planPts.filter(p => !view || p.at >= x0 && p.at <= x1).map(p => p.total)), lowest = view ? Math.min(...visible) : range || sectioned ? 0 : Math.min(...lines.map(l => l.segs[0].start), ...(planPts.length ? [0] : []));
  // With models, a strip under the plot names each model run (the time labels move down).
  const h = height ? Math.max(180, height) : (width < 600 ? 300 : 440) + (sectioned ? 24 : 0), m = { l: 48, r: 16, t: 30, b: sectioned ? 52 : 28 }, iw = width - m.l - m.r, ih = h - m.t - m.b;
  const step = Math.max(1, Math.ceil((yMax - Math.min(lowest, yMax - 1)) / 4)), yMin = Math.floor(Math.max(0, lowest) / step) * step;
  const sx = t => m.l + (t - x0) / Math.max(1, x1 - x0) * iw, sy = v => m.t + ih - (v - yMin) / Math.max(1, yMax - yMin) * ih;
  const yTicks = Array.from({ length: Math.floor((yMax - yMin) / step) + 1 }, (_, i) => yMin + i * step);
  // Time labels every 15 s … 2 h, whichever gives at most about 8 (Malaysia has no DST, so whole steps from the epoch land on round times).
  // Zoomed in, as many as fit the width (about 60 px per hh:mm label, 84 px with seconds), so a short window shows every minute.
  // Not zoomed, at most 8 and never more than fit, so a phone-width graph gets fewer labels instead of overlapping ones.
  const fits = n => { const room = Math.floor(iw / (n < 60000 ? 84 : 60)); return view ? Math.max(8, room) : Math.max(2, Math.min(8, room)); };
  const every = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].map(n => n * 60000).find(n => (x1 - x0) / n <= fits(n)) || 7200000, xTicks = []; for (let t = Math.ceil(x0 / every) * every; t <= x1; t += every) xTicks.push(t);
  const edges = xTicks.length < 2, seconds = every < 60000;
  // "No data" only up to now; after now is the future, not missing data. An ended shift shows its missing end as no data.
  const holeEnd = Math.min(x1, log.live && !range ? dataEnd : x1), running = log.live && Date.now() - holeEnd < 15000;
  const holes = []; let at = x0; for (const c of log.coverage) { if (c.to < x0) continue; if (c.from - at > 15000) holes.push([at, Math.min(c.from, holeEnd)]); at = Math.max(at, c.to); } if (!running && holeEnd - at > 15000) holes.push([at, holeEnd]);
  const clip = ([a, b]) => [Math.max(a, x0), Math.min(b, x1)];
  // When the shift form was sent: before it the Pi had no shift to record under, so that stretch is "not started", not lost data.
  const started = !range && log.started?.at > Date.parse(log.shift.startAt) + 60000 ? log.started.at : null;
  const path = l => l.segs.map(g => `M${sx(g.from).toFixed(1)},${sy(g.start).toFixed(1)}` + g.pts.map(p => `H${sx(p.at).toFixed(1)}V${sy(p.total).toFixed(1)}`).join('') + `H${sx(g.to).toFixed(1)}`).join('');
  const main = lines.find(l => l.key === mainKey(log, shown)) || lines[0];
  const gaps = log.gaps.filter(g => shown.includes(g.counter) && g.to > x0 && g.from < x1);
  // Line states as coloured bands (rest, planned stop, down, delay, model change), labelled in the strip above the plot.
  const bands = (log.modes || []).filter(s => modeColors[s.mode] && s.to > x0 && s.from < x1).map(s => ({ ...s, a: Math.max(s.from, x0), b: Math.min(s.to, x1) }));
  // Booked planned stops: still to come (or running) dashed blue; one that ended without a stop hatched blue.
  const booked = range ? [] : liveBookings(log.bookings).filter(b => b.to > x0 && b.from < x1 && (b.to > dataEnd || b.outcome === 'not taken')).map(b => ({ ...b, a: Math.max(b.from, x0), b2: Math.min(b.to, x1), missed: b.outcome === 'not taken' }));
  // The clock rest inside a no-data stretch: the Pi rests by itself, so the rest time is known even when no data came.
  const quietRests = (log.restPlan || []).flatMap(r => holes.map(([a, b]) => ({ ...r, a: Math.max(a, r.from, x0), b: Math.min(b, r.to, x1) }))).filter(r => r.b > r.a);
  const futureRests = range || !log.live ? [] : (log.rests || []).filter(r => r.to > dataEnd && r.from < x1).map(r => ({ ...r, a: Math.max(r.from, dataEnd, x0), b: Math.min(r.to, x1) }));
  // The next thing coming: a rest or a booked planned stop.
  const upcoming = [...(log.rests || []).map(r => ({ ...r, kind: 'rest' })), ...liveBookings(log.bookings).map(b => ({ ...b, kind: 'stop' }))].filter(r => r.to > Date.now()).sort((a, b) => a.from - b.from)[0];
  // Each slow piece (one-hour view, or zoomed in to an hour or less; across a whole shift it would paint most of the line): the wait before it is drawn amber.
  // Only the main counter's (waterjet on Sendayan, the count the summary uses): forming and waterjet trail each other by a piece, so both would overlap.
  const showSlow = range || view && x1 - x0 <= 3600000, slowKey = shown.includes(mainKey(log, shown)) ? mainKey(log, shown) : shown[0];
  const slows = !showSlow ? [] : lines.filter(l => l.key === slowKey).flatMap(l => l.slow.filter(s => s.to >= x0 && s.to <= x1).map(s => { const p = l.pts.find(q => q.at === s.to); return p ? { ...s, key: l.key, level: p.total - p.qty, a: Math.max(s.from, x0) } : null; }).filter(Boolean));
  geo.current = { bx0, bx1, x0, x1, left: m.l, iw, top: m.t, ih, yMin, yMax };
  // Morning market: the page asks the graph for the time and pieces under a click (comment pins, the inspected time).
  const pointAt = (clientX, clientY) => { const el = svg.current; if (!el) return null; const g = geo.current, r = el.getBoundingClientRect(), px = clientX - r.left, py = clientY - r.top; if (px < g.left || px > g.left + g.iw || py < g.top || py > g.top + g.ih) return null; return { t: g.x0 + (px - g.left) / g.iw * (g.x1 - g.x0), v: g.yMin + (g.top + g.ih - py) / Math.max(1, g.ih) * (g.yMax - g.yMin) }; };
  useEffect(() => { if (!meeting?.probe) return; meeting.probe.current = pointAt; return () => { if (meeting.probe.current === pointAt) meeting.probe.current = null; }; });
  const pressed = useRef(null);
  // The wheel listener is added by hand: React's onWheel is passive, so it cannot stop the page from scrolling while zooming.
  useEffect(() => {
    const el = svg.current; if (!el) return;
    const wheel = event => {
      const g = geo.current, full = g.bx1 - g.bx0, span = g.x1 - g.x0, zoomOut = event.deltaY > 0;
      if (zoomOut && span >= full) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect(), share = Math.min(1, Math.max(0, (event.clientX - rect.left - g.left) / g.iw)), t = g.x0 + share * span;
      const next = Math.min(full, Math.max(60000, span * Math.exp(Math.max(-200, Math.min(200, event.deltaY)) * 0.004)));
      // Several wheel events can arrive before the next render, so the window is updated here as well.
      if (next >= full) { geo.current = { ...g, x0: g.bx0, x1: g.bx1 }; return setView(null); }
      const from = Math.min(g.bx1 - next, Math.max(g.bx0, t - share * next));
      geo.current = { ...g, x0: from, x1: from + next };
      setView({ from, to: from + next });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  function move(event) {
    const rect = event.currentTarget.getBoundingClientRect(), px = event.clientX - rect.left;
    if (drag.current && !drag.current.touch) { const g = geo.current, span = g.x1 - g.x0, shift = (drag.current.px - px) / g.iw * span, from = Math.min(g.bx1 - span, Math.max(g.bx0, drag.current.from + shift)); setView({ from, to: from + span }); return setHover(null); }
    if (px < m.l || px > m.l + iw) return setHover(null);
    const t = x0 + (px - m.l) / iw * (x1 - x0);
    const future = !range && log.live && t > dataEnd;
    setHover({ px, t, future, booking: booked.find(b => b.from <= t && b.to >= t), band: bands.find(s => s.from <= t && s.to >= t), totals: future ? [] : lines.map(l => [l.key, l.label, valueAt(l, t), sectioned ? l.shiftAt(t) : null]), section: sectioned ? sectionAt(t) : null, plan: planPts.length ? Math.round(planValue(t)) : null, gap: gaps.find(g => g.from <= t && g.to >= t), quietRest: quietRests.find(r => r.a <= t && r.b >= t), hole: holes.some(([a, b]) => a <= t && b >= t) ? (started && t < started ? 'before' : 'gap') : null, slow: slows.find(s => s.a <= t && s.to >= t) });
  }
  // Fingers, as the mouse does on a desktop: drag sideways to move a zoomed graph, pinch to zoom in or out around the fingers.
  // Up-and-down still scrolls the page (touch-action:pan-y). A tap shows the details as before.
  const px = event => event.clientX - svg.current.getBoundingClientRect().left;
  function startTouch() {
    const g = geo.current, pts = [...touches.current.values()], span = g.x1 - g.x0;
    if (pts.length >= 2) { const [a, b] = pts, mid = (a + b) / 2; drag.current = null; pinch.current = { dist: Math.max(20, Math.abs(a - b)), span, at: g.x0 + (mid - g.left) / g.iw * span }; }
    else if (pts.length === 1) { pinch.current = null; drag.current = { px: pts[0], from: g.x0, touch: true }; }
    else { pinch.current = null; drag.current = null; }
  }
  function touchMove(event) {
    touches.current.set(event.pointerId, px(event));
    const g = geo.current, full = g.bx1 - g.bx0, pts = [...touches.current.values()];
    if (pinch.current && pts.length >= 2) {
      const [a, b] = pts, mid = (a + b) / 2, next = Math.min(full, Math.max(60000, pinch.current.span * pinch.current.dist / Math.max(20, Math.abs(a - b))));
      setHover(null);
      if (next >= full) { geo.current = { ...g, x0: g.bx0, x1: g.bx1 }; return setView(null); }
      const from = Math.min(g.bx1 - next, Math.max(g.bx0, pinch.current.at - (mid - g.left) / g.iw * next));
      geo.current = { ...g, x0: from, x1: from + next }; return setView({ from, to: from + next });
    }
    if (drag.current && view && Math.abs(drag.current.px - pts[0]) > 4) {
      const span = g.x1 - g.x0, from = Math.min(g.bx1 - span, Math.max(g.bx0, drag.current.from + (drag.current.px - pts[0]) / g.iw * span));
      geo.current = { ...g, x0: from, x1: from + span }; setHover(null); return setView({ from, to: from + span });
    }
    move(event);
  }
  function down(event) {
    pressed.current = { x: event.clientX, y: event.clientY };
    if (event.pointerType === 'touch') { touches.current.set(event.pointerId, px(event)); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ } startTouch(); if (touches.current.size === 1) move(event); return; }
    if (view && event.pointerType === 'mouse' && event.button === 0) { drag.current = { px: event.clientX - event.currentTarget.getBoundingClientRect().left, from: x0 }; event.currentTarget.setPointerCapture(event.pointerId); return; }
    move(event);
  }
  const up = event => { if (event?.pointerType === 'touch') { touches.current.delete(event.pointerId); return startTouch(); } drag.current = null; };
  return <div className={`production-chart${view ? ' zoomed' : ''}`} ref={box}>
    <svg ref={svg} width={width} height={h} role="img" aria-label={`${range ? 'Pieces in this hour' : 'Running total of pieces'} from ${clock(x0, false)} to ${clock(x1, false)}`} onPointerMove={event => event.pointerType === 'touch' ? touchMove(event) : move(event)} onPointerDown={down} onPointerUp={up} onPointerCancel={up} onDoubleClick={() => setView(null)} onClick={event => { if (meeting?.on && event.button === 0 && pressed.current && Math.hypot(event.clientX - pressed.current.x, event.clientY - pressed.current.y) < 6) { const p = pointAt(event.clientX, event.clientY); if (p) meeting.pick(Math.round(p.t)); } }} onPointerLeave={event => { if (event.pointerType === 'mouse' && !drag.current) setHover(null); }}>
      <defs><pattern id={`${clipId}-delay`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill={modeColors.DELAY} fillOpacity=".5"/><line x1="0" y1="0" x2="0" y2="8" stroke={modeColors.DELAY} strokeWidth="4"/></pattern><pattern id="nodata-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--text-3)" strokeOpacity=".35" strokeWidth="2"/></pattern><pattern id={`${clipId}-missed`} width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="10" stroke="#4f8ff7" strokeOpacity=".45" strokeWidth="4"/></pattern><clipPath id={clipId}><rect x={m.l} y={0} width={iw} height={h}/></clipPath></defs>
      {yTicks.map(v => <g key={v}><line x1={m.l} x2={m.l + iw} y1={sy(v)} y2={sy(v)} className="grid"/><text x={m.l - 8} y={sy(v) + 4} textAnchor="end" className="axis">{v}</text></g>)}
      {(edges ? [x0, x1] : xTicks).map((t, i) => <text key={t} x={sx(t)} y={h - 8} textAnchor={edges ? (i ? 'end' : 'start') : 'middle'} className="axis">{clock(t, seconds)}</text>)}
      <g clipPath={`url(#${clipId})`}><g className="chart-reveal">
        {quietRests.map(r => <rect key={'qrest' + r.a} x={sx(r.a)} y={m.t} width={Math.max(1, sx(r.b) - sx(r.a))} height={ih} fill={modeColors.REST} fillOpacity=".35"/>)}
        {holes.map(clip).filter(([a, b]) => b > a).map(([a, b]) => <rect key={a} x={sx(a)} y={m.t} width={Math.max(1, sx(b) - sx(a))} height={ih} fill="url(#nodata-hatch)"/>)}
        {bands.map(s => <rect key={'band' + s.from} x={sx(s.a)} y={m.t} width={Math.max(1, sx(s.b) - sx(s.a))} height={ih} fill={s.mode === 'DELAY' ? `url(#${clipId}-delay)` : modeColors[s.mode]} className="mode-band"/>)}
        {futureRests.map(r => <rect key={'rest' + r.from} x={sx(r.a)} y={m.t} width={Math.max(1, sx(r.b) - sx(r.a))} height={ih} fill={modeColors.REST} fillOpacity=".14"/>)}
        {booked.map(b => <rect key={'bk' + b.id} x={sx(b.a)} y={m.t} width={Math.max(2, sx(b.b2) - sx(b.a))} height={ih} className={b.missed ? 'booked-missed' : 'booked-band'} fill={b.missed ? `url(#${clipId}-missed)` : undefined}/>)}
        {gaps.map(g => { const [a, b] = clip([g.from, g.to]); return <rect key={g.counter + g.from} x={sx(a)} y={m.t} width={Math.max(2, sx(b) - sx(a))} height={ih} className={`gap${focus === g.counter + g.from ? ' focused' : ''}`}/>; })}
        {planLines.filter(pts => pts.length > 1).map(pts => <polyline key={pts[0].at} points={pts.map(p => `${sx(p.at).toFixed(1)},${sy(p.total).toFixed(1)}`).join(' ')} className="plan-line"/>)}
        {projection.length > 1 && <polyline points={projection.map(p => `${sx(p.at).toFixed(1)},${sy(p.total).toFixed(1)}`).join(' ')} className="plan-line projection"/>}
        {!range && log.live && dataEnd > x0 && dataEnd < x1 && <g className="now-mark"><line x1={sx(dataEnd)} x2={sx(dataEnd)} y1={m.t} y2={m.t + ih}/><text x={sx(dataEnd) + 5} y={m.t + ih - 8}>Now</text></g>}
        {started && started > x0 && started < x1 && <g className="shift-start-mark"><line x1={sx(started)} x2={sx(started)} y1={m.t} y2={m.t + ih}/><text x={sx(started) + 5} y={m.t + 14}>Shift started {clock(started, false)}</text></g>}
        {sections.slice(1).map(s => <line key={'div' + s.from} x1={sx(s.from)} x2={sx(s.from)} y1={m.t} y2={m.t + ih} className="model-divider"/>)}
        {lines.map(l => <path key={l.key} d={path(l)} fill="none" stroke={colors[l.key]} strokeWidth="2" strokeLinejoin="round"/>)}
        {slows.map(s => <line key={s.key + s.to} x1={sx(s.a)} x2={sx(s.to)} y1={sy(s.level)} y2={sy(s.level)} className="slow-run"/>)}
        {slows.filter(s => sx(s.to) - sx(s.a) > 58).map(s => <text key={'t' + s.key + s.to} x={(sx(s.a) + sx(s.to)) / 2} y={sy(s.level) - 7} textAnchor="middle" className="slow-label">{dur(s.seconds)}</text>)}
      </g></g>
      {planByEnd != null && projection.length > 1 && bx1 <= x1 && <g className="plan-end"><text x={sx(bx1) - 6} y={Math.min(m.t + ih - 24, sy(projection.at(-1).total) + 20)} textAnchor="end">Shift plan by end: {planByEnd}</text></g>}
      <g className="mode-strip">{booked.map(b => { const w = sx(b.b2) - sx(b.a), text = w > 130 ? `${b.missed ? 'Not taken' : 'Booked'}: ${b.reason}` : w > 60 ? (b.missed ? 'Not taken' : 'Booked') : ''; return <g key={'bs' + b.id}><rect x={sx(b.a)} y={6} width={Math.max(2, w)} height={18} rx={4} className="booked-strip"/>{text && <text x={sx(b.a) + 6} y={19} className="mode-strip-label">{text}</text>}</g>; })}{bands.map(s => { const w = sx(s.b) - sx(s.a), mins = Math.round((s.to - s.from) / 60000), text = w > 110 ? `${modeNames[s.mode]} ${mins} min` : w > 52 ? modeNames[s.mode] : ''; return <g key={'strip' + s.from}><rect x={sx(s.a)} y={6} width={Math.max(2, w)} height={18} rx={4} fill={s.mode === 'DELAY' ? `url(#${clipId}-delay)` : modeColors[s.mode]}/>{text && <text x={sx(s.a) + 6} y={19} className={`mode-strip-label${s.mode === 'REST' ? ' dark' : ''}`}>{text}</text>}</g>; })}</g>
      {sectioned && <g className="model-strip" clipPath={`url(#${clipId})`}>{sections.map((s, i) => { const a = Math.max(s.from, x0), b = Math.min(s.to, x1); if (b <= a) return null; const w = sx(b) - sx(a), now = log.live && i === sections.length - 1, pcs = main ? valueAt(main, Math.min(s.to, bx1)) : null, text = `${s.model}${pcs != null ? ` · ${pcs} pcs` : ''}${now ? ' (now)' : ''}`;
        return <g key={'model' + s.from} className={`${i % 2 ? 'odd' : 'even'}${now ? ' now' : ''}`}><rect x={sx(a)} y={m.t + ih + 4} width={Math.max(2, w - 2)} height={20} rx={4}/>{s.parts.slice(1).filter(p => p.from > x0 && p.from < x1).map(p => <line key={p.from} x1={sx(p.from)} x2={sx(p.from)} y1={m.t + ih + 4} y2={m.t + ih + 10} className="lot-tick"/>)}{w > 48 && <text x={sx(a) + 6} y={m.t + ih + 18}>{w > text.length * 6.6 + 12 ? text : s.model}</text>}</g>; })}</g>}
      {hover && <line x1={hover.px} x2={hover.px} y1={m.t} y2={m.t + ih} className="crosshair"/>}
      <ChartMarks meeting={meeting} sx={sx} x0={x0} x1={x1} top={m.t} bottom={m.t + ih}/>
    </svg>
    {meeting?.on && <div className="mm-chart-pins">{[...meeting.shown, ...(meeting.draft?.anchor.kind === 'chart' ? [{ id: 'draft', anchor: meeting.draft.anchor, draft: true }] : [])].filter(c => c.anchor.kind === 'chart' && c.anchor.t >= x0 && c.anchor.t <= x1).map(c => <Pin key={c.id} thread={c.draft ? null : c} draft={c.draft} meeting={meeting} style={{ left: sx(c.anchor.t), top: Math.min(m.t + ih, Math.max(m.t, sy(c.anchor.v))) }}/>)}</div>}
    {view && <button type="button" className="btn secondary chart-reset" onClick={() => setView(null)}>Reset zoom</button>}
    {log.live && !range && upcoming && <span className={`next-rest${upcoming.kind === 'stop' ? ' next-stop' : ''}`}><i/>{upcoming.kind === 'stop' ? (upcoming.from <= Date.now() ? `${upcoming.reason} until ${clock(upcoming.to, false)}` : `Next: ${upcoming.reason} ${clock(upcoming.from, false)} – ${clock(upcoming.to, false)}`) : upcoming.from <= Date.now() ? `Rest until ${clock(upcoming.to, false)}` : `Next rest ${clock(upcoming.from, false)} – ${clock(upcoming.to, false)}`}</span>}
    {hover && <div className="production-tooltip" style={{ left: Math.min(hover.px + 12, width - 190) }}><strong>{clock(hover.t)}</strong>{hover.booking && <span className="mode-tip"><i style={{ background: '#4f8ff7' }}/>{hover.booking.missed ? 'Booked stop not taken' : 'Booked'}: {hover.booking.reason} {clock(hover.booking.from, false)} – {clock(hover.booking.to, false)}</span>}{hover.quietRest && <span className="mode-tip"><i style={{ background: modeColors.REST }}/>Rest time {clock(hover.quietRest.from, false)} – {clock(hover.quietRest.to, false)} (no data)</span>}{hover.band && <span className="mode-tip"><i style={{ background: modeColors[hover.band.mode] }}/>{modeNames[hover.band.mode]} {clock(hover.band.from, false)} – {clock(hover.band.to, false)} ({minutes(Math.round((hover.band.to - hover.band.from) / 1000))})</span>}{hover.section && <span className="model-tip">{hover.section.model}{(() => { const part = [...hover.section.parts].reverse().find(p => p.from <= hover.t) || hover.section.parts[0]; return part.lot ? ` · Lot ${part.lot}` : ''; })()} · {clock(hover.section.from, false)} – {log.live && hover.section.from === sections.at(-1)?.from ? 'now' : clock(hover.section.to, false)}</span>}{hover.totals.map(([key, label, total, shift]) => <span key={key}><i style={{ background: colors[key] }}/>{label}: {total} pcs{shift != null ? ` (shift ${shift})` : ''}</span>)}{hover.plan != null && <span><i className="legend-plan-line"/>{hover.future ? 'Plan by then' : 'Plan'}: {hover.plan} pcs</span>}{hover.gap && <em className="gap-text">Stopped {minutes(hover.gap.seconds)} ({clock(hover.gap.from, false)} – {clock(hover.gap.to, false)})</em>}{hover.slow && <em className="slow-text">This piece took {dur(hover.slow.seconds)}, cycle {cycleText(hover.slow.cycle)}</em>}{hover.hole === 'before' ? <em>Shift not started yet (started {clock(started, false)})</em> : hover.hole && <em>No data received</em>}</div>}
  </div>;
}

// One column per clock hour: a bar per counter, the hour's target as a line, and what was logged against that hour.
// With a mouse (or keyboard focus) a box shows the hour's details; a tap or click opens the hour below.
function HourBars({ log, shown, selected, pick }) {
  const wrap = useRef(null), scroller = useRef(null), [tip, setTip] = useState(null);
  // Scale to what was made and the finished hours' targets. The running hour's targets can be far above that (a slow line,
  // or only minutes into the hour) and would flatten every bar, so its target is pinned to the top with its number instead.
  const max = Math.max(1, ...log.hours.flatMap(h => [...shown.map(k => h.counts[k] || 0), hourPlan(h) || 0])) * 1.25;
  const main = mainKey(log, shown);
  // The model(s) of each hour, in order ("D27A → D74A" when it changed inside the hour).
  const runs = modelSections(log, -Infinity, Infinity), hourModels = h => [...new Set(runs.filter(s => s.from < h.to && s.to > h.from).map(s => s.model))].join(' → ');
  // The box sits beside the column (right, or left near the right edge) so the hour's own numbers stay visible.
  const show = (h, el) => { const box = wrap.current?.getBoundingClientRect(), col = el.getBoundingClientRect(); if (!box) return; const right = col.right - box.left + 8 + 240 <= box.width; setTip({ h, x: right ? col.right - box.left + 8 : col.left - box.left - 8, side: right ? 'right' : 'left' }); };
  const hover = tip && log.hours.find(h => h.from === tip.h.from);
  return <div className="hour-chart" ref={wrap}>
    <div className="hour-bars" ref={scroller} onScroll={() => setTip(null)} role="group" aria-label="Output per hour. Tap an hour to see its log.">{log.hours.map(h => {
      const mark = h.inProgress ? h.target : h.plan, count = h.counts[main] || 0, short = !h.inProgress && h.plan != null && !h.noData && count < h.plan ? count - h.plan : 0;
      return <button key={h.from} type="button" className={`hour-col${selected === h.from ? ' selected' : ''}${h.noData ? ' no-data' : ''}`} aria-pressed={selected === h.from} onClick={() => { setTip(null); pick(selected === h.from ? null : h.from); }}
        onPointerEnter={event => { if (event.pointerType === 'mouse') show(h, event.currentTarget); }} onPointerLeave={() => setTip(null)} onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(h, event.currentTarget); }} onBlur={() => setTip(null)}
        aria-label={`${hourLabel(h)}: ${h.noData ? 'no data' : `${count} pieces`}${mark ? `, plan ${mark}` : ''}${h.inProgress ? ', in progress' : ''}`}>
        <span className="hour-count">{h.noData ? 'No data' : count}</span>
        <span className={`hour-short${short < 0 && count < h.plan * 0.85 ? ' far' : ''}`}>{short < 0 ? short : ''}</span>
        <span className="hour-plot">
          {h.noData ? <span className="hour-hatch"/> : <>{hourPlan(h) > 0 && <span className="hour-bar plan" style={{ height: `${Math.min(hourPlan(h) / max, 1) * 100}%` }}/>}{shown.map(k => <span key={k} className="hour-bar" style={{ height: `${Math.min((h.counts[k] || 0) / max, 1) * 100}%`, background: colors[k] }}/>)}</>}
          {mark > 0 && !h.noData && <span className={`hour-target${h.inProgress ? ' faded' : ''}`} style={{ bottom: `${Math.min(mark / max, 1) * 100}%` }}>{mark > max && <span className="hour-target-over">{mark}</span>}</span>}
        </span>
        <span className="hour-time">{clock(h.from, false)}</span>
        {hourModels(h) && <span className="hour-model">{hourModels(h)}</span>}
        {h.inProgress && <span className="hour-note">in progress</span>}
        {h.partData && <span className="hour-note">part no data</span>}
        {h.downtimeMinutes > 0 && <span className="hour-note">Downtime {h.downtimeMinutes} min</span>}
        {h.rejectCount > 0 && <span className="hour-note">Rejects {h.rejectCount}</span>}
      </button>;
    })}</div>
    {hover && (() => { const h = hover, count = h.counts[main] || 0, plan = h.inProgress ? null : h.plan; return <div className={`hour-tip ${tip.side}`} role="tooltip" style={{ left: tip.x }}>
      <strong>{hourLabel(h)}{h.inProgress ? ', in progress' : ''}</strong>
      {h.noData ? <span>No data received in this hour</span> : shown.map(k => <span key={k}><i style={{ background: colors[k] }}/>{log.counters[k].label}: {h.counts[k] || 0} pcs</span>)}
      {plan != null && !h.noData && <span><i className="legend-plan-bar"/>Plan: {plan} pcs, {count >= plan ? 'reached' : `${plan - count} short`}</span>}
      {h.inProgress && h.target > 0 && <span><i className="legend-plan-bar"/>Plan so far: {hourPlan(h)} pcs ({h.target} for a full hour)</span>}
      {h.partData && <span>Part of this hour has no data</span>}
      {h.downtimeMinutes > 0 && <span>Downtime {h.downtimeMinutes} min</span>}
      {h.rejectCount > 0 && <span>Rejects {h.rejectCount} pcs</span>}
      {h.piActual != null && h.piActual !== (h.counts.output ?? h.piActual) && <span>The Pi recorded {h.piActual}</span>}
      <em>Click to show this hour</em>
    </div>; })()}
  </div>;
}

// Bar chart key: one swatch per bar (plan first), then the dotted target line and no data.
function BarLegend({ log, shown }) {
  return <div className="production-legend">{log.hours?.some(h => hourPlan(h) > 0) && <span><i className="legend-plan-bar"/>Plan</span>}{shown.map(key => <span key={key}><i style={{ background: colors[key] }}/>{log.counters[key].label}</span>)}<span><i className="legend-target"/>Target</span><span><i className="legend-nodata"/>No data</span></div>;
}

// The Overview opens the log on one shift and hour; the choice travels in sessionStorage (same tab, read once).
const openKey = 'production-log-open';
// The shift's checksheet (PRS sheet) as the line keeps it, read-only, so an executive can present it from this page.
// Same numbers as the checksheet: shift output is the machine's shift count, rejects are NG + loft pieces.
function ShiftChecksheet({ sheet }) {
  const active = sheet.shift?.status === 'active', rows = [...sheet.hourly, ...(active && sheet.setup ? [{ id: 'live', slot: sheet.live.slot, model: sheet.setup.model, lot: sheet.setup.lot, plan: sheet.live.plan, actual: sheet.live.actual, restMinutes: '—', live: true }] : [])];
  const rejects = sheet.rejects.reduce((n, r) => n + (Number(r.ng) || 0) + (Number(r.loft) || 0), 0), downtime = sheet.downtime.reduce((n, r) => n + (Number(r.duration) || 0), 0);
  return <section className="panel production-checksheet" data-anchor="checksheet"><header><div><h2>Checksheet</h2><p className="hint">{active ? 'Live: the running hour updates every 20 s.' : 'As recorded for this shift.'}</p></div></header>
    <div className="production-checksheet-counts"><div><span>Shift output</span><strong>{sheet.live.shiftActual}</strong><small>pcs</small></div><div><span>Rejects (NG + loft)</span><strong>{rejects}</strong><small>pcs</small></div><div><span>Downtime logged</span><strong>{downtime}</strong><small>min</small></div></div>
    <PrsSheet state={sheet} rows={rows} manage={false} tv={false}/></section>;
}

export function openProductionLog(go, line, shift, from = null) { try { sessionStorage.setItem(openKey, JSON.stringify({ line, shift, from })); } catch { /* the page still opens on today */ } go('production-log'); }
const takeOpen = line => { try { const v = JSON.parse(sessionStorage.getItem(openKey) || 'null'); sessionStorage.removeItem(openKey); return v?.line === line ? v : null; } catch { return null; } };
// One glass card per shift on the chosen date: name, hours and model. Arrow keys move between them (one radio group).
const hhmm = at => { const t = Date.parse(at); return Number.isFinite(t) ? clock(t, false) : ''; };
function ShiftCards({ shifts, value, onChange, comments = {} }) {
  const now = Date.now(), pick = (i, el) => { const s = shifts[(i + shifts.length) % shifts.length]; onChange(s.id); el?.parentElement?.children[(i + shifts.length) % shifts.length]?.focus(); };
  return <div className="shift-cards" role="radiogroup" aria-label="Shift">{shifts.map((s, i) => { const on = s.id === value, running = Date.parse(s.startAt) <= now && !(Date.parse(s.endAt) <= now), hours = [hhmm(s.startAt), running ? 'now' : hhmm(s.endAt)].filter(Boolean).join(' – ');
    return <button key={s.id} type="button" role="radio" aria-checked={on} tabIndex={on || !shifts.some(x => x.id === value) && !i ? 0 : -1} className={running ? 'running' : undefined} onClick={() => onChange(s.id)} onKeyDown={e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); pick(i + d, e.currentTarget); } }}>
      <strong>{s.shift ? `${s.shift} shift` : s.id}{running && <em>Running</em>}{comments[s.id] > 0 && <span className="shift-comments" title={`${comments[s.id]} open ${comments[s.id] === 1 ? 'comment' : 'comments'}`} aria-label={`${comments[s.id]} open comments`}><MessageSquare size={13}/>{comments[s.id]}</span>}</strong><small>{[hours, s.model].filter(Boolean).join(', ')}</small></button>; })}</div>;
}

// Production date: step a day back or forward with the arrows (or the arrow keys), jump to today or yesterday, or click the
// date for the calendar. Easier than the browser's date box, which needs a precise click on a small icon (2026-12-14).
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayLabel = d => d === today() ? 'Today' : d === addDays(today(), -1) ? 'Yesterday' : new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthOf = d => d.slice(0, 7), shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number), t = new Date(Date.UTC(y, mo - 1 + n, 1)); return t.toISOString().slice(0, 7); };
// A month on a Monday-first grid; days after the latest production date cannot be picked. Opening (or changing month) staggers
// the days in a diagonal wave. Arrow keys move a day or a week, Enter picks, Esc closes.
function Calendar({ value, max, onPick, onClose }) {
  const [month, setMonth] = useState(monthOf(value)), [focus, setFocus] = useState(value), [dir, setDir] = useState(''), box = useRef(null);
  const [y, mo] = month.split('-').map(Number), first = (new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const turn = n => { setDir(n > 0 ? 'next' : 'prev'); setMonth(m => shiftMonth(m, n)); };
  useEffect(() => { box.current?.querySelector(`[data-day="${focus}"]`)?.focus({ preventScroll: true }); }, [focus, month]);
  useEffect(() => { const out = e => { if (!box.current?.parentElement?.contains(e.target)) onClose(false); }; window.addEventListener('pointerdown', out, true); return () => window.removeEventListener('pointerdown', out, true); }, [onClose]);
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); return onClose(true); } const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]; if (!d) return; e.preventDefault(); const next = addDays(focus, d); if (next > max) return; if (monthOf(next) !== month) turn(next > focus ? 1 : -1); setFocus(next); };
  const title = new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return <div className="date-calendar" ref={box} role="dialog" aria-label="Choose a production date" onKeyDown={key}>
    <header><button type="button" className="date-cal-nav" aria-label="Previous month" onClick={() => turn(-1)}><ChevronLeft size={18}/></button><strong key={month} className={`date-cal-title ${dir}`}>{title}</strong><button type="button" className="date-cal-nav" aria-label="Next month" disabled={month >= monthOf(max)} onClick={() => turn(1)}><ChevronRight size={18}/></button></header>
    <div className="date-cal-week" aria-hidden="true">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => <span key={d}>{d}</span>)}</div>
    <div className="date-cal-grid" key={month} role="grid">{cells.map((d, i) => d ? <button key={d} type="button" data-day={d} tabIndex={d === focus ? 0 : -1} disabled={d > max} aria-pressed={d === value} aria-label={new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}
      className={`${d === value ? 'picked' : ''}${d === max ? ' today' : ''}`} style={{ '--d': Math.floor(i / 7) + i % 7 }} onClick={() => onPick(d)}>{Number(d.slice(8))}</button> : <span key={'e' + i}/>)}</div>
  </div>;
}
// Production date: step a day back or forward with the arrows (or the arrow keys), jump to today or yesterday, or open the
// calendar. The date slides in from the side it came from.
function DatePick({ value, onChange }) {
  const max = today(), [open, setOpen] = useState(false), main = useRef(null), last = useRef(value), dir = useRef('');
  if (last.current !== value) { dir.current = value > last.current ? 'next' : 'prev'; last.current = value; }
  const go = n => { const next = addDays(value, n); if (next <= max) onChange(next); };
  const close = useCallback(refocus => { setOpen(false); if (refocus) main.current?.focus(); }, []);
  const full = new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return <div className="date-pick">
    <div className="date-pick-row">
      <button type="button" className="date-step" aria-label="Previous day" onClick={() => go(-1)}><ChevronLeft size={20}/></button>
      <button type="button" ref={main} className="date-main" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(v => !v)} aria-label={`Production date ${full}. Choose a date`} onKeyDown={e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d && !open) { e.preventDefault(); go(d); } }}><CalendarDays size={18}/><span key={value} className={`date-label ${dir.current}`}><strong>{dayLabel(value)}</strong><small>{full}</small></span></button>
      <button type="button" className="date-step" aria-label="Next day" disabled={value >= max} onClick={() => go(1)}><ChevronRight size={20}/></button>
    </div>
    {open && <Calendar value={value} max={max} onClose={close} onPick={d => { onChange(d); close(true); }}/>}
    <div className="date-quick">{[['Today', max], ['Yesterday', addDays(max, -1)]].map(([label, d]) => <button key={label} type="button" aria-pressed={value === d} onClick={() => onChange(d)}>{label}</button>)}</div>
  </div>;
}

const shiftDate = id => { const m = /^(\d{4})(\d{2})(\d{2})-/.exec(id || ''); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };

// Overview: the current shift's output per hour and running total. Tapping an hour zooms the line graph below to that hour,
// in place; "Whole shift" goes back, and "Open production log" opens the full log (on the chosen hour, if any).
export function ProductionSummary({ line, shiftId, go }) {
  const [log, setLog] = useState(null), [missing, setMissing] = useState(false), [hourFrom, setHourFrom] = useState(null);
  useEffect(() => { let off = false; setLog(null); setMissing(false); setHourFrom(null); if (!shiftId) { setMissing(true); return; } const load = () => api(`/production-log?shift=${encodeURIComponent(shiftId)}`).then(next => { if (!off) setLog(next); }).catch(() => { if (!off) setMissing(true); }); load(); const timer = setInterval(load, 20000); return () => { off = true; clearInterval(timer); }; }, [line, shiftId]);
  const shown = log ? defaultShown(log) : [];
  const hour = log?.hours?.find(h => h.from === hourFrom) || null;
  const main = log ? mainKey(log, shown) : null;
  const head = <div className="summary-head"><div><h2>Production log</h2><p>{log ? `Pieces made each hour on this shift${log.live ? '. Updates by itself' : ''}. Tap an hour to see it on the line graph.` : 'When each piece came out on this shift.'}</p></div><button className="btn secondary" onClick={() => openProductionLog(go, line, shiftId, hourFrom)}>Open production log<ArrowRight size={17}/></button></div>;
  if (missing || log && !shown.length) return <section className="panel production-summary">{head}<p className="hint">No pieces recorded for this shift yet.</p></section>;
  if (!log) return <section className="panel production-summary">{head}<PageSkeleton variant="table" label="Loading production log"/></section>;
  const count = hour ? hour.counts[main] || 0 : 0, plan = hour && !hour.inProgress ? hour.plan : null;
  const slow = hour && log.counters[main] ? slowPieces(log.counters[main].ticks, log.shift.cycle).filter(x => x.to >= hour.from && x.to <= hour.to) : [];
  const timed = Object.values(log.counters).some(c => c.ticks.some(t => !t.catchup && t.qty > 0));
  return <section className="panel production-summary">{head}
    <div className="summary-block"><div className="summary-sub"><h3>Output per hour</h3><BarLegend log={log} shown={shown}/></div><HourBars log={log} shown={shown} selected={hourFrom} pick={setHourFrom}/></div>
    <div className="summary-block"><div className="summary-sub">
        <div><h3>{hour ? `Pieces ${hourLabel(hour)}` : 'Running total'}</h3>
          {hour && <p className="summary-hour">{hour.noData ? 'No data was received in this hour.' : <><strong>{count}</strong>{plan != null ? ` of ${plan} pcs` : ' pcs'}{plan != null && count < plan && <span className={`hour-gap${count < plan * 0.85 ? ' far' : ''}`}>{count - plan}</span>}{slow.length > 0 && <span className="summary-slow">{slow.length} slower than the cycle time</span>}</>}</p>}</div>
        <div className="summary-tools"><div className="production-legend">{shown.length > 1 && shown.map(key => <span key={key}><i style={{ background: colors[key] }}/>{log.counters[key].label}</span>)}{(log.hours?.some(h => (h.inProgress ? h.target : h.plan) > 0) || !hour && log.models?.length > 0) && <span><i className="legend-plan-line"/>{!hour && log.models?.length > 0 ? 'Plan (per model)' : 'Plan'}</span>}{hour && <span><i className="legend-slow"/>Slower than cycle</span>}<span><i className="legend-gap"/>Stopped</span><span><i className="legend-nodata"/>No data</span></div>
          {hour && <button className="btn secondary" onClick={() => setHourFrom(null)}><ArrowLeft size={16}/>Whole shift</button>}</div></div>
      {timed ? <Chart key={hour ? hour.from : 'shift'} log={log} shown={shown} range={hour && { from: hour.from, to: hour.to }}/> : <p className="hint">The line appears when the first piece of this shift comes out.</p>}</div>
  </section>;
}

export default function ProductionLog({ line, user }) {
  const [opening] = useState(() => takeOpen(line));
  const [date, setDate] = useState(() => shiftDate(opening?.shift) || today()), [list, setList] = useState(null), [shift, setShift] = useState(''), [log, setLog] = useState(null), [error, setError] = useState(''), [attempt, retry] = useState(0);
  const [shown, setShown] = useState(null), [gapSort, setGapSort] = useState('time'), [pieceSort, setPieceSort] = useState('newest'), [limit, setLimit] = useState(200), [hourFrom, setHourFrom] = useState(null);
  useEffect(() => { let off = false; setList(null); setError(''); api(`/production-log/shifts?date=${encodeURIComponent(date)}`).then(next => { if (off) return; setList(next); setShift(current => next.shifts.some(s => s.id === current) ? current : next.shifts.some(s => s.id === opening?.shift) ? opening.shift : next.shifts.at(-1)?.id || ''); }).catch(e => !off && setError(e.message)); return () => { off = true; }; }, [line, date, attempt]);
  useEffect(() => { let off = false; setLog(null); setHourFrom(null); if (!shift) return; api(`/production-log?shift=${encodeURIComponent(shift)}`).then(next => { if (off) return; setLog(next); if (opening?.shift === shift && opening.from != null && next.hours?.some(h => h.from === opening.from)) { setHourFrom(opening.from); opening.from = null; setTimeout(() => hourRef.current?.scrollIntoView({ block: 'start' }), 50); } setShown(current => current?.filter(k => next.counters[k])?.length ? current : defaultShown(next)); }).catch(e => !off && setError(e.message)); return () => { off = true; }; }, [line, shift, attempt]);
  // While the shift is running, fetch again every 20 s without blanking the page, so a stop shows up as it happens. The chosen hour stays.
  useEffect(() => { if (!log?.live) return; const timer = setInterval(() => api(`/production-log?shift=${encodeURIComponent(shift)}`).then(setLog).catch(() => {}), 20000); return () => clearInterval(timer); }, [log?.live, shift, line]);
  const [focus, setFocus] = useState(''), chartRef = useRef(null), hourRef = useRef(null);
  // Morning market: comments and the 4M at a time (MorningMarket.jsx), always on (2026-12-14: no switch; this page is for managers and executives only).
  const meeting = useMorningMarket({ on: !!log, line, shift, log, user }), [commentCounts, setCommentCounts] = useState({});
  const shiftIds = list?.shifts.map(s => s.id).join(',') || '';
  useEffect(() => { let off = false; if (!shiftIds) return setCommentCounts({}); api(`/log-comments/counts?shifts=${encodeURIComponent(shiftIds)}`).then(c => !off && setCommentCounts(c)).catch(() => {}); return () => { off = true; }; }, [shiftIds, line, meeting.threads]);
  const hours = log?.hours || [], hourIndex = hours.findIndex(h => h.from === hourFrom), hour = hourIndex >= 0 ? hours[hourIndex] : null;
  const inHour = at => !hour || at >= hour.from && (at < hour.to || hour === hours.at(-1) && at <= hour.to);
  const pieces = useMemo(() => {
    if (!log) return [];
    const rows = Object.entries(log.counters).filter(([key]) => shown?.includes(key)).flatMap(([key, c]) => { let prev = null; return c.ticks.map(t => { const row = { ...t, key, label: c.label, since: prev && t.qty > 0 && !t.catchup ? Math.round((t.at - prev) / 1000) : null }; if (t.catchup) prev = null; else if (t.qty > 0) prev = t.at; return row; }); });
    return rows.filter(r => inHour(r.at)).sort((a, b) => pieceSort === 'newest' ? b.at - a.at : a.at - b.at);
  }, [log, shown, pieceSort, hourFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  const allGaps = (log?.gaps || []).filter(g => shown?.includes(g.counter));
  const gaps = allGaps.filter(g => !hour || g.to > hour.from && g.from < hour.to).sort((a, b) => gapSort === 'time' ? a.from - b.from : b.seconds - a.seconds);
  const keys = log ? Object.keys(log.counters) : [];
  const states = (log?.modes || []).filter(s => !hour || s.to > hour.from && s.from < hour.to);
  const toggle = key => setShown(current => current.includes(key) ? current.length > 1 ? current.filter(k => k !== key) : current : keys.filter(k => k === key || current.includes(k)));
  const stopped = allGaps.reduce((sum, g) => sum + g.seconds, 0), longest = allGaps.reduce((a, g) => g.seconds > (a?.seconds || 0) ? g : a, null);
  const stopLimit = log ? limitFor(log.shift.cycle, log.gapRule) : 0;
  const last = log && shown ? Math.max(0, ...Object.entries(log.counters).filter(([key]) => shown.includes(key)).flatMap(([, c]) => c.ticks.filter(t => t.qty > 0 && !t.catchup).map(t => t.at))) : 0;
  const idle = last ? Math.round(((log.live ? Date.now() : log.coverage.at(-1)?.to || last) - last) / 1000) : 0, halted = log?.live && last && idle > stopLimit;
  const showStop = g => { setFocus(g.counter + g.from); chartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const pickHour = from => { setHourFrom(from); setFocus(''); if (from != null) setTimeout(() => hourRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); };
  // Back to whole shift: scroll to the top first and switch when the scroll ends. Switching first removes the hour panels while the
  // page is still scrolling, the page gets shorter under the scroll and it snaps.
  const backToShift = () => {
    if (window.scrollY < 4 || matchMedia('(prefers-reduced-motion: reduce)').matches) { window.scrollTo(0, 0); pickHour(null); return; }
    let done = false; const finish = () => { if (done) return; done = true; window.removeEventListener('scrollend', finish); pickHour(null); };
    window.addEventListener('scrollend', finish); setTimeout(finish, 1000); window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const main = log && shown ? mainKey(log, shown) : null;
  const hourDowntime = hour ? (log.downtime || []).filter(d => d.hour === hour.hour) : [], hourRejects = hour ? (log.rejects || []).filter(r => r.hour === hour.hour) : [];
  const catchupTotal = Object.entries(log?.catchup || {}).filter(([k]) => shown?.includes(k)).reduce((sum, [, n]) => sum + n, 0);
  const counted = pieces.filter(p => !p.catchup).reduce((s, p) => s + p.qty, 0);
  const hourSlow = hour && log.counters[main] ? slowPieces(log.counters[main].ticks, log.shift.cycle).filter(s => s.to >= hour.from && s.to <= hour.to) : [];
  const hourCycle = hourSlow[0]?.cycle ?? Number(log?.shift.cycle);
  // Plan so far for the whole shift, the same plan the graph draws: each model run at its standard rate, added up (the shift total).
  const planNow = useMemo(() => { if (!log) return null; const ends = [log.coverage.at(-1)?.to, ...Object.values(log.counters).map(c => c.ticks.at(-1)?.at)].filter(Number.isFinite), from = Math.min(...[Date.parse(log.shift.startAt), log.coverage[0]?.from].filter(Number.isFinite)), to = log.live ? Date.now() : ends.length ? Math.max(...ends) : from;
    const sections = modelSections(log, from, to); if (sections.length) return Math.round(sections.reduce((sum, sec) => sum + sectionPlan(log, sec, Math.min(sec.to, to)), 0));
    return (log.hours || []).some(h => (h.inProgress ? h.target : h.plan) > 0) ? Math.round(planAt(log.hours, to)) : null; }, [log]);
  const made = log && main && log.counters[main] ? log.counters[main].total : null;
  return <div className={`production-log${meeting.on ? ' meeting' : ''}`} ref={meeting.root} onContextMenu={meeting.contextMenu}><div className="page-intro" data-anchor="header"><div><h1>Production log</h1><p>When each piece came out on {line}. Tap an hour to see its full log. Right-click anywhere to comment.</p></div>
    <div className="production-actions">{log && <a className="btn secondary" href={lineUrl(`/production-log.csv?shift=${encodeURIComponent(shift)}`, line)} download><Download size={17}/>CSV</a>}<button className="btn secondary" onClick={() => retry(v => v + 1)}><RefreshCw size={17}/>Refresh</button></div></div>
    <div className="panel shift-history-filters" data-anchor="shifts"><div className="field date-field"><span>Production date</span><DatePick value={date} onChange={setDate}/></div>
      {list?.shifts.length > 0 && <div className="field shift-cards-field"><span>Shift</span><ShiftCards shifts={list.shifts} value={shift} onChange={setShift} comments={commentCounts}/></div>}
      {keys.length > 1 && <div className="field"><span>Counters</span><div className="production-counters" role="group" aria-label="Counters shown">{keys.map(key => <button key={key} type="button" aria-pressed={shown?.includes(key)} onClick={() => toggle(key)}><i style={{ background: colors[key] }}/>{log.counters[key].label}</button>)}</div></div>}</div>
    {error && <div className="notice" role="alert">{error}</div>}
    {list?.manual && !list.shifts.length && <p className="hint shift-history-empty">Not available. {line} has no sensor, so piece times are not recorded.</p>}
    {list && !list.manual && !list.shifts.length && <p className="hint shift-history-empty">No production recorded for {line} on this date.</p>}
    {(!list || shift && !log) && !error && <PageSkeleton variant="table" label="Loading production log"/>}
    {log && shown && <>
      <div className="production-stats" data-anchor="stats"><div className={`panel production-last ${halted ? 'halted' : ''}`} role="status"><span>{halted && <AlertTriangle size={16}/>}{log.live ? halted ? 'Stopped' : 'Running' : 'Shift ended'}</span><strong>{last ? clock(last, false) : '—'}</strong><small>{!last ? 'No piece yet' : log.live ? `Last piece ${ago(idle)}` : 'Last piece of the shift'}</small></div>{log.started && (() => { const late = Math.round((log.started.at - Date.parse(log.shift.startAt)) / 60000); return <div className={`panel production-started${late > 5 ? ' late' : ''}`}><span>Shift started</span><strong>{clock(log.started.at, false)}</strong><small>{late > 0 ? `${late} min after ${clock(Date.parse(log.shift.startAt), false)}` : 'On time'}{log.started.by ? ` · by ${log.started.by}` : ''}</small></div>; })()}{keys.filter(k => shown.includes(k)).map(key => <div className="panel" key={key}><span><i style={{ background: colors[key] }}/>{log.counters[key].label}</span><strong>{log.counters[key].total}</strong><small>pcs{log.live ? ' so far' : ''}</small></div>)}
        {planNow != null && <div className="panel production-plan"><span><i className="legend-plan-line"/>Plan so far</span><strong>{planNow}</strong><small>{made == null ? 'pcs' : made === planNow ? 'pcs · on plan' : made > planNow ? `pcs · ${made - planNow} ahead` : <b>{`pcs · ${planNow - made} behind`}</b>}</small></div>}
        <div className="panel"><span>Stops</span><strong>{allGaps.length}</strong><small>{allGaps.length ? `${minutes(stopped)} in total` : 'none'}</small></div>
        <div className="panel"><span>Longest stop</span><strong>{longest ? minutes(longest.seconds) : '—'}</strong><small>{longest ? `from ${clock(longest.from, false)}` : 'none'}</small></div></div>
      {hours.length > 0 && <section className="panel production-chart-panel" data-anchor="hours"><header><div><h2>Output per hour</h2><p className="hint">Tap an hour to see its full log below.</p></div><BarLegend log={log} shown={shown}/></header>
        <HourBars log={log} shown={shown} selected={hourFrom} pick={pickHour}/>
        {catchupTotal > 0 && <p className="hint hour-catchup">+{catchupTotal} pcs were counted while no data was received, so they are not in any hour.</p>}</section>}
      {hour && <section className="panel hour-header" ref={hourRef} data-anchor="hour"><div><span className="hint">Hour</span><h2>{hourLabel(hour)}{hour.inProgress && <span className="badge amber">In progress</span>}</h2>
          {hour.noData ? <p>No data was received in this hour.</p> : (() => { const count = hour.counts[main] || 0, plan = !hour.inProgress ? hour.plan : null; return <>
            <p className="hour-result"><strong>{count}</strong>{plan != null ? ` of ${plan} pcs` : ' pcs'}{plan != null && count < plan && <span className={`hour-gap${count < plan * 0.85 ? ' far' : ''}`}>{count - plan}</span>}</p>
            {!hour.noData && hourCycle > 0 && <p className={`hour-slow${hourSlow.length ? ' some' : ''}`}>{hourSlow.length ? `${hourSlow.length} of ${hour.counts[main] || 0} pieces took longer than the ${cycleText(hourCycle)} cycle time. The slowest took ${dur(Math.max(...hourSlow.map(s => s.seconds)))}.` : `Every piece was within the ${cycleText(hourCycle)} cycle time.`}</p>}
            {(hour.inProgress && hour.target || hour.piActual != null && hour.piActual !== (hour.counts.output ?? hour.piActual)) && <p className="hint">{hour.inProgress && hour.target ? `Target ${hour.target} for a full hour. ` : ''}{hour.piActual != null && hour.piActual !== (hour.counts.output ?? hour.piActual) ? `The Pi recorded ${hour.piActual} for this hour.` : ''}</p>}</>; })()}</div>
        <div className="hour-nav"><button className="btn secondary" aria-label="Previous hour" disabled={hourIndex <= 0} onClick={() => pickHour(hours[hourIndex - 1].from)}><ChevronLeft size={18}/></button><button className="btn secondary" aria-label="Next hour" disabled={hourIndex >= hours.length - 1} onClick={() => pickHour(hours[hourIndex + 1].from)}><ChevronRight size={18}/></button><button className="btn primary" onClick={backToShift}><ArrowLeft size={17}/>Back to whole shift</button></div></section>}
      <section className="panel production-chart-panel" ref={chartRef} data-anchor="chart"><header><h2>{hour ? 'Pieces in this hour' : 'Production log'}</h2><div className="production-legend">{shown.length > 1 && shown.map(key => <span key={key}><i style={{ background: colors[key] }}/>{log.counters[key].label}</span>)}{(log.hours?.some(h => (h.inProgress ? h.target : h.plan) > 0) || !hour && log.models?.length > 0) && <span><i className="legend-plan-line"/>{!hour && log.models?.length > 0 ? 'Plan (per model)' : 'Plan'}</span>}{hour && <span><i className="legend-slow"/>Slower than cycle</span>}<span><i className="legend-gap"/>Stopped</span><span><i className="legend-nodata"/>No data</span></div></header><Chart key={hour ? hour.from : 'shift'} log={log} shown={shown} focus={focus} range={hour && { from: hour.from, to: hour.to }} meeting={meeting.on ? meeting : null}/></section>
      {meeting.on && <FourMPanel meeting={meeting} log={log}/>}
      {!hour && log.checksheet && <ShiftChecksheet sheet={log.checksheet}/>}
      <section className="panel production-table" data-anchor="stops"><header><div><h2>Stops {hour ? 'in this hour' : ''} ({gaps.length})</h2><p className="hint">A stop is {minutes(stopLimit)} or more with no piece{log.shift.cycle ? ` (3 × the ${log.shift.cycle} min cycle time)` : ''}. Tap a stop to see it on the chart.</p></div><div className="production-sort" role="group" aria-label="Sort stops">{[['time', 'By time'], ['longest', 'Longest first']].map(([v, l]) => <button key={v} type="button" className={`btn ${gapSort === v ? 'primary' : 'secondary'}`} onClick={() => setGapSort(v)}>{l}</button>)}</div></header>
        {gaps.length ? <div className="table-wrap"><table><thead><tr><th>From</th><th>To</th><th>Stopped</th>{keys.length > 1 && <th>Counter</th>}<th>Ended by</th></tr></thead><tbody>{gaps.map(g => { const from = hour ? Math.max(g.from, hour.from) : g.from, to = hour ? Math.min(g.to, hour.to) : g.to; return <tr key={g.counter + g.from} tabIndex={0} className={`clickable ${focus === g.counter + g.from ? 'focused' : ''}`} onClick={() => showStop(g)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showStop(g); } }}>
          <td>{clock(from)}{from > g.from && <small className="continues">continues from {clock(g.from, false)}</small>}</td><td>{clock(to)}{to < g.to && <small className="continues">continues to {clock(g.to, false)}</small>}</td><td><strong>{minutes(Math.round((to - from) / 1000))}</strong></td>{keys.length > 1 && <td>{log.counters[g.counter].label}</td>}<td>{to < g.to ? '—' : ends[g.until] || g.until}</td></tr>; })}</tbody></table></div> : <p className="hint">No stops {hour ? 'in this hour' : 'longer than the limit'}.</p>}</section>
      <section className="panel production-table" data-anchor="states"><header><div><h2>State log {hour ? 'in this hour' : ''} ({states.length})</h2><p className="hint">When the line's mode started, ended and what it changed to. Rest, planned stop and model change do not count against the plan.</p></div></header>
        {states.length ? <div className="table-wrap"><table><thead><tr><th>From</th><th>To</th><th>How long</th><th>State</th><th>Changed to</th></tr></thead><tbody>{states.map(s => { const from = hour ? Math.max(s.from, hour.from) : s.from, to = hour ? Math.min(s.to, hour.to) : s.to; return <tr key={s.from + s.mode}>
          <td>{clock(from)}{from > s.from && <small className="continues">continues from {clock(s.from, false)}</small>}</td><td>{s.then === 'now' && to === s.to ? 'Now' : clock(to)}{to < s.to && <small className="continues">continues to {clock(s.to, false)}</small>}</td><td><strong>{minutes(Math.max(0, Math.round((to - from) / 1000)))}</strong></td><td><StateChip mode={s.mode}/></td><td>{to < s.to ? '—' : s.then === 'now' ? 'Still in this state' : s.then === 'no data' ? 'No data after this' : <StateChip mode={s.then}/>}</td></tr>; })}</tbody></table></div> : <p className="hint">No state recorded {hour ? 'in this hour' : 'for this shift'}.</p>}</section>
      {hour && <section className="panel production-table" data-anchor="hour-records"><header><h2>Downtime and rejects in this hour</h2></header>
        {hourDowntime.length + hourRejects.length === 0 ? <p className="hint">Nothing logged against this hour.</p> : <>
          {hourDowntime.length > 0 && <div className="table-wrap"><table><thead><tr><th>Logged</th><th>Downtime</th><th>Reason</th><th>Minutes</th><th>Action</th></tr></thead><tbody>{hourDowntime.map(d => <tr key={d.id || d.at}><td>{Number.isFinite(d.at) ? clock(d.at, false) : '—'}</td><td>{d.category}</td><td className="wrap">{d.reason || '—'}</td><td><strong>{d.minutes}</strong></td><td className="wrap">{d.action || '—'}</td></tr>)}</tbody></table></div>}
          {hourRejects.length > 0 && <div className="table-wrap"><table><thead><tr><th>Logged</th><th>Reject code</th><th>Slab</th><th>Return roll</th><th>NG</th><th>Loft</th></tr></thead><tbody>{hourRejects.map(r => <tr key={r.id || r.at}><td>{Number.isFinite(r.at) ? clock(r.at, false) : '—'}</td><td>{r.code || '—'}</td><td>{r.slab}</td><td>{r.returnRoll}</td><td>{r.ng}</td><td>{r.loft}</td></tr>)}</tbody></table></div>}
        </>}</section>}
      <section className="panel production-table" data-anchor="pieces"><header><h2>{hour ? `Pieces in this hour (${counted} pcs)` : `Every piece (${pieces.filter(p => p.qty > 0).reduce((s, p) => s + p.qty, 0)} pcs)`}</h2><div className="production-sort" role="group" aria-label="Sort pieces">{[['newest', 'Newest first'], ['oldest', 'Oldest first']].map(([v, l]) => <button key={v} type="button" className={`btn ${pieceSort === v ? 'primary' : 'secondary'}`} onClick={() => setPieceSort(v)}>{l}</button>)}</div></header>
        {pieces.length ? <div className="table-wrap"><table><thead><tr><th>Time</th>{keys.length > 1 && <th>Counter</th>}<th>Pieces</th><th>Total</th><th>Since last piece</th></tr></thead><tbody>{pieces.slice(0, limit).map(p => <tr key={p.key + p.at + p.total} className={p.since > limitFor(p.cycle ?? log.shift.cycle, log.gapRule) ? 'late' : ''} title={p.since > limitFor(p.cycle ?? log.shift.cycle, log.gapRule) ? 'Longer than a stop' : undefined}><td>{clock(p.at)}</td>{keys.length > 1 && <td>{p.label}</td>}<td>{p.qty > 0 ? `+${p.qty}` : p.qty}</td><td>{p.total}</td>{(() => { const cycle = Number(p.cycle ?? log.shift.cycle), over = cycle > 0 && p.since != null ? p.since - Math.round(cycle * 60) : 0; return <td className={over > 0 ? 'slow' : ''}>{p.catchup ? 'Counted while no data was received' : p.qty < 0 ? 'Count corrected' : p.since == null ? '—' : over > 0 ? `${dur(p.since)} (+${dur(over)})` : dur(p.since)}</td>; })()}</tr>)}</tbody></table></div> : <p className="hint">No pieces {hour ? 'in this hour' : 'yet'}.</p>}
        {pieces.length > limit && <button className="btn secondary production-more" onClick={() => setLimit(v => v + 500)}>Show more ({pieces.length - limit} left)</button>}</section>
    </>}
    {meeting.on && <CommentLayer meeting={meeting} deps={[hourFrom, log, shown]}/>}
  </div>;
}
