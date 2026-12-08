// Fixed rest times (agreed 2026-12-02): rest follows the clock, not a button, so it cannot be stretched to cover a missed plan.
// Each line has a table of rest windows per shift kind (Settings → Rest times). Only a developer sees or
// changes it (boss's rule 2026-12-08, after a mid-shift edit gave SDY1 two rests on 7 Dec).
// The server turns the table into the running shift's windows and sends them to the line's Pi (checksheet/rest_schedule).
export const restKinds = [
  { key: 'day', label: 'Day', hours: '08:00 – 16:15', shift: 'Day', overtime: false },
  { key: 'night', label: 'Night', hours: '16:15 – 00:30', shift: 'Night', overtime: false },
  { key: 'dayOt', label: 'Day with OT', hours: '08:00 – 20:00', shift: 'Day', overtime: true },
  { key: 'nightOt', label: 'Night with OT', hours: '20:00 – 08:00', shift: 'Night', overtime: true }
];
export const restViewRoles = ['developer']; // locked 2026-12-08: only developers see or change rest and model change times
export const restEditRoles = ['developer'];
export const maxRests = 3;
const base = { day: [['11:30', '12:15']], night: [['19:00', '19:45']], dayOt: [['12:00', '12:45'], ['16:15', '16:30']], nightOt: [['00:00', '00:30'], ['04:00', '04:30']] };
// Sendayan times finalised 2026-12-08 (SDY1 = FC line 1, SDY2 = FC line 2): night rest at 20:00 on both; FC line 1 eats at
// 12:00 on the day shift, FC line 2 at 11:30. Port Klang lines use the base table.
const lineDefaults = {
  SDY1: { day: [['12:00', '12:45']], night: [['20:00', '20:45']], dayOt: [['12:00', '12:45'], ['16:15', '16:30']] },
  SDY2: { day: [['11:30', '12:15']], night: [['20:00', '20:45']], dayOt: [['11:30', '12:15'], ['16:15', '16:30']] }
};
// friday: null = Friday follows the normal times; or a second table (same four kinds) used on a shift that starts on a Friday.
export const defaultRests = line => structuredClone({ ...base, ...(lineDefaults[line] || {}), friday: null });
export const isFriday = date => new Date(`${date}T00:00:00Z`).getUTCDay() === 5;
export const restKind = (shift, overtime) => restKinds.find(k => k.shift === shift && k.overtime === (overtime === true))?.key || null;

const hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = t => { const m = hhmm.exec(t); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
// Shift start and length in minutes of the day, to check a rest sits inside its shift (night windows wrap past midnight).
const shiftSpan = { day: [480, 495], night: [975, 495], dayOt: [480, 720], nightOt: [1200, 720] };
const offset = (kind, t) => (minutesOf(t) - shiftSpan[kind][0] + 1440) % 1440;
export const restLabel = ([from, to]) => `${from} – ${to}`;
export const restMinutes = ([from, to]) => (minutesOf(to) - minutesOf(from) + 1440) % 1440;

// Checks and normalises an edited table; throws a plain message for the editor.
export function cleanRestTable(table) {
  const out = cleanKinds(table, '');
  out.friday = table.friday == null ? null : cleanKinds(table.friday, 'Friday ');
  return out;
}
function cleanKinds(table, prefix) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error(`${prefix}Rest times are missing.`);
  const out = {};
  for (const { key, label: name } of restKinds) {
    const label = prefix + name;
    const rows = table[key] ?? [];
    if (!Array.isArray(rows) || rows.length > maxRests) throw new Error(`${label}: up to ${maxRests} rests.`);
    out[key] = rows.map(row => { if (!Array.isArray(row) || row.length !== 2 || !row.every(t => hhmm.test(String(t)))) throw new Error(`${label}: use times like 11:30.`); return [String(row[0]), String(row[1])]; })
      .sort((a, b) => offset(key, a[0]) - offset(key, b[0]));
    const length = shiftSpan[key][1];
    out[key].forEach((row, i) => {
      const a = offset(key, row[0]), b = a + restMinutes(row);
      if (offset(key, row[1]) <= a) throw new Error(`${label}: rest ${restLabel(row)} must end after it starts.`);
      if (b > length) throw new Error(`${label}: rest ${restLabel(row)} is outside the shift (${restKinds.find(k => k.key === key).hours}).`);
      const prev = out[key][i - 1]; if (prev && offset(key, prev[0]) + restMinutes(prev) > a) throw new Error(`${label}: rests ${restLabel(prev)} and ${restLabel(row)} overlap.`);
    });
  }
  return out;
}

// The rest windows of one shift as epoch ms, Malaysia time. shift: { date, shift, overtime, startAt, endAt }.
// A shift dated Friday (a night shift is dated by the day it starts) uses the Friday table when there is one.
export function restWindows(shift, table) {
  const kind = restKind(shift?.shift, shift?.overtime), start = Date.parse(shift?.startAt), end = Date.parse(shift?.endAt);
  if (table?.friday && isFriday(shift?.date)) table = table.friday;
  if (!kind || !table?.[kind] || !Number.isFinite(start) || !Number.isFinite(end)) return [];
  const startMinute = shiftSpan[kind][0], day = Date.parse(`${shift.date}T00:00:00+08:00`);
  if (!Number.isFinite(day)) return [];
  return table[kind].map(row => { const from = day + (startMinute + offset(kind, row[0])) * 60000; return { from, to: from + restMinutes(row) * 60000 }; })
    .map(w => ({ from: Math.max(w.from, start), to: Math.min(w.to, end) })).filter(w => w.to > w.from);
}
export const restAt = (windows, t) => (windows || []).find(w => w.from <= t && t < w.to) || null;
export const nextRest = (windows, t) => (windows || []).filter(w => w.from > t).sort((a, b) => a.from - b.from)[0] || null;
// Same windows → same id, so the server can tell whether the Pi already holds this schedule.
export function restScheduleId(shiftId, windows) {
  const text = `${shiftId}|${(windows || []).map(w => `${w.from}-${w.to}`).join(',')}`; let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
// Downtime timer seconds so far, leaving out time it sat paused for a rest (pausedMs done, pausedAt one still going).
export function timerElapsedSeconds(t, now = Date.now()) {
  if (!t || t.status !== 'running') return Number(t?.elapsedSeconds) || 0;
  const paused = (Number(t.pausedMs) || 0) + (t.pausedAt ? Math.max(0, now - t.pausedAt) : 0);
  return Math.max(0, (now - t.startedAt - paused) / 1000);
}
