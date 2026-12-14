import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.js';
import { createLogComments, cleanAnchor } from '../server/logComments.js';
import { createHenkatenLog } from '../server/henkatenLog.js';
import { createManualWorkspace } from '../server/manualWorkspace.js';
import { fourMAt, fourMEvents, eventsNear } from '../shared/fourMAt.js';

const exec = { id: 'u1', name: 'Aina Exec', role: 'executive' }, manager = { id: 'u2', name: 'Badrul Manager', role: 'management' }, dev = { id: 'u3', name: 'Dev', role: 'developer' };
const shift = '20261214-Day-MF', at = hm => Date.parse(`2026-12-14T${hm}+08:00`);
function setup() { let clock = at('09:00:00'); const db = openStore(':memory:'); return { db, comments: createLogComments({ db, now: () => clock }), tick: ms => { clock += ms; } }; }

test('a comment pinned on the graph keeps its time and pieces; one pinned on a block keeps its place inside it', () => {
  const { comments } = setup();
  comments.add('ABB7', shift, { kind: 'chart', t: at('10:42:00') + 0.4, v: 123.456 }, '  Why the drop here? @Badrul Manager ', exec);
  comments.add('ABB7', shift, { kind: 'block', block: 'stats', x: 0.25, y: 1.2 }, 'Plan looks wrong', manager);
  const [chart, block] = comments.list('ABB7', shift);
  assert.deepEqual(chart.anchor, { kind: 'chart', t: at('10:42:00'), v: 123.46 });
  assert.equal(chart.body, 'Why the drop here? @Badrul Manager');
  assert.deepEqual([chart.author, chart.authorId], ['Aina Exec', 'u1']);
  assert.deepEqual(block.anchor, { kind: 'block', block: 'stats', x: 0.25, y: 1 }, 'a block place stays inside the block');
  assert.equal(comments.list('ABB2', shift).length, 0, 'each line sees only its own comments');
});

test('a pin must be on the graph or on a named block, and a comment cannot be empty', () => {
  const { comments } = setup();
  assert.throws(() => cleanAnchor({ kind: 'chart', t: 'x', v: 1 }), /point on the graph/);
  assert.throws(() => cleanAnchor({ kind: 'block', block: '<script>', x: 0, y: 0 }), /place on the page/);
  assert.throws(() => cleanAnchor({ kind: 'screen', x: 10, y: 10 }), /place on the page/);
  assert.throws(() => comments.add('ABB7', shift, { kind: 'block', block: 'page', x: 0, y: 0 }, '   ', exec), /Write a comment/);
  assert.throws(() => comments.add('ABB7', shift, { kind: 'block', block: 'page', x: 0, y: 0 }, 'x'.repeat(1001), exec), /under 1000/);
  assert.throws(() => comments.add('ABB7', '', { kind: 'block', block: 'page', x: 0, y: 0 }, 'hi', exec), /Choose a shift/);
});

test('replies, resolve and reopen; a reply on a resolved thread reopens it', () => {
  const { comments, tick } = setup();
  const id = comments.add('ABB7', shift, { kind: 'block', block: 'page', x: 0.5, y: 0.1 }, 'Check the 10:00 stop', exec);
  tick(60000); comments.reply('ABB7', id, 'Belt changed, see 4M', manager);
  comments.resolve('ABB7', id, true, manager);
  let [thread] = comments.list('ABB7', shift);
  assert.equal(thread.replies.length, 1); assert.equal(thread.replies[0].author, 'Badrul Manager'); assert.equal(thread.resolvedBy, 'Badrul Manager'); assert.ok(thread.resolvedAt);
  assert.deepEqual(comments.counts('ABB7', [shift, '20261214-Night-MF']), { [shift]: 0, '20261214-Night-MF': 0 }, 'resolved threads are not counted');
  comments.reply('ABB7', id, 'Still slow after lunch', exec);
  [thread] = comments.list('ABB7', shift);
  assert.equal(thread.resolvedAt, null);
  assert.deepEqual(comments.counts('ABB7', [shift]), { [shift]: 1 });
  assert.throws(() => comments.reply('ABB7', thread.replies[0].id, 'nested', exec), /Reply to the thread/);
});

test('only the author edits; the author or a developer deletes, and a thread goes with its replies', () => {
  const { comments } = setup();
  const id = comments.add('ABB7', shift, { kind: 'block', block: 'page', x: 0, y: 0 }, 'First', exec);
  comments.reply('ABB7', id, 'Answer', manager);
  assert.throws(() => comments.edit('ABB7', id, 'Changed', manager), /Only the person who wrote it/);
  comments.edit('ABB7', id, 'First, edited', exec);
  assert.equal(comments.list('ABB7', shift)[0].body, 'First, edited'); assert.ok(comments.list('ABB7', shift)[0].editedAt);
  assert.throws(() => comments.remove('ABB7', id, manager), /Only the person who wrote it/);
  assert.throws(() => comments.remove('ABB2', id, exec), /not found for this line/);
  comments.remove('ABB7', id, dev);
  assert.equal(comments.list('ABB7', shift).length, 0);
});

