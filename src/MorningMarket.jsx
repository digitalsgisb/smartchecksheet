import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock3, Crosshair, Eye, EyeOff, GitBranch, MessageSquarePlus, MoreHorizontal, Package, RotateCcw, Users, Wrench } from 'lucide-react';
// The same 4M icons as the 4M Board.
const fourMIcons = { man: Users, machine: Wrench, material: Package, method: GitBranch };
import { api } from './api.js';
import { modeColors, modeNames } from '../shared/modeColors.js';
import { fourMAt, fourMCategories, fourMEvents, eventsNear } from '../shared/fourMAt.js';
import './morning-market.css';

// Morning market (agreed 2026-12-14): always on in the Production log (executives and managers only). Click a time on the graph to see the line and the 4M at that moment. Right-click anywhere on the page to pin
// a comment (2026-12-14: right-click instead of a comment mode, so a left click always does what it normally does); each pin is a thread (replies, resolve). Pins on the graph follow time and pieces;
// pins elsewhere follow the block they were dropped on. @name only tags a person.
const clock = (ms, seconds = false) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23' });
const day = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(ms));
const when = ms => day(ms) === day(Date.now()) ? clock(ms) : `${new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short' })}, ${clock(ms)}`;
const span = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.max(0, s)} s`;
export const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('') || '?';
const hue = name => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const Avatar = ({ name, small }) => <span className={`mm-avatar${small ? ' small' : ''}`} style={{ '--h': hue(name) }} aria-hidden="true">{initials(name)}</span>;
const editing = el => el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
// The end of a shift's data: now while it runs, else its last data.
export const dataEndOf = log => log.live ? Date.now() : Math.max(0, log.coverage?.at(-1)?.to || 0, ...Object.values(log.counters || {}).map(c => c.ticks.at(-1)?.at || 0));

export function useMorningMarket({ on, line, shift, log, user }) {
  const [threads, setThreads] = useState([]), [fourM, setFourM] = useState({ entries: [], checks: [] }), [people, setPeople] = useState([]);
  const [showResolved, setShowResolved] = useState(false), [openId, setOpenId] = useState(null), [draft, setDraft] = useState(null), [cursor, setCursor] = useState(null), [error, setError] = useState(''), [hidden, setHidden] = useState([]), [menu, setMenu] = useState(null), [spot, setSpot] = useState(null);
  const probe = useRef(null), root = useRef(null);
  const load = useCallback(() => { if (!on || !shift) return; api(`/log-comments?shift=${encodeURIComponent(shift)}`).then(r => r.shift === shift && setThreads(r.threads)).catch(e => setError(e.message)); api(`/production-log/4m?shift=${encodeURIComponent(shift)}`).then(r => r.shift === shift && setFourM(r)).catch(() => {}); }, [on, shift, line]); // eslint-disable-line react-hooks/exhaustive-deps
  // Other PCs in the meeting see new comments within 15 s.
  useEffect(() => { setThreads([]); setFourM({ entries: [], checks: [] }); setOpenId(null); setDraft(null); setCursor(null); setError(''); if (!on || !shift) return; load(); const timer = setInterval(load, 15000); return () => clearInterval(timer); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (on && !people.length) api('/log-comments/people').then(r => setPeople(r.people || [])).catch(() => {}); }, [on, line]); // eslint-disable-line react-hooks/exhaustive-deps
  // Esc closes the menu, else the open thread or the new comment.
  useEffect(() => {
    if (!on) return;
    const key = event => { if (editing(event.target) || event.ctrlKey || event.metaKey || event.altKey) return; if (event.key !== 'Escape') return; if (menu) setMenu(null); else if (openId) { setOpenId(null); setDraft(null); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // Right-click anywhere on the page (outside the meeting's own controls and text boxes) opens a small menu there instead of the
  // browser's: add a comment at that spot, see the 4M at that time (on the graph), show resolved, comments not on screen.
  const contextMenu = event => {
    if (!on || event.target.closest('.mm-ui') || editing(event.target)) return;
    event.preventDefault();
    const point = probe.current?.(event.clientX, event.clientY);
    let anchor = point ? { kind: 'chart', t: point.t, v: point.v } : null;
    if (!anchor) { const el = event.target.closest('[data-anchor]') || root.current, r = el.getBoundingClientRect(); anchor = { kind: 'block', block: el.dataset.anchor || 'page', x: Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (event.clientY - r.top) / Math.max(1, r.height))) }; }
    const box = root.current.getBoundingClientRect();
    setMenu({ left: event.clientX - box.left, top: event.clientY - box.top, anchor, t: point ? Math.round(point.t) : null });
  };
  const closeMenu = () => setMenu(null);
  // The menu goes away on any click elsewhere or a scroll.
  useEffect(() => { if (!menu) return; const close = event => { if (!event.target.closest?.('.mm-context')) setMenu(null); }; window.addEventListener('pointerdown', close, true); window.addEventListener('scroll', closeMenu, { passive: true }); return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('scroll', closeMenu); }; }, [menu]);
  const act = async (path, body, method = 'POST') => { setError(''); try { const r = await api(path, body, method); if (r.threads) setThreads(r.threads); return r; } catch (e) { setError(e.message); throw e; } };
  const events = useMemo(() => fourMEvents(fourM.entries, fourM.checks), [fourM]);
  const shown = threads.filter(t => showResolved || !t.resolvedAt);
  const end = log ? dataEndOf(log) : Date.now(), at = cursor ?? end;
  return {
    on, threads, shown, hidden, setHidden, people, user, showResolved, setShowResolved, openId, setOpenId, draft, setDraft, error, setError, probe, root, contextMenu, menu, closeMenu, spot, events, fourM,
    commentHere: () => { setDraft({ anchor: menu.anchor }); setOpenId('draft'); setMenu(null); },
    openFromMenu: id => { setSpot({ left: menu.left, top: menu.top }); setDraft(null); setOpenId(id); setMenu(null); },
    cursor, at, end, setCursor, pick: t => { setCursor(t); setOpenId(null); },
    open: id => { setDraft(null); setOpenId(id); },
    add: async body => { const r = await act('/log-comments', { shift, anchor: draft.anchor, body }); setDraft(null); setOpenId(r.id); },
    reply: (id, body) => act(`/log-comments/${id}/replies`, { body }),
    edit: (id, body) => act(`/log-comments/${id}`, { body }, 'PATCH'),
    resolve: (id, resolved) => act(`/log-comments/${id}/resolve`, { resolved }).then(() => { if (resolved && !showResolved) setOpenId(null); }),
    remove: (id, root) => act(`/log-comments/${id}`, {}, 'DELETE').then(() => { if (root) setOpenId(null); })
  };
}

// A comment pin: a speech-bubble of the author's initials, its tail on the exact point. Resolved pins are hollow.
export function Pin({ thread, meeting, style, draft }) {
  const open = meeting.openId === (draft ? 'draft' : thread.id), name = draft ? meeting.user?.name : thread.author, count = draft ? 0 : 1 + thread.replies.length;
  return <button type="button" className={`mm-pin mm-ui${open ? ' open' : ''}${thread?.resolvedAt ? ' resolved' : ''}${draft ? ' draft' : ''}`} style={style} data-pin={draft ? 'draft' : thread.id}
    aria-label={draft ? 'New comment' : `Comment by ${thread.author}${count > 1 ? `, ${count - 1} ${count === 2 ? 'reply' : 'replies'}` : ''}${thread.resolvedAt ? ', resolved' : ''}`} aria-expanded={open}
    onClick={event => { event.stopPropagation(); if (!draft) meeting.open(open ? null : thread.id); }}>
    <span className="mm-pin-face">{initials(name)}</span>{count > 1 && <b className="mm-pin-count">{count}</b>}</button>;
}

// @name: tags are highlighted where they match a person's name.
function Body({ text, people }) {
  const names = [...people].sort((a, b) => b.length - a.length), parts = []; let rest = String(text), guard = 0;
  while (rest && guard++ < 200) {
    const i = rest.indexOf('@'); if (i < 0) { parts.push(rest); break; }
    const name = names.find(n => rest.slice(i + 1, i + 1 + n.length).toLowerCase() === n.toLowerCase());
    if (!name) { parts.push(rest.slice(0, i + 1)); rest = rest.slice(i + 1); continue; }
    parts.push(rest.slice(0, i), <mark key={parts.length} className="mm-tag">@{rest.slice(i + 1, i + 1 + name.length)}</mark>); rest = rest.slice(i + 1 + name.length);
  }
  return <p className="mm-body">{parts}</p>;
}

// Text box with @ suggestions (management, executive and developer accounts). Enter sends, Shift+Enter is a new line.
function Composer({ people, placeholder, initial = '', submitLabel, onSubmit, onCancel, autoFocus }) {
  const [text, setText] = useState(initial), [busy, setBusy] = useState(false), [caret, setCaret] = useState(0), [pick, setPick] = useState(0), box = useRef(null);
  const query = /(?:^|\s)@([^@\n]{0,24})$/.exec(text.slice(0, caret))?.[1];
  const matches = query == null ? [] : people.filter(p => p.toLowerCase().startsWith(query.toLowerCase()) || p.toLowerCase().split(/\s+/).some(w => w.startsWith(query.toLowerCase()))).slice(0, 5);
  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus]);
  useLayoutEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(160, el.scrollHeight)}px`; el.style.overflowY = el.scrollHeight > 160 ? 'auto' : 'hidden'; } }, [text]);
  const choose = name => { const before = text.slice(0, caret).replace(/@([^@\n]{0,24})$/, `@${name} `), next = before + text.slice(caret); setText(next); setCaret(before.length); setPick(0); requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(before.length, before.length); }); };
  const send = async () => { if (!text.trim() || busy) return; setBusy(true); try { await onSubmit(text.trim()); setText(''); } catch { /* the error shows in the card */ } finally { setBusy(false); } };
  return <div className="mm-composer">
    <div className="mm-field"><textarea ref={box} rows={1} value={text} placeholder={placeholder} maxLength={1000} aria-label={placeholder}
      onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart); setPick(0); }} onSelect={e => setCaret(e.target.selectionStart)}
      onKeyDown={e => { if (matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); setPick(p => (p + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length); } else if (matches.length && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); choose(matches[pick]); } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } else if (e.key === 'Escape' && onCancel) { e.stopPropagation(); onCancel(); } }}/>
    {matches.length > 0 && <ul className="mm-people" role="listbox" aria-label="Tag a person">{matches.map((p, i) => <li key={p} role="option" aria-selected={i === pick} onMouseDown={e => { e.preventDefault(); choose(p); }}><Avatar name={p} small/>{p}</li>)}</ul>}</div>
    {(onCancel || text) && <div className="mm-composer-actions">{onCancel && <button type="button" className="mm-link" onClick={onCancel}>Cancel</button>}<button type="button" className="mm-send" disabled={!text.trim() || busy} onClick={send}>{busy ? 'Saving…' : submitLabel}</button></div>}
  </div>;
}

