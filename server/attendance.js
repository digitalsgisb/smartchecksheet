const clean = value => String(value || '').trim().toUpperCase();

function sourceError(code) { return Object.assign(new Error(code), { attendanceCode: code }); }

// Only fixed codes leave the source layer. Never log response bodies, URLs or tokens.
export function attendanceFailure(error) {
  const known = ['ATTENDANCE_AUTH_FAILED', 'ATTENDANCE_HTTP_ERROR', 'ATTENDANCE_NOT_JSON', 'ATTENDANCE_SCOPE_INVALID'];
  if (known.includes(error?.attendanceCode)) return error.attendanceCode;
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return 'ATTENDANCE_TIMEOUT';
  if (error instanceof TypeError && error.message === 'fetch failed') return 'ATTENDANCE_CONNECTION_FAILED';
  return 'ATTENDANCE_RESPONSE_FAILED';
}

export function attendanceConfig(env = process.env) {
  const groups = JSON.parse(env.ATTENDANCE_GROUPS || '[]');
  if (Array.isArray(groups) && groups.some(g => !Array.isArray(g.accountLines) || !g.accountLines.length || g.accountLines.some(l => typeof l !== 'string' || !l.trim()))) throw new Error('Every attendance group requires non-empty accountLines for account-based access.');
  if (!Array.isArray(groups) || groups.some(g => !g.id || !g.label || (g.section ? g.section !== 'ROLL MAKING' || g.lines !== undefined : !Array.isArray(g.lines) || !g.lines.length || g.lines.some(l => typeof l !== 'string' || !l.trim())) || (g.assignment && !['fc1','fc2','fc3'].includes(g.assignment))) || new Set(groups.map(g => g.id)).size !== groups.length) {
    throw new Error('ATTENDANCE_GROUPS must contain unique id, label and either non-empty lines or section ROLL MAKING.');
  }
  const base = env.ATTENDANCE_API_URL?.trim();
  let url;
  if (base) {
    url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('ATTENDANCE_API_URL must be a server origin, for example http://127.0.0.1:8765.');
  }
  return { url: url?.origin, token: env.ATTENDANCE_TOKEN?.trim(), groups };
}

export const attendanceSection = e => clean(e.production_section) || (clean(e.line) === 'ROLL MAKING' ? 'ROLL MAKING' : 'CONVERSION');
// Attendance keeps the job title in `position` (from the source Job Type, e.g. "SPR, PROD" or "SR. SPR, PROD").
// Supervisors (SPR / SPV / Supervisor, senior included) are planned on their own, not under a line. Leaders are not supervisors.
export const isSupervisor = e => [e?.position, e?.job_type].some(title => /SUPERVISOR|\bSPV\b|\bSPR\b/.test(clean(title)));
export function summarizeAttendance(employees, group, updatedAt) {
  if (!Array.isArray(employees)) throw new Error('Invalid employee response');
  const lines = new Set((group.lines || []).map(clean));
  const section = attendanceSection;
  const selected = employees.filter(e => e.active && clean(e.department) === 'PRODUCTION' && (!group.productionGroup || clean(e.base) === clean(group.productionGroup.site) && section(e) === clean(group.productionGroup.division)) && (group.section ? section(e) === group.section : lines.has(clean(e.line)) && (lines.has('ROLL MAKING') || section(e) !== 'ROLL MAKING')) && (!group.assignment || e.checksheet_group === group.assignment));
  if (selected.some(e => !['IN', 'OUT'].includes(e.status))) throw new Error('Invalid employee status');
  const people = selected.map(e => ({ id: e.id, name: e.nickname || e.name, team: e.team || '', line: e.line, position: e.position || '', supervisor: isSupervisor(e),
    productionGroup: group.productionGroup || null,
    checksheetShift: e.checksheet_shift && ['active', 'grace', 'finished'].includes(e.checksheet_shift.state) ? { state: e.checksheet_shift.state, line: e.checksheet_shift.line, overtime: e.checksheet_shift.overtime, endAt: e.checksheet_shift.endAt, greyAt: e.checksheet_shift.greyAt } : null,
    schedule: hhmm(e.effective_schedule?.start) && hhmm(e.effective_schedule?.end) ? { name: String(e.effective_schedule.name || '').slice(0, 80), start: e.effective_schedule.start, end: e.effective_schedule.end } : null,
    status: e.status, clockedInAt: e.session?.time_in || null,
    photoUrl: /^\/uploads\/[a-f0-9]+\.jpg$/.test(e.photo_url || '')
      ? `/api/attendance/photos/${encodeURIComponent(e.id)}?group=${encodeURIComponent(group.id)}`
      : safeExternalPhoto(e.photo_url) }));
  people.sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  return { group: { id: group.id, label: group.label }, updatedAt, total: people.length,
    in: people.filter(e => e.status === 'IN').length, out: people.filter(e => e.status === 'OUT').length,
    employees: people };
}

