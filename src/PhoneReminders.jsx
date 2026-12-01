import { useEffect, useState } from 'react';
import { BellOff, BellRing, Loader2, Send } from 'lucide-react';
import { api } from './api.js';

// Weekly shift-plan reminder on this phone (Web Push). Executive accounts and above only; the server checks too.
const toKey = base64 => { const pad = '='.repeat((4 - base64.length % 4) % 4), raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
const ios = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
const standalone = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;

function blocker() {
  if (ios() && !standalone()) return 'On iPhone: tap Share, then Add to Home Screen. Open the app from there to turn on reminders.';
  if (!window.isSecureContext) return 'Phone reminders need the HTTPS address of this app.';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'This browser cannot show reminders.';
  return '';
}

export default function PhoneReminders() {
  const [status, setStatus] = useState('checking'), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const registration = () => navigator.serviceWorker.getRegistration().then(r => { if (!r) throw new Error('The app is still installing. Reload once, then try again.'); return r; });
  useEffect(() => {
    const reason = blocker();
    if (reason) { setStatus('unsupported'); setMessage(reason); return; }
    if (Notification.permission === 'denied') { setStatus('denied'); return; }
    navigator.serviceWorker.getRegistration().then(r => r?.pushManager.getSubscription()).then(s => setStatus(s ? 'on' : 'off'), () => setStatus('off'));
  }, []);
  async function run(task) { setBusy(true); setMessage(''); try { await task(); } catch (e) { setMessage(e.message || 'Not done. Try again.'); } finally { setBusy(false); } }
  const turnOn = () => run(async () => {
    if (await Notification.requestPermission() !== 'granted') { setStatus(Notification.permission === 'denied' ? 'denied' : 'off'); return; }
    const { publicKey } = await api('/push/key'), r = await registration();
    const subscription = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(publicKey) });
    await api('/push/subscribe', { subscription: subscription.toJSON() });
    setStatus('on'); setMessage('Reminders are on. You will get one each Monday morning while the plan is not set.');
  });
  const turnOff = () => run(async () => { const s = await (await registration()).pushManager.getSubscription(); if (s) { await api('/push/subscribe', { endpoint: s.endpoint }, 'DELETE'); await s.unsubscribe(); } setStatus('off'); });
  const test = () => run(async () => { const { delivered } = await api('/push/test', {}); setMessage(delivered ? 'Test sent. It should appear in a few seconds.' : 'Not delivered. Turn reminders off and on again.'); });

  if (status === 'checking') return null;
  const on = status === 'on';
  return <div className={`phone-reminders${on ? ' is-on' : ''}`}>
    {on ? <BellRing size={20} aria-hidden="true"/> : <BellOff size={20} aria-hidden="true"/>}
    <div><strong>{on ? 'Weekly reminder on this phone' : 'Weekly reminder on your phone'}</strong>
      <span role="status" className={message || status === 'denied' ? undefined : 'reminder-hint'}>{message || (status === 'denied' ? 'Notifications are blocked. Allow them for this app in the phone settings.' : on ? 'Each Monday morning, if this week’s plan is not set.' : 'Get a notification each Monday to set the shift plan.')}</span></div>
    {status === 'off' && <button type="button" className="btn primary" disabled={busy} onClick={turnOn}>{busy ? <Loader2 size={18} className="spin"/> : <BellRing size={18}/>}Turn on</button>}
    {on && <span className="phone-reminders-actions"><button type="button" className="btn secondary" disabled={busy} onClick={test}><Send size={16}/>Send test</button><button type="button" className="btn secondary" disabled={busy} onClick={turnOff}>Turn off</button></span>}
  </div>;
}