function Message({ c, meeting, root, thread }) {
  const [menu, setMenu] = useState(false), [edit, setEdit] = useState(false), mine = c.authorId === String(meeting.user?.id), canDelete = mine || meeting.user?.role === 'developer';
  return <div className="mm-message">
    <header><Avatar name={c.author}/><div><strong>{c.author}</strong><small>{when(c.createdAt)}{c.editedAt ? ' (edited)' : ''}</small></div>
      <span className="mm-message-tools">{root && <button type="button" className="mm-icon" title={thread.resolvedAt ? 'Reopen' : 'Resolve'} aria-label={thread.resolvedAt ? 'Reopen thread' : 'Resolve thread'} onClick={() => meeting.resolve(thread.id, !thread.resolvedAt)}>{thread.resolvedAt ? <RotateCcw size={17}/> : <Check size={18}/>}</button>}
        {(mine || canDelete) && <span className="mm-menu-wrap"><button type="button" className="mm-icon" aria-label="More" aria-expanded={menu} onClick={() => setMenu(v => !v)}><MoreHorizontal size={18}/></button>{menu && <span className="mm-menu" role="menu">{mine && <button type="button" role="menuitem" onClick={() => { setMenu(false); setEdit(true); }}>Edit</button>}{canDelete && <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(false); if (confirm(root ? 'Delete this comment and its replies?' : 'Delete this reply?')) meeting.remove(c.id, root); }}>Delete</button>}</span>}</span>}</span></header>
    {edit ? <Composer people={meeting.people} initial={c.body} placeholder="Edit comment" submitLabel="Save" autoFocus onCancel={() => setEdit(false)} onSubmit={async body => { await meeting.edit(c.id, body); setEdit(false); }}/> : <Body text={c.body} people={meeting.people}/>}
  </div>;
}

