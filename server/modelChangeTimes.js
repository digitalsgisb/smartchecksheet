// Model change time per line (Settings → Rest times, below the rests). A line without a saved time keeps the plant
// standard in shared/downtimeCodes.js (Sendayan 15 min, Port Klang 30 min). The next Model Change timer started on the
// line counts down from it; a timer already running keeps the time it started with. Edits go to Shift History.
import { modelChangeMinutes, cleanModelChangeMinutes } from '../shared/downtimeCodes.js';
import { restEditRoles } from '../shared/restSchedule.js';

export function createModelChangeTimes({ db, lines, history = null, onChange = () => {}, currentShift = () => null, now = () => Date.now() }) {
  db.exec('CREATE TABLE IF NOT EXISTS model_change_times (line TEXT PRIMARY KEY, minutes INTEGER NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)');
  const row = line => db.prepare('SELECT minutes, updated_at AS updatedAt, updated_by AS updatedBy FROM model_change_times WHERE line=?').get(line);
  function minutesFor(line) { const saved = row(line); return saved ? Number(saved.minutes) : modelChangeMinutes(line); }
  function save(targets, input, actor) {
    const minutes = cleanModelChangeMinutes(input), at = new Date(now()).toISOString();
    for (const line of targets) {
      db.prepare('INSERT INTO model_change_times VALUES(?,?,?,?) ON CONFLICT(line) DO UPDATE SET minutes=excluded.minutes, updated_at=excluded.updated_at, updated_by=excluded.updated_by').run(line, minutes, at, actor);
      const shift = currentShift(line);
      try { history?.log(line, { shiftId: shift?.status === 'active' ? shift.id : null, title: 'Model change time changed', detail: `${minutes} min`, actor }); } catch (error) { console.error('Shift history:', error.message); }
      onChange(line);
    }
    return minutes;
  }
  const allowed = req => restEditRoles.includes(req.user?.role);
  const userLines = req => lines().filter(line => req.user.role === 'developer' || req.user.role === 'management' || (req.user.lines || []).includes(line));
  return {
    minutesFor, save,
    routes: {
      list(req, res) {
        if (!allowed(req)) return res.status(403).json({ error: 'Model change time is for executives and managers.' });
        res.json({ lines: userLines(req).map(line => { const saved = row(line); return { line, minutes: minutesFor(line), standard: modelChangeMinutes(line), custom: !!saved, updatedAt: saved?.updatedAt || null, updatedBy: saved?.updatedBy || null }; }) });
      },
      save(req, res) {
        if (!allowed(req)) return res.status(403).json({ error: 'Model change time is for executives and managers.' });
        const own = new Set(userLines(req)), targets = Array.isArray(req.body?.lines) ? [...new Set(req.body.lines)] : [];
        if (!targets.length || targets.some(line => !own.has(line))) return res.status(400).json({ error: 'Choose your own lines.' });
        try { res.json({ minutes: save(targets, req.body?.minutes, req.user.name) }); } catch (error) { res.status(400).json({ error: error.message }); }
      }
    }
  };
}