test('comments are kept a year, by the date of the thread', () => {
  const { db, comments, tick } = setup();
  const id = comments.add('ABB7', shift, { kind: 'block', block: 'page', x: 0, y: 0 }, 'Old', exec);
  comments.reply('ABB7', id, 'Reply', exec);
  tick(364 * 86400000); comments.purge(); assert.equal(comments.list('ABB7', shift).length, 1);
  tick(2 * 86400000); comments.purge(); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM log_comments').get().n, 0);
});

test('comment routes are for management, executive and developer accounts only', () => {
  const { comments } = setup(), routes = comments.routes(() => ['Aina Exec']);
  const call = (handler, user, extra = {}) => { const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; handler({ user, line: 'ABB7', query: { shift }, body: {}, params: {}, ...extra }, res); return res; };
  assert.equal(call(routes.list, { id: 'o', name: 'Op', role: 'operator' }).code, 403);
  assert.equal(call(routes.people, { id: 'd', name: 'TV', role: 'display' }).code, 403);
  const made = call(routes.add, manager, { body: { shift, anchor: { kind: 'block', block: 'hours', x: 0.1, y: 0.2 }, body: 'Hello' } });
  assert.equal(made.code, 201); assert.equal(made.body.threads.length, 1);
  assert.equal(call(routes.add, exec, { body: { shift, anchor: { kind: 'nope' }, body: 'Hello' } }).code, 400);
  assert.deepEqual(call(routes.people, exec).body, { people: ['Aina Exec'] });
});

test('4M at a time: NG while a problem is open, OK after a check, void entries never count', () => {
  const entries = [
    { id: 'a', category: 'machine', issue: 'Belt slipping', actor: 'Leader', status: 'resolved', createdAt: '2026-12-14T02:10:00Z', resolvedAt: '2026-12-14T03:00:00Z', resolvedBy: 'Tech', action: 'Belt replaced' },
    { id: 'b', category: 'man', issue: 'Typed wrong', actor: 'Leader', status: 'void', createdAt: '2026-12-14T02:05:00Z' },
    { id: 'c', category: 'material', issue: 'Wrong slab', actor: 'QC', status: 'pending', createdAt: '2026-12-14T04:00:00Z' }
  ];
  const checks = [{ category: 'man', at: '2026-12-14T00:30:00Z', actor: 'Leader', action: 'Manpower confirmed' }, { category: 'machine', at: '2026-12-14T03:00:00Z', actor: 'Tech', action: 'Belt replaced' }];
  const before = fourMAt(entries, checks, Date.parse('2026-12-14T02:30:00Z'));
  assert.equal(before.machine.status, 'NG'); assert.equal(before.machine.open[0].issue, 'Belt slipping'); assert.equal(before.machine.since, Date.parse('2026-12-14T02:10:00Z'));
  assert.equal(before.man.status, 'OK', 'the void entry is ignored; the morning check stands');
  assert.equal(before.material.status, 'NONE'); assert.equal(before.method.status, 'NONE');
  const after = fourMAt(entries, checks, Date.parse('2026-12-14T04:30:00Z'));
  assert.deepEqual([after.machine.status, after.material.status], ['OK', 'NG']);
  const events = fourMEvents(entries, checks);
  assert.deepEqual(events.map(e => [e.kind, e.category]), [['checked', 'man'], ['raised', 'machine'], ['resolved', 'machine'], ['raised', 'material']], 'a check at the same moment as a resolve is listed once');
  assert.deepEqual(eventsNear(events, Date.parse('2026-12-14T02:30:00Z')).map(e => e.kind), ['raised', 'resolved']);
});

test('an OK on the 4M board is kept with its time, so the production log can show it later', () => {
  const db = openStore(':memory:'), log = createHenkatenLog({ db }), workspace = createManualWorkspace({ db, line: 'LM', henkaten: log });
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(hour < 8 ? Date.now() - 86400000 : Date.now()));
  workspace.action('shift', { date, shift: hour >= 8 && hour < 20 ? 'Day' : 'Night', overtime: true, supervisor: 'S', leader: 'L', forming: ['A'], waterjet: ['B'], assembly: ['C'], quality: 'Q' }, 'Leader A');
  workspace.action('henkaten', { category: 'method', status: 'OK', action: 'SOP followed' }, 'Leader A');
  const id = workspace.snapshot().shift.id, checks = log.checksForShift('LM', id);
  assert.equal(checks.length, 1);
  assert.deepEqual([checks[0].category, checks[0].actor, checks[0].action], ['method', 'Leader A', 'SOP followed']);
  assert.equal(workspace.snapshot().henkaten.method.checkedBy, 'Leader A');
  assert.equal(fourMAt(log.forShift('LM', id), checks, Date.now() + 1000).method.status, 'OK');
});