// The thread card beside an open pin (or the new-comment card beside a draft pin), like a document comment.
function ThreadCard({ meeting, thread, style }) {
  const draft = !thread;
  return <div className="mm-card mm-ui" style={style} role="dialog" aria-label={draft ? 'New comment' : `Comment by ${thread.author}`} onClick={e => e.stopPropagation()}>
    {draft ? <><header className="mm-card-who"><Avatar name={meeting.user?.name}/><strong>{meeting.user?.name}</strong></header>
      <Composer people={meeting.people} placeholder="Comment or add others with @" submitLabel="Comment" autoFocus onCancel={() => { meeting.setDraft(null); meeting.setOpenId(null); }} onSubmit={meeting.add}/></>
      : <>{thread.resolvedAt && <p className="mm-resolved-note"><Check size={14}/>Resolved by {thread.resolvedBy}, {when(thread.resolvedAt)}</p>}
        <Message c={thread} meeting={meeting} root thread={thread}/>
        {thread.replies.map(r => <Message key={r.id} c={r} meeting={meeting} thread={thread}/>)}
        <Composer people={meeting.people} placeholder="Reply or add others with @" submitLabel="Reply" onSubmit={body => meeting.reply(thread.id, body)}/></>}
    {meeting.error && <p className="mm-error" role="alert">{meeting.error}</p>}
  </div>;
}

