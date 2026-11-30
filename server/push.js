import webpush from 'web-push';
import { productionGroup } from '../shared/productionGroups.js';
import { rotationDue, weekStart } from '../shared/shiftRotationWeek.js';
import { lineGroupMap, shiftRotation } from './executive.js';

// Phone notifications (Web Push) for executive-and-above accounts: a weekly reminder to confirm the shift rotation.
// Keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, or are made once and kept in the database (never logged or sent
// anywhere but the browser's push service). Phones must open the app over HTTPS; iPhones only after Add to Home Screen.
export const pushRoles = ['executive', 'management', 'developer'];
const remindAfter = 8 * 3600000; // Monday 08:00 Malaysia time

export function createPush({ db, env = process.env, send = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options), now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_keys (id INTEGER PRIMARY KEY CHECK(id=1), public_key TEXT NOT NULL, private_key TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, subscription TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_sent (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL);`);
  let keys = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY } : null;
  if (!keys) {
    const row = db.prepare('SELECT public_key, private_key FROM push_keys WHERE id=1').get();
    keys = row ? { publicKey: row.public_key, privateKey: row.private_key } : webpush.generateVAPIDKeys();
    if (!row) db.prepare('INSERT INTO push_keys VALUES(1,?,?)').run(keys.publicKey, keys.privateKey);
  }
  const vapidDetails = { subject: env.PUSH_CONTACT || 'mailto:noreply@example.com', publicKey: keys.publicKey, privateKey: keys.privateKey };
  const allowed = user => pushRoles.includes(user?.role);

  async function deliver(userId, message) {
    let delivered = 0;
    for (const row of db.prepare('SELECT endpoint, subscription FROM push_subscriptions WHERE user_id=?').all(userId)) {
      try { await send(JSON.parse(row.subscription), JSON.stringify(message), { vapidDetails, TTL: 12 * 3600 }); delivered++; }
      catch (error) { if ([404, 410].includes(error?.statusCode)) db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(row.endpoint); }
    }
    return delivered;
  }
  // Groups this user is reminded about: an executive their own division; management and developers every division in use.
  function dueGroups(user) {
    const inUse = [...new Set(Object.values(lineGroupMap(db)))];
    const groups = user.role === 'executive' ? [user.executive_group].filter(Boolean) : inUse;
    return groups.filter(id => productionGroup(id) && rotationDue(shiftRotation(db, id), now()));
  }
  // Runs every few minutes. From Monday 08:00, each subscribed user gets at most one reminder per week, only while a plan is due.
  async function weeklyReminders() {
    const week = weekStart(now());
    if (now() < week + remindAfter) return 0;
    let sent = 0;
    const users = db.prepare('SELECT DISTINCT u.id, u.role, u.executive_group FROM push_subscriptions p JOIN users u ON u.id=p.user_id WHERE u.active IS NOT 0').all();
    for (const user of users.filter(allowed)) {
      const key = `rotation:${user.id}:${week}`;
      if (db.prepare('SELECT 1 FROM push_sent WHERE key=?').get(key)) continue;
      const due = dueGroups(user);
      if (!due.length) continue;
      db.prepare('INSERT INTO push_sent VALUES(?,?)').run(key, new Date(now()).toISOString());
      const names = due.map(id => productionGroup(id).label).join(', ');
      sent += await deliver(user.id, { title: 'Set this week’s shift plan', body: `${names}: check Day/Night teams and OT, then confirm.`, url: '/#overview', tag: 'shift-rotation' });
    }
    return sent;
  }
  const routes = {
    key: (req, res) => res.json({ publicKey: keys.publicKey, allowed: allowed(req.user) }),
    subscribe: (req, res) => {
      if (!allowed(req.user)) return res.status(403).json({ error: 'Phone reminders are for executive accounts.' });
      const s = req.body?.subscription;
      if (!s || typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: 'This browser did not give a valid push subscription.' });
      db.prepare('INSERT INTO push_subscriptions VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, subscription=excluded.subscription').run(s.endpoint, req.user.id, JSON.stringify({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }), new Date().toISOString());
      res.json({ ok: true });
    },
    unsubscribe: (req, res) => { db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?').run(String(req.body?.endpoint || ''), req.user.id); res.json({ ok: true }); },
    test: async (req, res) => {
      if (!allowed(req.user)) return res.status(403).json({ error: 'Phone reminders are for executive accounts.' });
      const delivered = await deliver(req.user.id, { title: 'Reminders are on', body: 'You will get a reminder each Monday to set the shift plan.', url: '/#overview', tag: 'push-test' });
      res.json({ delivered });
    }
  };
  return { publicKey: keys.publicKey, weeklyReminders, routes };
}
