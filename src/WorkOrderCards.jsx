import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CheckCircle2, History, MapPin, Package, RefreshCw, RotateCcw, Search, ShieldCheck, SlidersHorizontal, User, Wrench, X } from 'lucide-react';
import { api, lineUrl } from './api.js';
import { PageSkeleton, SlideGroup } from './ui.jsx';
import { active, filterOrders, finished, needsDowntimeReason, plantLabel, shortStamp, stamp, statuses } from './workOrderView.js';
import SmoothSelect from './SmoothSelect.jsx';

const statusClass = status => Object.hasOwn(statuses, status) ? status : 'unknown';
function Status({ status }) { return <span className={`cmms-status status-${statusClass(status)}`}><i/>{statuses[status] || status}</span>; }
// Reported and last update, side by side in one place so both are read at a glance (on cards and in the job details).
function Dates({ order, full = false }) { const show = full ? stamp : shortStamp; return <dl className={`cmms-dates${full ? ' full' : ''}`}><div><dt>Reported</dt><dd>{show(order.createdAt)}</dd></div><div><dt>Last update</dt><dd>{show(order.updatedAt || order.createdAt)}</dd></div></dl>; }
function Place({ order }) { return <span className="cmms-place"><MapPin size={15}/><span>{[plantLabel(order.plantId), order.location, order.area].filter(Boolean).join(' · ')}</span></span>; }

const photoUrl = (order, photo, line) => lineUrl(`/cmms/work-orders/${encodeURIComponent(order.id)}/photos/${encodeURIComponent(photo.id)}`, line);
// The card leads with the reported issue photos; completed-repair photos sit to their right so the fix can be judged at a glance.
// Up to three photos show side by side (before and after both kept when present); the last one counts any others.
// Photos are never cropped: each frame's width follows its photo's shape (portrait narrow, landscape wide) and any gap is filled by a blurred copy.
function CardPhotos({ order }) {
  const [ratios, setRatios] = useState({});
  const photos = order.photos || [], after = photos.filter(p => p.kind === 'after'), before = photos.filter(p => p.kind !== 'after');
  if (!photos.length) return <div className="cmms-card-media cmms-card-media-empty" aria-hidden="true"><Wrench size={40}/><span>No photo</span></div>;
  const afterShown = after.length ? Math.min(after.length, before.length ? 1 : 3) : 0, shown = [...before.slice(0, 3 - afterShown), ...after.slice(0, afterShown)], more = photos.length - shown.length;
  const measure = (id, img) => { const r = Math.min(1.8, Math.max(.6, img.naturalWidth / img.naturalHeight || 1)); setRatios(v => v[id] === r ? v : { ...v, [id]: r }); };
  return <><img className="cmms-card-backdrop" src={photoUrl(order, shown[0])} alt="" aria-hidden="true" loading="lazy" decoding="async"/><div className="cmms-card-media">{shown.map((p, i) => {
    const label = before.length && after.length && (i === 0 ? 'Before' : p === after[0] ? 'After' : ''), src = photoUrl(order, p);
    return <figure key={p.id} className={p.kind === 'after' ? 'after' : ''} style={{ flexGrow: (ratios[p.id] || 1) * 100 }}><img className="cmms-photo-fill" src={src} alt="" aria-hidden="true" loading="lazy" decoding="async"/><img className="cmms-photo" src={src} alt="" loading="lazy" decoding="async" onLoad={e => measure(p.id, e.currentTarget)} onError={e => e.currentTarget.closest('figure').classList.add('failed')}/>{label && <figcaption>{label}</figcaption>}{more > 0 && i === shown.length - 1 && <span className="cmms-card-more">+{more}</span>}</figure>;
  })}</div></>;
}

function RepairPhotos({ order, line, loading }) {
  return <section className="cmms-detail-section"><h3>Repair evidence</h3><div className="cmms-photos">{order.photos?.map(p => <figure key={p.id}><a href={lineUrl(`/cmms/work-orders/${encodeURIComponent(order.id)}/photos/${encodeURIComponent(p.id)}`, line)} target="_blank" rel="noreferrer" aria-label={`Open ${(p.kind || 'Photo').replaceAll('_', ' ')} photo`}><img src={lineUrl(`/cmms/work-orders/${encodeURIComponent(order.id)}/photos/${encodeURIComponent(p.id)}`, line)} alt={p.originalName || p.kind} loading="lazy"/></a><figcaption>{p.kind === 'issue' ? 'Reported issue' : p.kind === 'after' ? 'Completed repair' : (p.kind || 'Photo').replaceAll('_', ' ')}</figcaption></figure>)}</div>{!order.photos?.length && <p className="hint">{loading ? 'Loading photos…' : 'No photos were returned by CMMS.'}</p>}</section>;
}

