// Morning market comments: executives and managers pin a comment anywhere on a shift's production log page and talk it
// over in a thread (replies, resolve). A pin is anchored to the graph (time + pieces, so it follows the data) or to a block
// of the page (block id + share of its width and height, so it survives a different screen). @name only tags; nobody is notified.
import { randomUUID } from 'node:crypto';

export const commentRoles = ['management', 'executive', 'developer'];
const keepMs = 365 * 86400000, maxBody = 1000;
const shiftPattern = /^[\w.:-]{1,80}$/, blockPattern = /^[a-z0-9-]{1,40}$/;
// A share of a block's width or height; a click just outside the edge is kept on the edge.
const share = v => v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Math.min(1, Math.max(0, Number(v))) * 10000) / 10000 : null;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function cleanAnchor(a) {
  if (a?.kind === 'chart') { const t = Number(a.t), v = Number(a.v); if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(v)) throw fail('Choose a point on the graph.'); return { kind: 'chart', t: Math.round(t), v: Math.round(v * 100) / 100 }; }
  if (a?.kind === 'block') { const x = share(a.x), y = share(a.y); if (!blockPattern.test(String(a.block || '')) || x == null || y == null) throw fail('Choose a place on the page.'); return { kind: 'block', block: String(a.block), x, y }; }
  throw fail('Choose a place on the page.');
}
const cleanBody = text => { const body = String(text ?? '').trim(); if (!body) throw fail('Write a comment first.'); if (body.length > maxBody) throw fail(`Keep a comment under ${maxBody} characters.`); return body; };