const hhmm = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
// Planned rotation hours, the same as Smart Attendance's board: (start, end) per shift and OT; night ends the next day.
// When the rotation has no OT plan yet, the team is expected for the widest of the two (OT or not).
const rotationHours = { Day: { true: ['08:00', '20:00'], false: ['08:00', '16:15'], null: ['08:00', '20:00'] }, Night: { true: ['20:00', '08:00'], false: ['16:15', '00:30'], null: ['16:15', '08:00'] } };
const EARLY = 30 * 60000, GRACE = 30 * 60000;
// Is this person expected at work now? 'on' from 30 min before start to 30 min after end, 'off' otherwise,
// 'unknown' when neither the Checksheet rotation nor Smart Attendance gives their hours.
// Order: a confirmed Checksheet shift naming them, the division's Day/Night rotation for their team, then their Attendance schedule.
export function dutyNow(person, rotation, now = Date.now()) {
  if (['active', 'grace'].includes(person.checksheetShift?.state)) return { duty: 'on', hours: null };
  let name, start, end;
  if (rotation && [rotation.dayTeam, rotation.nightTeam].includes(person.team)) {
    const shift = person.team === rotation.dayTeam ? 'Day' : 'Night', ot = rotation[shift === 'Day' ? 'dayOt' : 'nightOt'];
    [start, end] = rotationHours[shift][ot === null || ot === undefined ? null : ot]; name = `${shift} shift`;
  } else if (person.schedule) ({ name, start, end } = person.schedule);
  else return { duty: 'unknown', hours: null };
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const on = [-1, 0, 1].some(offset => {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
    const begin = Date.parse(`${day}T${start}:00+08:00`); let finish = Date.parse(`${day}T${end}:00+08:00`);
    if (finish <= begin) finish += 86400000;
    return begin - EARLY <= now && now < finish + GRACE;
  });
  return { duty: on ? 'on' : 'off', hours: `${name || "Hours"} ${start}–${end}` };
}
export function countAttendance(summary) {
  const out = summary.employees.filter(e => e.status !== 'IN');
  return Object.assign(summary, { absent: out.filter(e => e.duty !== 'off').length, offShift: out.filter(e => e.duty === 'off').length });
}

function safeExternalPhoto(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}

