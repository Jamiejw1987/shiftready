'use client';
import { useEffect, useState, useTransition } from 'react';
import { getPushKey, myPushDevice, savePushDevice, setPushPrefs, removePushDevice, testPush } from './pushActions';

type State = 'checking' | 'unsupported' | 'ios-home' | 'blocked' | 'off' | 'on';

const toKey = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const deviceName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'This device';
};

/** Admins: phone push alerts for sign ins (turned on per device). */
export function PushSetup() {
  const [state, setState] = useState<State>('checking');
  const [endpoint, setEndpoint] = useState('');
  const [prefs, setPrefs] = useState<{ signins: boolean; missing: boolean; weekly: boolean | null }>({ signins: true, missing: true, weekly: true });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    (async () => {
      const ios = /iPhone|iPad/.test(navigator.userAgent);
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return setState(ios && !standalone ? 'ios-home' : 'unsupported');
      if (Notification.permission === 'denied') return setState('blocked');
      const reg = await navigator.serviceWorker.register('/sw.js');
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return setState('off');
      const mine = await myPushDevice(sub.endpoint);
      if (!mine) return setState('off');
      setEndpoint(sub.endpoint); setPrefs(mine); setState('on');
    })().catch(() => setState('unsupported'));
  }, []);

  const turnOn = () => start(async () => {
    setMsg(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setState(perm === 'denied' ? 'blocked' : 'off'); return; }
      const key = await getPushKey();
      if (!key) { setMsg({ ok: false, text: 'Couldn’t get the push key. Try again.' }); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(key) });
      const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      const r = await savePushDevice(j, deviceName());
      setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
      if (r.ok) { setEndpoint(j.endpoint); setPrefs((await myPushDevice(j.endpoint)) ?? { signins: true, missing: true, weekly: true }); setState('on'); }
    } catch {
      setMsg({ ok: false, text: 'This browser wouldn’t turn alerts on. On iPhone, open ShiftReady from your home screen first.' });
    }
  });
  const turnOff = () => start(async () => {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) { await removePushDevice(sub.endpoint); await sub.unsubscribe(); }
    setState('off'); setMsg({ ok: true, text: 'Alerts are off for this device.' });
  });
  const save = (p: typeof prefs) => start(async () => {
    setPrefs(p);
    const r = await setPushPrefs(endpoint, p);
    setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
  });

  return (
    <section className="panel">
      <h2>Alerts on your phone</h2>
      <p className="lede">Admins only. A notification when someone signs in or out on a site tablet, 15 minutes after each sign-in sheet shift starts (who’s in and who’s missing), and when a temp replies to a multi-day shift. Turn it on separately on each phone or computer.</p>
      {state === 'checking' && <p className="note">Checking this device…</p>}
      {state === 'ios-home' && <p className="alert">On iPhone, alerts only work from the ShiftReady app on your home screen. In Safari tap Share, then <b>Add to Home Screen</b>, open ShiftReady from there, come back to this page and turn alerts on. (Needs iOS 16.4 or later.)</p>}
      {state === 'unsupported' && <p className="alert">This browser can’t show push alerts. Try Chrome, Edge or Safari, or on iPhone the ShiftReady app on your home screen.</p>}
      {state === 'blocked' && <p className="alert">Notifications are blocked for ShiftReady on this device. Allow them in the phone or browser settings, then reload this page.</p>}
      {state === 'off' && <button className="btn blue" disabled={pending} onClick={turnOn}>{pending ? 'Turning on…' : 'Turn on alerts on this device'}</button>}
      {state === 'on' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p className="okmsg">Alerts are on for this device.</p>
          <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={prefs.signins} disabled={pending} onChange={(e) => save({ ...prefs, signins: e.target.checked })} /> Every sign in and sign out</label>
          <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={prefs.missing} disabled={pending} onChange={(e) => save({ ...prefs, missing: e.target.checked })} /> Who’s missing, 15 minutes after the start</label>
          {prefs.weekly === null
            ? <p className="note">Replies to multi-day shifts: run supabase/2026-12-08b-weekly-reply-alerts.sql in Supabase to turn these on.</p>
            : <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={prefs.weekly} disabled={pending} onChange={(e) => save({ ...prefs, weekly: e.target.checked })} /> Every reply to a multi-day shift (which days they can do)</label>}
          <div className="btnrow">
            <button className="btn ghost" disabled={pending} onClick={() => start(async () => { const r = await testPush(); setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! }); })}>Send a test alert</button>
            <button className="btn ghost" disabled={pending} onClick={turnOff}>Turn off on this device</button>
          </div>
        </div>
      )}
      {msg && <p className={msg.ok ? 'okmsg' : 'err'} style={{ marginTop: 8 }}>{msg.text}</p>}
    </section>
  );
}
