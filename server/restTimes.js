// Rest times per line (Settings → Rest times). A line without a saved table uses the defaults in shared/restSchedule.js.
// An edit applies at once, also to the running shift (the line's workspace re-sends the windows to its Pi), and is
// written to Shift History. Rests the running shift has already started keep their times and count: see restWindowsFor below.
import { cleanRestTable, defaultRests, restEditRoles, restViewRoles, restKinds, restLabel, restWindows } from '../shared/restSchedule.js';

export function createRestTimes({ db, lines, history = null, onChange = () => {}, currentShift = () => null, now = () => Date.now() }) {
  db.exec('CREATE TABLE IF NOT EXISTS rest_times (line TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)');
  // Rests the running shift had already started when the times were edited (kept in the database, so a restart keeps them).
  db.exec('CREATE TABLE IF NOT EXISTS rest_times_taken (line TEXT PRIMARY KEY, shift_id TEXT NOT NULL, windows TEXT NOT NULL)');
  const taken = line => { const r = db.prepare('SELECT shift_id AS shiftId, windows FROM rest_times_taken WHERE line=?').get(line); try { return r && { shiftId: r.shiftId, windows: JSON.parse(r.windows) }; } catch { return null; } };
  function row(line) { return db.prepare('SELECT value, updated_at AS updatedAt, updated_by AS updatedBy FROM rest_times WHERE line=?').get(line); }
  function table(line) { const saved = row(line); if (saved) try { return cleanRestTable(JSON.parse(saved.value)); } catch { /* fall back to defaults */ } return defaultRests(line); }
  // Windows of a shift on this line. After an edit during the shift, the rests it had already started (finished or still
  // running) stay as they were and stand for the first rests of the new times: moving the 19:00 rest to 20:00 during the
  // 19:00 rest gives one rest, not two (SDY1/SDY2 rested twice on 7 Dec 2026). Only new rests after the last one taken are added.
  function restWindowsFor(line, shift) {
    const windows = restWindows(shift, table(line)), held = taken(line);
    if (!held || !shift?.id || held.shiftId !== shift.id || !held.windows.length) return windows;
    const lastEnd = Math.max(...held.windows.map(w => w.to));
    return [...held.windows, ...windows.slice(held.windows.length).filter(w => w.from >= lastEnd)].sort((a, b) => a.from - b.from);
  }
  const kinds = (t, prefix = '') => restKinds.map(k => `${prefix}${k.label}: ${t[k.key].length ? t[k.key].map(restLabel).join(', ') : 'none'}`).join(' · ');
  const describe = t => `${kinds(t)} · ${t.friday ? kinds(t.friday, 'Friday ') : 'Friday: same as other days'}`;
  function save(targets, input, actor) {
    const clean = cleanRestTable(input), at = new Date(now()).toISOString();
    for (const line of targets) {
      const shift = currentShift(line);
      if (shift?.status === 'active' && shift.id) { const started = restWindowsFor(line, shift).filter(w => w.from <= now()); db.prepare('INSERT INTO rest_times_taken VALUES(?,?,?) ON CONFLICT(line) DO UPDATE SET shift_id=excluded.shift_id, windows=excluded.windows').run(line, shift.id, JSON.stringify(started)); }
      db.prepare('INSERT INTO rest_times VALUES(?,?,?,?) ON CONFLICT(line) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by').run(line, JSON.stringify(clean), at, actor);
      try { history?.log(line, { shiftId: shift?.status === 'active' ? shift.id : null, title: 'Rest times changed', detail: describe(clean), actor }); } catch (error) { console.error('Shift history:', error.message); }
      onChange(line);
    }
    return clean;
  }
  const allowed = req => restViewRoles.includes(req.user?.role), canEdit = req => restEditRoles.includes(req.user?.role);
  const userLines = req => lines().filter(line => req.user.role === 'developer' || req.user.role === 'management' || (req.user.lines || []).includes(line));
  return {
    table, restWindowsFor, save,
    routes: {
      list(req, res) {
        if (!allowed(req)) return res.status(403).json({ error: 'Rest times are for executives and managers.' });
        res.json({ kinds: restKinds, canEdit: canEdit(req), lines: userLines(req).map(line => { const saved = row(line); return { line, table: table(line), defaults: defaultRests(line), custom: !!saved, updatedAt: saved?.updatedAt || null, updatedBy: saved?.updatedBy || null }; }) });
      },
      save(req, res) {
        if (!canEdit(req)) return res.status(403).json({ error: 'Rest times are locked. Ask a developer to change them.' });
        const own = new Set(userLines(req)), targets = Array.isArray(req.body?.lines) ? [...new Set(req.body.lines)] : [];
        if (!targets.length || targets.some(line => !own.has(line))) return res.status(400).json({ error: 'Choose your own lines.' });
        try { res.json({ table: save(targets, req.body?.table, req.user.name) }); } catch (error) { res.status(400).json({ error: error.message }); }
      }
    }
  };
}
