import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.js';
import { createPush } from '../server/push.js';

const res = () => ({ code: 200, status(n) { this.code = n; return this; }, json(body) { this.body = body; return this; } });
const sub = n => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p', auth: 'a' } });
function setup(time) {
  const db = openStore(':memory:'), sent = [], clock = { now: Date.parse(time) };
  db.prepare("INSERT INTO production_line_groups VALUES('ABB2','conversion-port-klang')").run();
  const user = (id, role, group = null) => db.prepare('INSERT INTO users(id,username,name,role,lines,password,executive_group) VALUES(?,?,?,?,?,?,?)').run(id, id, id, role, '[]', 'x', group);
  user('exec', 'executive', 'conversion-port-klang'); user('other', 'executive', 'conversion-sendayan'); user('boss', 'management'); user('op', 'operator');
  const push = createPush({ db, env: {}, send: async (s, payload) => { sent.push({ endpoint: s.endpoint, ...JSON.parse(payload) }); }, now: () => clock.now });
  return { db, push, sent, clock };
}

test('only executive accounts and above can subscribe; keys are made once and kept', () => {
  const { db, push } = setup('2026-11-30T02:00:00Z');
  for (const [id, role, code] of [['exec', 'executive', 200], ['boss', 'management', 200], ['op', 'operator', 403]]) { const r = res(); push.routes.subscribe({ user: { id, role }, body: { subscription: sub(id) } }, r); assert.equal(r.code, code); }
  const bad = res(); push.routes.subscribe({ user: { id: 'exec', role: 'executive' }, body: { subscription: { endpoint: 'http://x' } } }, bad); assert.equal(bad.code, 400);
  assert.equal(createPush({ db, env: {}, send: async () => {} }).publicKey, push.publicKey);
});

test('weekly reminder: from Monday 08:00 MYT, once per week, only while the plan is due', async () => {
  const { db, push, sent, clock } = setup('2026-11-29T23:00:00Z'); // Monday 07:00 MYT
  for (const id of ['exec', 'other', 'boss']) push.routes.subscribe({ user: { id, role: id === 'boss' ? 'management' : 'executive' }, body: { subscription: sub(id) } }, res());
  assert.equal(await push.weeklyReminders(), 0);
  clock.now = Date.parse('2026-11-30T00:30:00Z'); // 08:30 MYT
  // Sendayan has no line in use but is the other executive's own division, so they are reminded too.
  assert.deepEqual(sent.splice(0).length, 0); assert.equal(await push.weeklyReminders(), 3);
  assert.equal(await push.weeklyReminders(), 0); // once per week
  // Next week, Port Klang already confirmed: only the Sendayan executive is reminded.
  clock.now = Date.parse('2026-12-07T01:00:00Z');
  db.prepare("INSERT INTO shift_rotations VALUES('conversion-port-klang','A',NULL,NULL,'exec',?)").run('2026-12-06T16:30:00Z');
  sent.length = 0; await push.weeklyReminders();
  assert.deepEqual(sent.map(m => m.endpoint), ['https://push.example/other']);
});

test('expired subscriptions are removed', async () => {
  const { db } = setup('2026-11-30T02:00:00Z');
  const push = createPush({ db, env: {}, send: async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); } });
  push.routes.subscribe({ user: { id: 'exec', role: 'executive' }, body: { subscription: sub('exec') } }, res());
  const r = res(); await push.routes.test({ user: { id: 'exec', role: 'executive' } }, r);
  assert.equal(r.body.delivered, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM push_subscriptions').get().n, 0);
});
