'use client';
import { useState, useTransition } from 'react';
import { saveSigninSettings, sendSigninNow } from './actions';

/** On a site's Pools page: switch sign-in sheets on, who gets them, the site name printed on them. */
export function SigninSettings({ poolId, on, emails, name, placeholder }: { poolId: string; on: boolean; emails: string; name: string; placeholder: string }) {
  const [isOn, setOn] = useState(on);
  const [to, setTo] = useState(emails);
  const [nm, setNm] = useState(name);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <details open={on} style={{ marginTop: 4 }}>
      <summary style={{ cursor: 'pointer' }}><b>Sign-in sheet</b> {on ? <span className="pill ok">On</span> : <span className="pill mute">Off</span>}</summary>
      <div className="form" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10, maxWidth: 560 }}>
        <p className="note" style={{ margin: 0 }}>2 hours before each shift here, the client gets the sign-in sheet with everyone booked (PDF + Excel). Workers sign in and out on the site tablet (site login), and the completed sheet goes to the client once everyone has signed out.</p>
        <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={isOn} onChange={(e) => setOn(e.target.checked)} /> Send sign-in sheets for this site</label>
        <div className="f"><label className="l" htmlFor="si-to">Client email(s), separated by commas</label>
          <input id="si-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@client.com, shiftmanager@client.com" /></div>
        <div className="f"><label className="l" htmlFor="si-nm">Site name on the sheet</label>
          <input id="si-nm" value={nm} onChange={(e) => setNm(e.target.value)} placeholder={placeholder} maxLength={80} /></div>
        {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
        <div><button className="btn blue" disabled={pending} onClick={() => start(async () => {
          const r = await saveSigninSettings(poolId, { on: isOn, emails: to, name: nm });
          setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
        })}>{pending ? 'Saving…' : 'Save'}</button></div>
      </div>
    </details>
  );
}

export function SendSigninButton({ shiftId, kind, label }: { shiftId: string; kind: 'prealert' | 'final'; label: string }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <button className="btn ghost small" disabled={pending} onClick={() => start(async () => {
        const r = await sendSigninNow(shiftId, kind);
        setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
      })}>{pending ? 'Sending…' : label}</button>
      {msg && <span className={msg.ok ? 'okmsg' : 'err'} style={{ fontSize: 13 }}>{msg.text}</span>}
    </span>
  );
}
