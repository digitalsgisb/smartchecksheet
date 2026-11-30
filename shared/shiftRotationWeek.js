// Executives confirm the shift rotation once a week. The week starts Monday 00:00 Malaysia time (UTC+8, no DST).
const myt = 8 * 3600000;
export function weekStart(now = Date.now()) {
  const local = new Date(now + myt), back = (local.getUTCDay() + 6) % 7;
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back) - myt;
}
// Due when there is no plan yet, or nobody saved or confirmed it since this week began.
export function rotationDue(rotation, now = Date.now()) {
  const saved = Date.parse(rotation?.updatedAt || '');
  return !Number.isFinite(saved) || saved < weekStart(now);
}
