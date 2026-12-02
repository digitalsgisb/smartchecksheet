// Planned stops booked in advance for the running shift (shared/plannedStops.js has the rules). Bookings live in their own
// table, not in a line's state blob, so the production log can show them for any past shift. A booking can be cancelled
// until its start; after that it is locked. When one ends the line's workspace says how much of it ran without a real
// planned stop: all of it means the stop was never taken, which goes to Shift History.
import { randomUUID } from 'node:crypto';
import { bookingReasons, checkBooking, maxBookings } from '../shared/plannedStops.js';

const hm = t => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const bookingText = b => `${b.reason} ${hm(b.from)} – ${hm(b.to)} (${b.minutes} min)`;

export function createPlannedStops({ db, history = null, workspaceFor = () => null, canBook = () => true, onChange = () => {}, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS planned_stops (id TEXT PRIMARY KEY, line TEXT NOT NULL, shift_id TEXT NOT NULL, from_at INTEGER NOT NULL, to_at INTEGER NOT NULL, minutes INTEGER NOT NULL, reason TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, cancelled_by TEXT, cancelled_at INTEGER, outcome TEXT);
    CREATE INDEX IF NOT EXISTS planned_stops_shift ON planned_stops(line, shift_id);`);
  const shape = r => ({ id: r.id, shiftId: r.shift_id, from: r.from_at, to: r.to_at, minutes: r.minutes, reason: r.reason, by: r.created_by, at: r.created_at, cancelledBy: r.cancelled_by || null, cancelledAt: r.cancelled_at || null, outcome: r.outcome || null });
  const list = (line, shiftId) => shiftId ? db.prepare('SELECT * FROM planned_stops WHERE line=? AND shift_id=? ORDER BY from_at').all(line, shiftId).map(shape) : [];
  const note = (line, shiftId, title, detail, actor) => { try { history?.log(line, { shiftId, title, detail, actor }); } catch (error) { console.error('Shift history:', error.message); } };

  function add(line, body, actor) {
    const snap = workspaceFor(line)?.snapshot(); if (!snap) throw new Error('Planned stops are not available on this line.');
    const shift = snap.shift, b = checkBooking(body || {}, { shift, rests: snap.rests || [], bookings: list(line, shift?.id), now: now() });
    const row = { id: randomUUID(), line, shift_id: shift.id, from_at: b.from, to_at: b.to, minutes: b.minutes, reason: b.reason, created_by: actor, created_at: now() };
    db.prepare('INSERT INTO planned_stops(id,line,shift_id,from_at,to_at,minutes,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(...Object.values(row));
    note(line, shift.id, 'Planned stop booked', bookingText(b), actor); onChange(line);
    return shape(row);
  }
  function cancel(line, id, actor) {
    const row = db.prepare('SELECT * FROM planned_stops WHERE id=? AND line=?').get(id, line); if (!row) throw new Error('Planned stop not found.');
    if (row.cancelled_at) throw new Error('This planned stop is already cancelled.');
    if (row.from_at <= now()) throw new Error('This planned stop has started. It can no longer be cancelled.');
    db.prepare('UPDATE planned_stops SET cancelled_by=?, cancelled_at=? WHERE id=?').run(actor, now(), id);
    note(line, row.shift_id, 'Planned stop cancelled', bookingText(shape(row)), actor); onChange(line);
  }
  // Every second: bookings that just ended. "Not taken" when the line spent (nearly) all of it outside a planned state.
  function sweep() {
    const t = now();
    for (const row of db.prepare('SELECT * FROM planned_stops WHERE outcome IS NULL AND cancelled_at IS NULL AND to_at<=?').all(t)) {
      const gap = workspaceFor(row.line)?.bookingGapMs?.(row.from_at, row.to_at);
      const outcome = Number.isFinite(gap) && gap >= row.to_at - row.from_at - 60000 ? 'not taken' : 'taken';
      db.prepare('UPDATE planned_stops SET outcome=? WHERE id=?').run(outcome, row.id);
      if (outcome === 'not taken') note(row.line, row.shift_id, 'Booked planned stop not taken', bookingText(shape(row)), 'Planned stop check');
      onChange(row.line);
    }
  }
  // The same people who can send the shift form.
  const allowed = req => canBook(req.user);
  return {
    list, add, cancel, sweep,
    routes: {
      list(req, res) { const shift = req.workspace?.snapshot().shift; res.json({ max: maxBookings, reasons: bookingReasons, bookings: shift ? list(req.line, shift.id) : [] }); },
      add(req, res) { if (!allowed(req)) return res.status(403).json({ error: 'This account is read-only.' }); try { res.json(add(req.line, req.body, req.user.name)); } catch (error) { res.status(400).json({ error: error.message }); } },
      cancel(req, res) { if (!allowed(req)) return res.status(403).json({ error: 'This account is read-only.' }); try { cancel(req.line, req.params.id, req.user.name); res.json({ ok: true }); } catch (error) { res.status(400).json({ error: error.message }); } }
    }
  };
}