export function createLogComments({ db, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS log_comments (id TEXT PRIMARY KEY, line TEXT NOT NULL, shift_id TEXT NOT NULL, parent_id TEXT, anchor TEXT, body TEXT NOT NULL, author TEXT NOT NULL, author_id TEXT NOT NULL, created_at INTEGER NOT NULL, edited_at INTEGER, resolved_at INTEGER, resolved_by TEXT);
    CREATE INDEX IF NOT EXISTS log_comments_shift ON log_comments(line, shift_id, created_at);
    CREATE INDEX IF NOT EXISTS log_comments_parent ON log_comments(parent_id);`);
  const row = r => ({ id: r.id, body: r.body, author: r.author, authorId: r.author_id, createdAt: r.created_at, editedAt: r.edited_at });
  const get = id => db.prepare('SELECT * FROM log_comments WHERE id=?').get(String(id));
  const own = (line, id) => { const r = get(id); if (!r || r.line !== line) throw fail('Comment not found for this line.', 404); return r; };
  function list(line, shiftId) {
    const rows = db.prepare('SELECT * FROM log_comments WHERE line=? AND shift_id=? ORDER BY created_at, rowid').all(line, String(shiftId));
    return rows.filter(r => !r.parent_id).map(r => ({ ...row(r), anchor: JSON.parse(r.anchor), resolvedAt: r.resolved_at, resolvedBy: r.resolved_by, replies: rows.filter(x => x.parent_id === r.id).map(row) }));
  }
  // Open threads per shift, for the small count on each shift card.
  function counts(line, shiftIds) {
    const ids = shiftIds.filter(id => shiftPattern.test(id)).slice(0, 20); if (!ids.length) return {};
    const out = Object.fromEntries(ids.map(id => [id, 0]));
    for (const r of db.prepare(`SELECT shift_id, COUNT(*) AS n FROM log_comments WHERE line=? AND parent_id IS NULL AND resolved_at IS NULL AND shift_id IN (${ids.map(() => '?').join(',')}) GROUP BY shift_id`).all(line, ...ids)) out[r.shift_id] = r.n;
    return out;
  }
  function add(line, shiftId, anchor, body, user) {
    if (!shiftPattern.test(String(shiftId || ''))) throw fail('Choose a shift first.');
    const id = randomUUID();
    db.prepare('INSERT INTO log_comments(id,line,shift_id,parent_id,anchor,body,author,author_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, line, String(shiftId), null, JSON.stringify(cleanAnchor(anchor)), cleanBody(body), user.name, String(user.id), now());
    return id;
  }
  function reply(line, threadId, body, user) {
    const root = own(line, threadId); if (root.parent_id) throw fail('Reply to the thread, not to a reply.');
    const id = randomUUID();
    db.prepare('INSERT INTO log_comments(id,line,shift_id,parent_id,anchor,body,author,author_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, line, root.shift_id, root.id, null, cleanBody(body), user.name, String(user.id), now());
    // A reply reopens a resolved thread: someone is still talking about it.
    db.prepare('UPDATE log_comments SET resolved_at=NULL, resolved_by=NULL WHERE id=?').run(root.id);
    return id;
  }
  // Only the author edits their words; the author or a developer deletes (a thread goes with its replies).
  function edit(line, id, body, user) { const r = own(line, id); if (r.author_id !== String(user.id)) throw fail('Only the person who wrote it can edit it.', 403); db.prepare('UPDATE log_comments SET body=?, edited_at=? WHERE id=?').run(cleanBody(body), now(), r.id); }
  function remove(line, id, user) { const r = own(line, id); if (r.author_id !== String(user.id) && user.role !== 'developer') throw fail('Only the person who wrote it can delete it.', 403); db.prepare('DELETE FROM log_comments WHERE id=? OR parent_id=?').run(r.id, r.id); }
  function resolve(line, id, resolved, user) { const r = own(line, id); if (r.parent_id) throw fail('Resolve the thread, not a reply.'); db.prepare('UPDATE log_comments SET resolved_at=?, resolved_by=? WHERE id=?').run(resolved ? now() : null, resolved ? user.name : null, r.id); }
  // Kept a year, like the production log: a thread goes with its replies, by the thread's date.
  const purge = () => { const old = 'SELECT id FROM log_comments WHERE parent_id IS NULL AND created_at<?', before = now() - keepMs; db.prepare(`DELETE FROM log_comments WHERE parent_id IN (${old}) OR id IN (${old})`).run(before, before); };
  const deny = (req, res) => { if (commentRoles.includes(req.user?.role)) return false; res.status(403).json({ error: 'Comments are for executives and managers.' }); return true; };
  const handle = fn => (req, res) => { if (deny(req, res)) return; try { fn(req, res); } catch (error) { res.status(error.status || 400).json({ error: error.message }); } };
  // people(): names that can be tagged with @ (management, executive and developer accounts).
  function routes(people = () => []) {
    const shiftOf = req => String(req.query.shift || req.body?.shift || '');
    return {
      list: handle((req, res) => res.json({ shift: shiftOf(req), threads: list(req.line, shiftOf(req)) })),
      counts: handle((req, res) => res.json(counts(req.line, String(req.query.shifts || '').split(',').filter(Boolean)))),
      people: handle((req, res) => res.json({ people: people() })),
      add: handle((req, res) => { const id = add(req.line, shiftOf(req), req.body?.anchor, req.body?.body, req.user); res.status(201).json({ id, threads: list(req.line, shiftOf(req)) }); }),
      reply: handle((req, res) => { reply(req.line, req.params.id, req.body?.body, req.user); res.json({ threads: list(req.line, get(req.params.id).shift_id) }); }),
      edit: handle((req, res) => { edit(req.line, req.params.id, req.body?.body, req.user); res.json({ threads: list(req.line, get(req.params.id).shift_id) }); }),
      resolve: handle((req, res) => { resolve(req.line, req.params.id, req.body?.resolved !== false, req.user); res.json({ threads: list(req.line, get(req.params.id).shift_id) }); }),
      remove: handle((req, res) => { const shift = own(req.line, req.params.id).shift_id; remove(req.line, req.params.id, req.user); res.json({ threads: list(req.line, shift) }); })
    };
  }
  return { list, counts, add, reply, edit, remove, resolve, purge, routes };
}
