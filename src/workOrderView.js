export const statuses = { open: 'Open', acknowledged: 'Acknowledged', in_progress: 'In progress', pending_material: 'Pending material', on_hold: 'On hold', resolved: 'Awaiting verification', closed: 'Closed', returned: 'Returned', cancelled: 'Cancelled' };
export const finished = status => ['closed', 'cancelled'].includes(status);
// Active jobs are the ones still with maintenance; repairs awaiting verification have their own view.
export const active = status => !finished(status) && status !== 'resolved';
export const plantLabel = plant => ({ 'sendayan': 'Sendayan', 'port-klang': 'Port Klang' }[plant] || 'Plant not recorded');
export const stamp = value => value ? new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'short' }) : '—';
// Card times, readable at a glance: "Today, 08:50", "Yesterday, 23:30" or "27 Nov, 09:00" (Malaysia time).
const myDay = time => new Date(time).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
export function shortStamp(value, now = Date.now()) {
  if (!value || Number.isNaN(Date.parse(value))) return '—';
  const clock = new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hour12: false });
  const day = myDay(value), label = day === myDay(now) ? 'Today' : day === myDay(now - 864e5) ? 'Yesterday' : new Date(value).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short' });
  return `${label}, ${clock}`;
}
export function filterOrders(orders, { view = 'active', search = '', plant = '', location = '', status = '' } = {}) {
  const query = search.trim().toLowerCase();
  return orders.filter(o => (view === 'all' || (view === 'history' ? finished(o.status) : view === 'verify' ? o.status === 'resolved' : active(o.status)))
    && (!plant || o.plantId === plant) && (!location || o.location === location) && (!status || o.status === status)
    && (!query || [o.number, o.machineName, o.issueDescription, o.location, o.area, o.reportedByName, plantLabel(o.plantId)].some(value => String(value || '').toLowerCase().includes(query))))
    .sort((a, b) => (view === 'all' ? Number(b.status === 'resolved') - Number(a.status === 'resolved') : 0)
      || Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
}
export function needsDowntimeReason(order, now = Date.now()) {
  return order.responsibleDepartment === 'Production' && !order.productionDowntimeReason && Math.round((now - Date.parse(order.createdAt)) / 60000) >= 60;
}
