// Planned stops booked in advance (agreed 2026-12-02). A booking is a window of the running shift with a reason from the
// Planned Stop list. The plan stays flat through it whether or not the stop was started: the booked time not covered by a
// real planned state (rest, planned stop, model change) is tracked as "booking gaps" and taken off the plan like a planned stop.
// Times are epoch milliseconds in Malaysia time (no daylight saving).
export const maxBookings = 5;
export const bookingReasons = ['Meeting', 'Training', '5S', 'Briefing', 'Cleaning', 'Preventive maintenance', 'Trial', 'Stock take', 'Other'];
const valid = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

// The booking's start as a time of day inside the shift (a night shift runs past midnight).
export function bookingStart(shift, hhmm) {
  if (!valid(hhmm)) throw new Error('Enter the start like 14:00.');
  const start = Date.parse(shift.startAt), day = Date.parse(`${shift.date}T${hhmm}:00+08:00`);
  return day < start ? day + 86400000 : day;
}
const overlaps = (a, b) => a.from < b.to && b.from < a.to;
const hm = t => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// Checks a new booking against the shift, its rests and its other bookings. Returns { from, to, minutes, reason }.
export function checkBooking({ start, minutes, reason }, { shift, rests = [], bookings = [], now = Date.now() }) {
  if (!shift || shift.status !== 'active') throw new Error('Start the shift first.');
  const mins = Number(minutes);
  if (!Number.isInteger(mins) || mins < 5 || mins > 240) throw new Error('Planned stop must be 5 to 240 minutes.');
  const why = String(reason || '').trim().slice(0, 120); if (!why) throw new Error('Choose a reason.');
  const from = bookingStart(shift, start), to = from + mins * 60000;
  if (from < Date.parse(shift.startAt) || to > Date.parse(shift.endAt)) throw new Error('The planned stop must be inside the shift.');
  if (from <= now) throw new Error('Choose a start time that is still to come.');
  if (bookings.filter(b => !b.cancelledAt).length >= maxBookings) throw new Error(`Up to ${maxBookings} planned stops per shift.`);
  const rest = rests.find(r => overlaps(r, { from, to })); if (rest) throw new Error(`It overlaps rest ${hm(rest.from)} – ${hm(rest.to)}.`);
  const other = bookings.find(b => !b.cancelledAt && overlaps(b, { from, to })); if (other) throw new Error(`It overlaps the planned stop at ${hm(other.from)}.`);
  return { from, to, minutes: mins, reason: why };
}

export const liveBookings = list => (list || []).filter(b => !b.cancelledAt);
export const bookingAt = (list, t) => liveBookings(list).find(b => b.from <= t && t < b.to) || null;
export const nextBooking = (list, t) => liveBookings(list).filter(b => b.to > t).sort((a, b) => a.from - b.from)[0] || null;

// Union of [from, to] windows (objects or pairs), sorted.
export function mergeWindows(list) {
  const out = [];
  for (const [a, b] of list.map(w => Array.isArray(w) ? w : [w.from, w.to]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1); if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
export const overlapMs = (windows, a, b) => (windows || []).reduce((sum, [p, q]) => sum + Math.max(0, Math.min(q, b) - Math.max(p, a)), 0);

// Called every tick/telemetry: adds the time since the last call to the gaps when a booking runs and the line is not in a
// planned state. Steps longer than 5 s (server down, lost telemetry) count only the last 5 s. Returns the gaps.
export function trackBookingGap(gaps, { bookings, now, last, covered }) {
  const b = bookingAt(bookings, now), list = gaps || [];
  if (!b || covered || !Number.isFinite(last)) return list;
  const a = Math.max(last, b.from, now - 5000); if (now <= a) return list;
  const prev = list.at(-1); if (prev && a - prev[1] <= 1500) prev[1] = now; else list.push([a, now]);
  return list;
}
// Plan pieces the booking gaps take off a window, at the standard rate (60 / minutes per piece).
export const bookingCut = (gaps, a, b, cycle) => Number(cycle) > 0 ? Math.round(overlapMs(gaps, a, b) / 60000 / Number(cycle)) : 0;