export function WorkOrderBoard({ data, busy, onRefresh, onOpen }) {
  const [view, setView] = useState(() => { try { const v = sessionStorage.getItem('work-orders-view'); sessionStorage.removeItem('work-orders-view'); return v === 'verify' ? v : 'active'; } catch { return 'active'; } }), [search, setSearch] = useState(''), [plant, setPlant] = useState(''), [location, setLocation] = useState(''), [status, setStatus] = useState(''), [filtersOpen, setFiltersOpen] = useState(false);
  const all = data?.orders || [];
  const orders = filterOrders(all, { view, search, plant, location, status });
  const locations = [...new Set(all.filter(o => !plant || o.plantId === plant).map(o => o.location).filter(Boolean))].sort();
  const views = [
    { id: 'verify', label: 'To verify', count: all.filter(o => o.status === 'resolved').length, icon: ShieldCheck },
    { id: 'active', label: 'Active jobs', count: all.filter(o => active(o.status)).length, icon: Wrench },
    { id: 'history', label: 'History', count: all.filter(o => finished(o.status)).length, icon: History },
    { id: 'all', label: 'All jobs', count: all.length, icon: Package }
  ];
  return <section className="cmms-board" aria-label="Work order cards">
    <SlideGroup className="cmms-view-tabs" role="group" aria-label="Work order views" selector="button.selected">{views.map(({ id, label, count, icon: Icon }) => <button key={id} aria-pressed={view === id} className={`${view === id ? 'selected' : ''} ${id === 'verify' && count ? 'cmms-needs-verify' : ''}`} onClick={() => { setView(id); setStatus(''); }}><Icon size={18}/>{label}<b>{count}</b></button>)}</SlideGroup>
    <div className="panel cmms-controls"><div className="cmms-toolbar"><label className="cmms-search"><Search size={18}/><input aria-label="Search work orders" placeholder="Search jobs…" value={search} onChange={e => setSearch(e.target.value)}/></label><button type="button" className="btn secondary cmms-filter-toggle" aria-expanded={filtersOpen} aria-controls="cmms-filters" aria-label="Filters" onClick={() => setFiltersOpen(v => !v)}><SlidersHorizontal size={18}/>{[plant, location, status].filter(Boolean).length > 0 && <b>{[plant, location, status].filter(Boolean).length}</b>}</button><button className="btn secondary cmms-refresh" disabled={busy} aria-label={busy ? 'Refreshing' : 'Refresh'} onClick={onRefresh}><RefreshCw size={17}/><span>{busy ? 'Refreshing…' : 'Refresh'}</span></button></div>
      <div className="cmms-filters" id="cmms-filters" data-open={filtersOpen || undefined}><label><span>Plant</span><SmoothSelect required={false} ariaLabel="Plant" placeholder="All plants" items={[{ value: '', label: 'All plants' }, ...(data?.plants || []).map(p => ({ value: p, label: plantLabel(p) }))]} value={plant} onChange={value => { setPlant(value); setLocation(''); }}/></label><label><span>Section / place</span><SmoothSelect required={false} ariaLabel="Place" placeholder="All places" items={[{ value: '', label: 'All places' }, ...locations]} value={location} onChange={setLocation}/></label><label><span>Status</span><SmoothSelect required={false} ariaLabel="Status" placeholder="All statuses" items={[{ value: '', label: 'All statuses' }, ...Object.entries(statuses).filter(([key]) => view === 'all' || (view === 'history' ? finished(key) : view === 'verify' ? key === 'resolved' : active(key))).map(([key, label]) => ({ value: key, label }))]} value={status} onChange={setStatus}/></label></div>
    </div>
    <div className="cmms-results"><span>{orders.length} {orders.length === 1 ? 'job' : 'jobs'} · {views.find(v => v.id === view).label}</span><small>{data ? `Updated ${stamp(data.fetchedAt)} · Live` : busy ? 'Connecting to CMMS…' : 'Connection setup required'}</small></div>
    {!data && busy && <PageSkeleton variant="grid" label="Connecting to CMMS"/>}
    <div className="cmms-card-grid">{orders.map(order => <button key={order.id} className={`cmms-job-card status-${statusClass(order.status)}`} onClick={() => onOpen(order)} aria-label={`Open ${order.number}, ${statuses[order.status] || order.status}, ${order.machineName}`}>
      <CardPhotos order={order}/>
      <div className="cmms-card-top"><span className="cmms-job-number">{order.number}</span><span className={`cmms-priority priority-${order.priority}`}>{order.priority}</span></div>
      <div className="cmms-card-glass"><Dates order={order}/><Status status={order.status}/><h2>{order.machineName || order.title || 'Equipment not recorded'}</h2><Place order={order}/><p className="cmms-card-issue">{order.issueDescription || order.title}</p>
      <div className="cmms-card-people"><span><User size={15}/>{order.reportedByName || 'Reporter not recorded'}</span>{order.issueCategoryName && <span><Wrench size={15}/>{order.issueCategoryName}</span>}</div>
      <div className="cmms-card-foot"><strong>{order.status === 'resolved' ? 'Verify repair' : view === 'history' ? 'View history' : 'View job'}<ArrowUpRight size={16}/></strong></div></div>
    </button>)}</div>
    {data && !orders.length && <div className="panel empty"><Wrench size={32}/><h3>{view === 'verify' ? 'No repairs awaiting verification' : view === 'history' ? 'No completed jobs here yet' : 'No matching work orders'}</h3><p>{all.length ? 'Try another view, place or search.' : 'Jobs issued by the connected CMMS requester will appear here.'}</p>{(search || plant || location || status) && <button className="btn secondary" onClick={() => { setSearch(''); setPlant(''); setLocation(''); setStatus(''); }}>Clear filters</button>}</div>}
  </section>;
}