// Block pins and the open card, laid over the page. Positions come from the blocks on screen, so a pin stays on its block
// when the window is resized. A thread whose place is not on screen (a closed hour, zoomed-out graph) is listed in the bar.
export function CommentLayer({ meeting, deps }) {
  const [layout, setLayout] = useState({ pins: {}, card: null }), root = meeting.root;
  const items = meeting.draft ? [...meeting.shown, { id: 'draft', anchor: meeting.draft.anchor, draft: true }] : meeting.shown;
  const measure = useCallback(() => {
    const el = root.current; if (!el) return; const box = el.getBoundingClientRect(), pins = {}, hidden = [];
    for (const t of items) {
      if (t.anchor.kind === 'block') { const target = t.anchor.block === 'page' ? el : el.querySelector(`[data-anchor="${t.anchor.block}"]`); if (!target) { if (!t.draft) hidden.push(t.id); continue; } const r = target.getBoundingClientRect(); pins[t.id] = { left: r.left - box.left + t.anchor.x * r.width, top: r.top - box.top + t.anchor.y * r.height }; }
      else if (!t.draft && !el.querySelector(`.production-chart [data-pin="${t.id}"]`)) hidden.push(t.id);
    }
    let card = null; const at = meeting.openId && (el.querySelector(`[data-pin="${meeting.openId}"]`) || el.querySelector(`[data-pin-chip="${meeting.openId}"]`));
    if (at) { const r = at.getBoundingClientRect(), w = Math.min(360, box.width - 16), right = r.right - box.left + 10 + w <= box.width; card = { left: right ? r.right - box.left + 10 : Math.max(8, r.left - box.left - 10 - w), top: Math.max(0, r.top - box.top - 8), width: w }; }
    setLayout(prev => { const next = { pins, card }; return JSON.stringify(prev) === JSON.stringify(next) ? prev : next; });
    meeting.setHidden(prev => prev.join() === hidden.join() ? prev : hidden);
  }, [items, meeting.openId]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { measure(); }); // after every render: pins follow blocks that moved
  useEffect(() => { const el = root.current; if (!el) return; const ro = new ResizeObserver(() => measure()); ro.observe(el); const scroll = () => meeting.openId && measure(); window.addEventListener('scroll', scroll, { passive: true }); return () => { ro.disconnect(); window.removeEventListener('scroll', scroll); }; }, [measure, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = meeting.openId === 'draft' ? null : meeting.threads.find(t => t.id === meeting.openId);
  return <div className="mm-layer" aria-live="polite">
    {meeting.openId && meeting.spot && meeting.hidden.includes(meeting.openId) && <span className="mm-spot" data-pin-chip={meeting.openId} style={meeting.spot}/>}
    {meeting.menu && <ContextMenu meeting={meeting}/>}
    {items.filter(t => t.anchor.kind === 'block' && layout.pins[t.id]).map(t => <Pin key={t.id} thread={t.draft ? null : t} draft={t.draft} meeting={meeting} style={layout.pins[t.id]}/>)}
    {layout.card && (meeting.openId === 'draft' ? meeting.draft && <ThreadCard meeting={meeting} style={layout.card}/> : open && <ThreadCard meeting={meeting} thread={open} style={layout.card}/>)}
  </div>;
}

// The right-click menu, dropped where the mouse is. Comments whose place is not on screen (a closed hour, a zoomed graph)
// are listed here too, and open beside the menu.
function ContextMenu({ meeting }) {
  const m = meeting.menu, box = useRef(null);
  useEffect(() => { box.current?.querySelector('button')?.focus({ preventScroll: true }); }, [m.left, m.top]);
  const hidden = meeting.shown.filter(t => meeting.hidden.includes(t.id)), resolved = meeting.threads.filter(t => t.resolvedAt).length;
  const root = meeting.root.current, width = 260, left = root && m.left + width + 8 > root.clientWidth ? Math.max(8, m.left - width) : m.left;
  const item = (key, icon, label, run, extra) => <button key={key} type="button" role="menuitem" onClick={run}>{icon}<span>{label}</span>{extra}</button>;
  return <div className="mm-context mm-ui" role="menu" aria-label="Morning market" style={{ left, top: m.top, width }} onContextMenu={e => e.preventDefault()}
    ref={box}
    onKeyDown={e => { const list = [...e.currentTarget.querySelectorAll('button')], i = list.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); list[(i + d + list.length) % list.length]?.focus(); } }}>
    {item('add', <MessageSquarePlus size={18}/>, 'Comment here', meeting.commentHere)}
    {m.t != null && item('time', <Crosshair size={18}/>, `See 4M at ${clock(m.t)}`, () => { meeting.pick(m.t); meeting.closeMenu(); })}
    {resolved > 0 && item('resolved', meeting.showResolved ? <EyeOff size={18}/> : <Eye size={18}/>, `${meeting.showResolved ? 'Hide' : 'Show'} resolved (${resolved})`, () => { meeting.setShowResolved(v => !v); meeting.closeMenu(); })}
    {hidden.length > 0 && <><hr/><small>Not on screen</small>{hidden.slice(0, 6).map(t => item(t.id, <Avatar name={t.author} small/>, t.body.length > 30 ? `${t.body.slice(0, 30)}…` : t.body, () => meeting.openFromMenu(t.id)))}</>}
  </div>;
}

