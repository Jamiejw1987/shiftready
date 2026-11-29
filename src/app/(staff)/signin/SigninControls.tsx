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
        <p className="note" style={{ margin: 0 }}>2 hours before each shift here, the client gets the pre-alert sign-in sheet with everyone booked (PDF + Excel). Workers sign in and out on the site tablet (site login). After the shift, the office checks the completed sheet and sends it, choosing who it goes to. These emails are filled in to start with.</p>
        <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={isOn} onChange={(e) => setOn(e.target.checked)} /> Send the pre-alert automatically for this site</label>
        <div className="f"><label className="l" htmlFor="si-to">Client’s usual email(s), separated by commas</label>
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

/** Check the sheet, choose who it goes to, send. Starts with the site's usual contacts. */
export function SendSigninButton({ shiftId, kind, label, emails, sentTo }: { shiftId: string; kind: 'prealert' | 'final'; label: string; emails: string; sentTo?: string | null }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(sentTo || emails);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  if (!open) return <button className={`btn small ${kind === 'final' ? 'blue' : 'ghost'}`} onClick={() => { setOpen(true); setMsg(null); }}>{label}</button>;
  return (
    <div className="compose" style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%', maxWidth: 560, marginTop: 6 }}>
      <b>{kind === 'final' ? 'Send the completed sheet' : 'Send the pre-alert sheet'}</b>
      <p className="note" style={{ margin: 0 }}>Check it first: <a href={`/api/signin/${shiftId}`} target="_blank" rel="noreferrer">open the PDF</a>. It goes as a PDF and an Excel file.</p>
      <div className="f"><label className="l" htmlFor={`to-${shiftId}-${kind}`}>Send to (separate emails with commas)</label>
        <input id={`to-${shiftId}-${kind}`} value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@client.com" /></div>
      {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
      <div className="btnrow">
        <button className="btn blue small" disabled={pending} onClick={() => start(async () => {
          const r = await sendSigninNow(shiftId, kind, to);
          setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
          if (r.ok) setTimeout(() => setOpen(false), 2500);
        })}>{pending ? 'Sending…' : 'Checked: send it'}</button>
        <button className="btn ghost small" disabled={pending} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