export function WorkOrderDetailDialog({ order, line, canVerify, loading, error, onClose, onUpdated, onRefresh }) {
  const ref = useRef(null), alive = useRef(true), verifying = useRef(false);
  const [tab, setTab] = useState('overview'), [note, setNote] = useState(''), [reason, setReason] = useState(''), [checks, setChecks] = useState({ location: false, repair: false, operation: false });
  const [action, setAction] = useState(''), [verifyError, setVerifyError] = useState('');
  useEffect(() => { alive.current = true; ref.current.showModal(); return () => { alive.current = false; }; }, []);
  useEffect(() => { setNote(''); setReason(''); setChecks({ location: false, repair: false, operation: false }); setVerifyError(''); }, [order.id, order.status]);
  const requiresReason = needsDowntimeReason(order);
  const ready = Object.values(checks).every(Boolean) && (!requiresReason || reason.trim());
  const close = () => { if (!verifying.current) onClose(); };
  async function verify(status) {
    if (verifying.current) return;
    if (status === 'closed' && !ready) { setVerifyError('Complete the inspection checks and required downtime reason.'); return; }
    if (status === 'returned' && !note.trim()) { setVerifyError('Explain what still needs attention in the verification note.'); return; }
    verifying.current = true; setAction(status); setVerifyError('');
    try {
      const result = await api(`/cmms/work-orders/${encodeURIComponent(order.id)}/verification?line=${encodeURIComponent(line)}`, { status, expectedUpdatedAt: order.updatedAt, note, checks, productionDowntimeReason: reason }, 'PATCH');
      if (alive.current) onUpdated(result.order);
    } catch (e) { if (alive.current) { setVerifyError(`${e.message} Refresh this job to confirm its current status before retrying.`); } }
    finally { verifying.current = false; if (alive.current) setAction(''); }
  }
  const activities = [...(order.activities || [])].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return <dialog ref={ref} className="panel cmms-dialog cmms-detail-dialog" aria-labelledby="cmms-detail-title" onCancel={e => { e.preventDefault(); close(); }}>
    <div className="cmms-dialog-head"><div><span className="eyebrow">WORK ORDER · {order.number}</span><h2 id="cmms-detail-title">{order.machineName || order.title}</h2></div><button className="btn secondary" disabled={!!action} aria-label="Close work order details" onClick={close}><X size={18}/></button></div>
    <div className="cmms-detail-status"><Status status={order.status}/><span className={`cmms-priority priority-${order.priority}`}>{order.priority}</span></div><Dates order={order} full/><Place order={order}/>
    <div className="cmms-detail-tabs" role="group" aria-label="Work order details">{[['overview', 'Details'], ['history', `History (${activities.length})`], ['photos', `Photos (${order.photos?.length || 0})`]].map(([key, label]) => <button aria-pressed={tab === key} className={tab === key ? 'selected' : ''} key={key} onClick={() => setTab(key)}>{label}</button>)}</div>
    {loading && <PageSkeleton variant="list" label="Loading maintenance details"/>}{error && <p className="form-error" role="alert">{error} Details may be outdated.</p>}
    {tab === 'overview' && <>
      <div className="cmms-detail-section"><span className="eyebrow">REPORTED ISSUE</span><p className="cmms-description">{order.issueDescription}</p></div>
      <dl className="cmms-facts">{[['Plant', plantLabel(order.plantId)], ['Section / place', order.location], ['Area', order.area], ['Equipment', order.machineName], ['Assigned technician', order.assignedTo || 'Awaiting assignment'], ['Reported by', order.reportedByName], ['Issue category', order.issueCategoryName], ['Shift group', order.shiftGroup], ['Department', order.responsibleDepartment], ['Work date', order.workDate], ['Reported', stamp(order.createdAt)], ['Acknowledged', stamp(order.acknowledgedAt)], ['Repair started', stamp(order.maintenanceStartedAt)], ['Resolved', stamp(order.resolvedAt)], ['Closed', stamp(order.closedAt)], ['Last updated', stamp(order.updatedAt)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not recorded'}</dd></div>)}</dl>
      <section className="cmms-repair-summary"><h3>Repair summary</h3><p className="cmms-description">{order.completionNote || 'No repair note yet.'}</p>{order.maintenanceActualMinutes != null && <p>Repair time: <strong>{order.maintenanceActualMinutes} minutes</strong></p>}</section>
      <RepairPhotos order={order} line={line} loading={loading}/>
      {order.productionDowntimeReason && <div className="cmms-detail-section"><h3>Downtime explanation</h3><p className="cmms-description">{order.productionDowntimeReason}</p></div>}
      {order.status === 'resolved' && <section className="cmms-verification" aria-labelledby="cmms-verify-title"><div className="cmms-verification-heading"><ShieldCheck size={24}/><div><h3 id="cmms-verify-title">Verify the completed repair</h3><p>Check the repair, then close or return.</p></div></div>
        {canVerify ? <><fieldset disabled={!!action || loading || !!error}><legend>Confirm your inspection</legend>{[['location', 'Equipment & location checked.'], ['repair', 'Repair note & photos reviewed.'], ['operation', 'Tested and ready to use.']].map(([key, label]) => <label key={key} className="cmms-check"><input type="checkbox" checked={checks[key]} onChange={e => setChecks(c => ({ ...c, [key]: e.target.checked }))}/><span>{label}</span></label>)}
          <label className="field"><span>Note · required to return</span><textarea rows={3} maxLength={2000} value={note} onChange={e => setNote(e.target.value)} placeholder="Inspection result or remaining issue…"/></label>
          {requiresReason && <label className="field"><span>Delay reason · required (60+ min)</span><textarea rows={2} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} placeholder="Confirm the delay reason with maintenance."/></label>}
          <div className="cmms-verify-actions"><button className="btn cmms-close-job" disabled={!ready || !!action} onClick={() => verify('closed')}><CheckCircle2 size={18}/>{action === 'closed' ? 'Closing…' : 'Verify & Close'}</button><button className="btn cmms-return-job" disabled={!note.trim() || !!action} onClick={() => verify('returned')}><RotateCcw size={18}/>{action === 'returned' ? 'Returning…' : 'Return to Maintenance'}</button></div>
        </fieldset><p className="hint">Saved with your name & line.</p></> : <p className="notice">An operator, management user or developer must verify this repair.</p>}
        {verifyError && <div className="form-error" role="alert">{verifyError}<button className="text-btn" disabled={!!action} onClick={onRefresh}><RefreshCw size={16}/>Refresh job</button></div>}
      </section>}
      {order.status === 'closed' && <div className="cmms-completed"><CheckCircle2 size={22}/><div><strong>Repair verified and closed</strong><p>{stamp(order.closedAt || order.updatedAt)} · See History for verification notes.</p></div></div>}
      {order.status === 'returned' && <div className="notice"><RotateCcw size={20}/>Returned to maintenance for further work. See History for the return reason.</div>}
    </>}
    {tab === 'photos' && <RepairPhotos order={order} line={line} loading={loading}/>}
    {tab === 'history' && <section className="cmms-detail-section"><h3>Job history</h3><p>Latest activity first · all times in Malaysia time.</p><ol className="cmms-history">{activities.map(a => <li key={a.id}><span className={`cmms-timeline-dot status-${statusClass(a.status)}`}/><div><span className="cmms-history-action">{statuses[a.status] || a.action?.replaceAll('_', ' ') || 'Update'}</span><p className="cmms-description">{a.message || a.action}</p><small>{stamp(a.createdAt)}</small></div></li>)}</ol>{!activities.length && <p className="hint">{loading ? 'Loading history…' : 'No activity history was returned by CMMS.'}</p>}</section>}

  </dialog>;
}
