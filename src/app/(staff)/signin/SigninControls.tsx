'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { saveSigninSettings, sendSigninNow, setSigninSheet, editSigninEntry, setOffSheet } from './actions';

/** On a site's Pools page: the client's usual emails (filled in when sending) and the site name printed on the sheet. */
export function SigninSettings({ poolId, emails, name, placeholder }: { poolId: string; emails: string; name: string; placeholder: string }) {
  const [to, setTo] = useState(emails);
  const [nm, setNm] = useState(name);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <details open={!!emails} style={{ marginTop: 4 }}>
      <summary style={{ cursor: 'pointer' }}><b>Sign-in sheet</b> {emails ? <span className="pill ok">Contacts set</span> : <span className="pill mute">No contacts yet</span>}</summary>
      <div className="form" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10, maxWidth: 560 }}>
        <p className="note" style={{ margin: 0 }}>The sheet fills in as people are booked. 2 hours before each shift it’s flagged <b>Pre-alert due</b>: check it and send it. After the shift, check the completed sheet and send it. Nothing is sent automatically. These emails are filled in when you send, and you can change them each time.</p>
        <div className="f"><label className="l" htmlFor="si-to">Client’s usual email(s), separated by commas</label>
          <input id="si-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@client.com, shiftmanager@client.com" /></div>
        <div className="f"><label className="l" htmlFor="si-nm">Site name on the sheet</label>
          <input id="si-nm" value={nm} onChange={(e) => setNm(e.target.value)} placeholder={placeholder} maxLength={80} /></div>
        {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
        <div><button className="btn blue" disabled={pending} onClick={() => start(async () => {
          const r = await saveSigninSettings(poolId, { emails: to, name: nm });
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

/** Turn a shift's sign-in sheet on or off. */
export function SheetToggle({ shiftId, on }: { shiftId: string; on: boolean }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <button className={`btn small ${on ? 'ghost' : 'blue'}`} disabled={pending} onClick={() => start(async () => {
        const r = await setSigninSheet(shiftId, !on);
        setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
        if (r.ok) router.refresh();
      })}>{pending ? 'Saving…' : on ? 'Remove sign-in sheet from this shift' : 'Add a sign-in sheet to this shift'}</button>
      {msg && <span className={msg.ok ? 'okmsg' : 'err'} style={{ fontSize: 13 }}>{msg.text}</span>}
    </span>
  );
}

/** Correct someone's time in, time out or break. Logged, and marked * on the sheet. */
export function EditEntry({ shiftId, rowKey, name, inTime, outTime, breakMins }: { shiftId: string; rowKey: string; name: string; inTime: string; outTime: string; breakMins: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ inTime, outTime, breakMins });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  if (!open) return <button className="btn ghost small" onClick={() => { setOpen(true); setMsg(null); setF({ inTime, outTime, breakMins }); }}>Edit</button>;
  const id = (k: string) => `${k}-${rowKey}`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220 }}>
      <span className="note" style={{ margin: 0 }}>Correct {name}’s times. The sheet shows a * next to corrected times.</span>
      <div className="btnrow">
        <label className="l" htmlFor={id('in')}>In <input id={id('in')} type="time" value={f.inTime} onChange={(e) => setF({ ...f, inTime: e.target.value })} style={{ width: 110 }} /></label>
        <label className="l" htmlFor={id('out')}>Out <input id={id('out')} type="time" value={f.outTime} onChange={(e) => setF({ ...f, outTime: e.target.value })} style={{ width: 110 }} /></label>
        <label className="l" htmlFor={id('brk')}>Break (min) <input id={id('brk')} inputMode="numeric" value={f.breakMins} onChange={(e) => setF({ ...f, breakMins: e.target.value.replace(/\D/g, '').slice(0, 3) })} style={{ width: 70 }} /></label>
      </div>
      {msg && <span className={msg.ok ? 'okmsg' : 'err'} style={{ fontSize: 13 }}>{msg.text}</span>}
      <div className="btnrow">
        <button className="btn blue small" disabled={pending} onClick={() => start(async () => {
          const r = await editSigninEntry(shiftId, rowKey, f);
          setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
          if (r.ok) { router.refresh(); setTimeout(() => setOpen(false), 1500); }
        })}>{pending ? 'Saving…' : 'Save'}</button>
        <button className="btn ghost small" disabled={pending} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

/** Office: take someone off the sheet as not coming (they stay booked), or put them back. */
export function OffSheetButton({ shiftId, tempId, off }: { shiftId: string; tempId: string; off: boolean }) {
  const router = useRouter();
  const [err, setErr] = useState('');
  const [pending, start] = useTransition();
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <button className="btn ghost small" disabled={pending} onClick={() => start(async () => {
        const r = await setOffSheet(shiftId, tempId, !off);
        if (r.ok) { setErr(''); router.refresh(); } else setErr(r.error!);
      })}>{pending ? 'Saving…' : off ? 'Put back' : 'Not coming'}</button>
      {err && <span className="err" style={{ fontSize: 13 }}>{err}</span>}
    </span>
  );
}
