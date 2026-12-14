// 4M at a moment of a shift, rebuilt from the Henkaten history (agreed 2026-12-14, morning market):
// a category is NG while one of its problems was raised and not yet resolved; otherwise OK if it was checked OK before then
// (OK checks are kept from 2026-12-14), else "no open problem". Void entries were mistakes and never count.
export const fourMCategories = [['man', 'Man'], ['machine', 'Machine'], ['material', 'Material'], ['method', 'Method']];
const ms = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? t : null; };

export function fourMAt(entries = [], checks = [], t) {
  const live = entries.filter(e => e.status !== 'void' && ms(e.createdAt) != null);
  return Object.fromEntries(fourMCategories.map(([key]) => {
    const open = live.filter(e => e.category === key && ms(e.createdAt) <= t && !(ms(e.resolvedAt) != null && ms(e.resolvedAt) <= t)).sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
    const check = checks.filter(c => c.category === key && ms(c.at) != null && ms(c.at) <= t).sort((a, b) => ms(a.at) - ms(b.at)).at(-1) || null;
    return [key, open.length ? { status: 'NG', open, since: ms(open[0].createdAt) } : check ? { status: 'OK', check, since: ms(check.at) } : { status: 'NONE' }];
  }));
}

// Every 4M happening of the shift in time order: raised, resolved, checked OK. The graph marks them; the panel lists those near a time.
export function fourMEvents(entries = [], checks = []) {
  const out = [];
  for (const e of entries) {
    if (e.status === 'void') continue;
    if (ms(e.createdAt) != null) out.push({ at: ms(e.createdAt), kind: 'raised', category: e.category, text: e.issue, actor: e.actor, id: e.id });
    if (ms(e.resolvedAt) != null) out.push({ at: ms(e.resolvedAt), kind: 'resolved', category: e.category, text: e.action || e.issue, actor: e.resolvedBy || '', id: e.id });
  }
  for (const c of checks) if (ms(c.at) != null && !out.some(x => x.kind === 'resolved' && x.category === c.category && Math.abs(x.at - ms(c.at)) < 1000)) out.push({ at: ms(c.at), kind: 'checked', category: c.category, text: c.action, actor: c.actor });
  return out.sort((a, b) => a.at - b.at);
}
export const eventsNear = (events, t, windowMs = 30 * 60000) => events.filter(e => Math.abs(e.at - t) <= windowMs);