export function createAttendanceSource(config, fetcher = fetch) {
  let cached = null, pending = null;
  async function employees() {
    if (cached && Date.now() - cached.time < 5000) return cached;
    if (!pending) pending = (async () => {
      const response = await fetcher(`${config.url}/api/employees`, { headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store' });
      if (!response.ok) throw sourceError([401, 403].includes(response.status) ? 'ATTENDANCE_AUTH_FAILED' : 'ATTENDANCE_HTTP_ERROR');
      let data;
      try { data = await response.json(); }
      catch (error) {
        if (['TimeoutError', 'AbortError'].includes(error.name)) throw error;
        throw sourceError('ATTENDANCE_NOT_JSON');
      }
      // Refuse an administrator or kiosk credential: this connection must be read-only.
      if (data?.connection_scope !== 'integration' || !Array.isArray(data.employees)) throw sourceError('ATTENDANCE_SCOPE_INVALID');
      cached = { time: Date.now(), updatedAt: new Date().toISOString(), employees: data.employees };
      return cached;
    })().finally(() => { pending = null; });
    return pending;
  }
  employees.invalidate = () => { cached = null; };
  return employees;
}

// Developers and management see every attendance group; executives every group on their (production-group)
// lines; everyone else only the group of the line they are working on.
export const seesAllAttendance = user => ['developer', 'management', 'executive'].includes(user?.role);
export function attendanceGroupsFor(groups, user, line) {
  if (['developer', 'management'].includes(user.role)) return groups;
  const lines = (user.role === 'executive' || !line ? user.lines : [line]).filter(l => user.lines.includes(l));
  return groups.filter(g => g.accountLines?.some(l => lines.includes(l)));
}
function mergeAttendance(summaries, group) {
  if (summaries.length === 1) { for (const person of summaries[0].employees) person.attendanceGroup = summaries[0].group.label; return summaries[0]; }
  const people = new Map();
  for (const summary of summaries) for (const person of summary.employees) if (!people.has(String(person.id))) people.set(String(person.id), { ...person, attendanceGroup: summary.group.label });
  const employees = [...people.values()].sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  return { group, updatedAt: summaries[0].updatedAt, total: employees.length, in: employees.filter(e => e.status === 'IN').length, out: employees.filter(e => e.status === 'OUT').length, employees };
}

export function createAttendanceBridge(config, fetcher = fetch) {
  const employees = createAttendanceSource(config, fetcher);
  return async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    if (!req.user.lines?.length) return res.status(403).json({ error: 'No line access is assigned to your account.' });
    if (!config.url || !config.token || !config.groups.length) return res.status(503).json({ error: 'Attendance is not connected yet. Ask your administrator to configure the connection and employee groups.', configured: false, groups: [] });
    const allowed = attendanceGroupsFor(config.groups, req.user, req.line);
    const wide = seesAllAttendance(req.user) && allowed.length > 1;
    const groups = [...(wide ? [{ id: 'all', label: 'All lines' }] : []), ...allowed.map(({ id, label }) => ({ id, label }))];
    // Without a choice, show the group of the line picked in the sidebar; "All lines" only when no group covers it.
    const requested = req.query.group || allowed.find(g => g.accountLines?.includes(req.line))?.id || groups[0]?.id;
    // "All lines" is a list view only; portraits are always fetched through the person's own group.
    const selected = requested === 'all' && wide && req.params?.employeeId === undefined ? allowed : allowed.filter(g => g.id === requested);
    const group = selected[0];
    if (!group) return res.status(403).json({ error: 'Your account does not have access to this attendance group.' });
    try {
      const data = await employees();
      const summary = mergeAttendance(selected.map(g => summarizeAttendance(data.employees, { ...g, productionGroup: config.productionGroup?.(g) || g.productionGroup }, data.updatedAt)), selected.length > 1 ? { id: 'all', label: 'All lines' } : null);
      if (req.line) for (const person of summary.employees) {
        if (person.photoUrl?.startsWith('/api/attendance/photos/')) person.photoUrl += `&line=${encodeURIComponent(req.line)}`;
      }
      if (req.params?.employeeId !== undefined) {
        const person = summary.employees.find(e => String(e.id) === req.params.employeeId);
        const employee = data.employees.find(e => String(e.id) === req.params.employeeId);
        if (!person || !/^\/uploads\/[a-f0-9]+\.jpg$/.test(employee?.photo_url || '')) return res.status(404).json({ error: 'Photo not available.' });
        const photo = await fetcher(`${config.url}${employee.photo_url}`, { headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store' });
        if (!photo.ok || photo.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') throw new Error('Photo unavailable');
        // Uploaded Attendance portraits are at most 600 x 600. Bound the response too.
        const chunks = []; let size = 0;
        for await (const chunk of photo.body) {
          size += chunk.length;
          if (size > 5_000_000) { throw new Error('Photo too large'); }
          chunks.push(chunk);
        }
        return res.type('image/jpeg').send(Buffer.concat(chunks));
      }
      const now = Date.now();
      for (const person of summary.employees) Object.assign(person, dutyNow(person, config.rotation?.(person.productionGroup?.id) || null, now));
      countAttendance(summary);
      config.decorate?.(summary, req);
      return res.json({ configured: true, groups, ...summary });
    } catch (error) {
      // Never pass upstream response bodies, URLs or tokens to a tablet.
      const code = attendanceFailure(error);
      console.warn(`[attendance] ${code}`);
      return res.status(502).json({ error: `Attendance is unavailable (${code}). Ask your administrator to run the Attendance connection diagnostic.`, code, configured: true, groups });
    }
  };
}
