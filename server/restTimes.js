// Rest times per line (Settings → Rest times). A line without a saved table uses the defaults in shared/restSchedule.js.
// An edit applies at once, also to the running shift (the line's workspace re-sends the windows to its Pi), and is
// written to Shift History. A rest already under way keeps its end time: see restWindowsFor below.
import { cleanRestTable, defaultRests, restEditRoles, restViewRoles, restKinds, restLabel, restWindows, restAt } from '../shared/restSchedule.js';

export function createRestTimes({ db, lines, history = null, onChange = () => {}, currentShift = () => null, now = () => Date.now() }) {
  db.exec('CREATE TABLE IF NOT EXISTS rest_times (line TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)');
  // The windows each line's running shift had before an edit, so a rest in progress is not cut short or stretched.
  const frozen = new Map();
  function row(line) { return db.prepare('SELECT value, updated_at AS updatedAt, updated_by AS updatedBy FROM rest_times WHERE line=?').get(line); }
  function table(line) { const saved = row(line); if (saved) try { return cleanRestTable(JSON.parse(saved.value)); } catch { /* fall back to defaults */ } return defaultRests(line); }
  // Windows of a shift on this line. While a rest is running, that one rest keeps the times it started with.
  function restWindowsFor(line, shift) {
    const windows = restWindows(shift, table(line)), held = frozen.get(line), t = now();
    if (!held || held.shiftId !== shift?.id || !(held.window.to > t)) { frozen.delete(line); return windows; }
    return [...windows.filter(w => w.to <= held.window.from || w.from >= held.window.to), held.window].sort((a, b) => a.from - b.from);
  }
  const kinds = (t, prefix = '') => restKinds.map(k => `${prefix}${k.label}: ${t[k.key].length ? t[k.key].map(restLabel).join(', ') : 'none'}`).join(' · ');
  const describe = t => `${kinds(t)} · ${t.friday ? kinds(t.friday, 'Friday ') : 'Friday: same as other days'}`;
  function save(targets, input, actor) {
    const clean = cleanRestTable(input), at = new Date(now()).toISOString();
    for (const line of targets) {
      const shift = currentShift(line);
      if (shift?.status === 'active') { const running = restAt(restWindowsFor(line, shift), now()); if (running) frozen.set(line, { shiftId: shift.id, window: running }); }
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