const mark = { raised: 'Raised', resolved: 'Resolved', checked: 'Checked OK' };
// Under the graph: the line and the 4M at the inspected time. Starts at now (running shift) or the shift's end.
export function FourMPanel({ meeting, log }) {
  const t = meeting.at, cards = fourMAt(meeting.fourM.entries, meeting.fourM.checks, t), near = eventsNear(meeting.events, t);
  const state = (log.modes || []).find(s => s.from <= t && s.to >= t), hour = (log.hours || []).find(h => h.from <= t && t < h.to) || (log.hours || []).find(h => h.from <= t && t <= h.to);
  const main = log.counters.waterjet ? 'waterjet' : log.counters.output ? 'output' : Object.keys(log.counters)[0];
  const downtime = hour ? (log.downtime || []).filter(d => d.hour === hour.hour) : [], rejects = hour ? (log.rejects || []).filter(r => r.hour === hour.hour) : [];
  return <section className="panel mm-fourm" data-anchor="fourm" aria-labelledby="mm-fourm-title">
    <header><div><h2 id="mm-fourm-title"><Clock3 size={20}/>At {clock(t, true)}</h2><p className="hint">{meeting.cursor == null ? (log.live ? 'Now. Click a time on the graph to look back.' : 'End of the shift. Click a time on the graph to look back.') : 'The line and the 4M at the time you clicked.'}</p></div>
      {meeting.cursor != null && <button type="button" className="btn secondary mm-ui" onClick={() => meeting.setCursor(null)}><RotateCcw size={16}/>{log.live ? 'Back to now' : 'Back to shift end'}</button>}</header>
    <div className="mm-strip">
      <div><span>Line</span>{state ? <b className="mm-state"><i style={{ background: modeColors[state.mode] || (state.mode === 'NORMAL' ? 'var(--ok)' : 'var(--text-3)') }}/>{modeNames[state.mode] || (state.mode === 'NORMAL' ? 'Normal' : state.mode.charAt(0) + state.mode.slice(1).toLowerCase())}</b> : <b className="muted">No data</b>}{state && <small>{clock(state.from)} – {state.then === 'now' ? 'now' : clock(state.to)}</small>}</div>
      <div><span>That hour</span>{hour ? <b>{hour.noData ? 'No data' : `${hour.counts[main] || 0}${!hour.inProgress && hour.plan != null ? ` of ${hour.plan}` : ''} pcs`}</b> : <b className="muted">—</b>}{hour && <small>{clock(hour.from)} – {clock(hour.to)}</small>}</div>
      <div><span>Downtime that hour</span>{downtime.length ? downtime.map(d => <b key={d.id || d.at} className="mm-wrap">{d.minutes} min · {d.reason || d.category}</b>) : <b className="muted">None logged</b>}</div>
      <div><span>Rejects that hour</span>{rejects.length ? <b>{rejects.reduce((s, r) => s + r.ng + r.loft, 0)} pcs{rejects.some(r => r.slab + r.returnRoll > 0) ? ` · ${rejects.reduce((s, r) => s + r.slab + r.returnRoll, 0)} m slab/roll` : ''}{rejects[0].code ? ` · ${rejects[0].code}` : ''}</b> : <b className="muted">None logged</b>}</div>
    </div>
    <div className="mm-cards">{fourMCategories.map(([key, label]) => { const c = cards[key], Icon = fourMIcons[key]; return <article key={key} className={`mm-4m ${c.status === 'NG' ? 'ng' : 'ok'}`}>
      <header><h3>{Icon && <span className="mm-4m-icon"><Icon size={16} aria-hidden="true"/></span>}{label}</h3><b>{c.status === 'NG' ? 'NG' : 'OK'}</b></header>
      {c.status === 'NG' && c.open.map(e => <div key={e.id} className="mm-4m-issue"><p>{e.issue}</p><small>Raised {clock(Date.parse(e.createdAt))} by {e.actor || 'someone'}, open {span(Math.round((t - Date.parse(e.createdAt)) / 1000))}</small></div>)}
      {c.status === 'OK' && <small>Checked {clock(c.since)}{c.check.actor ? ` by ${c.check.actor}` : ''}{c.check.action ? `: ${c.check.action}` : ''}</small>}
      {c.status === 'NONE' && <small>No problem raised.</small>}
    </article>; })}</div>
    <div className="mm-events"><h3>4M changes within 30 min</h3>{near.length ? <ol>{near.map((e, i) => <li key={i} className={`mm-ev ${e.kind}`}><time>{clock(e.at)}</time><span className="mm-ev-kind">{mark[e.kind]}</span><span className="mm-ev-cat">{fourMCategories.find(([k]) => k === e.category)?.[1] || e.category}</span><span className="mm-ev-text">{e.text || '—'}{e.actor ? <small> · {e.actor}</small> : null}</span></li>)}</ol> : <p className="hint">No 4M change between {clock(t - 1800000)} and {clock(t + 1800000)}.</p>}</div>
  </section>;
}

// Drawn inside the graph: the inspected time as a line with a flag, and each 4M change as a small mark on the time axis.
export function ChartMarks({ meeting, sx, x0, x1, top, bottom }) {
  if (!meeting?.on) return null;
  const t = meeting.at, show = t >= x0 && t <= x1;
  return <g className="mm-marks" aria-hidden="true">
    {meeting.events.filter(e => e.at >= x0 && e.at <= x1).map((e, i) => <g key={i} className={`mm-ev-mark ${e.kind}`} transform={`translate(${sx(e.at).toFixed(1)},${bottom})`}><path d="M0,-7 L5,0 L0,7 L-5,0 Z"/><title>{`${clock(e.at)} ${mark[e.kind]}: ${fourMCategories.find(([k]) => k === e.category)?.[1] || e.category}${e.text ? ` · ${e.text}` : ''}`}</title></g>)}
    {show && <g className="mm-cursor"><line x1={sx(t)} x2={sx(t)} y1={top} y2={bottom}/><rect x={sx(t) - 30} y={top - 2} width={60} height={20} rx={10}/><text x={sx(t)} y={top + 12} textAnchor="middle">{clock(t)}</text></g>}
  </g>;
}
