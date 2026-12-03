'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { approvePending, rejectPending, clearFlag, setClockOut, emailTimesheet } from './actions';

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState('');
  const run = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>, after?: (m?: string) => void) => start(async () => {
    setErr(''); const r = await fn(); if (!r.ok) setErr(r.error ?? 'Couldn’t update.'); else after?.(r.message); router.refresh();
  });
  return { pending, err, run };
}

export function PendingActions({ id, shifts }: { id: string; shifts: { id: string; label: string }[] }) {
  const { pending, err, run } = useRun();
  const [shift, setShift] = useState(shifts.length === 1 ? shifts[0].id : '');
  return (
    <span className="btnrow">
      {shifts.length > 0
        ? <select value={shift} onChange={(e) => setShift(e.target.value)} aria-label="Shift to put them on" style={{ maxWidth: 220 }}><option value="">Which shift?</option>{shifts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        : <span className="note">No shift at this site that day: add one first.</span>}
      <button className="btn blue small" disabled={pending || !shift} onClick={() => run(() => approvePending(id, shift))}>Approve</button>
      <button className="btn ghost small" disabled={pending} onClick={() => run(() => rejectPending(id))}>Reject</button>
      {err && <span className="err">{err}</span>}
    </span>
  );
}

export function FlagOk({ id }: { id: string }) {
  const { pending, err, run } = useRun();
  return <span className="btnrow"><button className="btn ghost small" disabled={pending} onClick={() => run(() => clearFlag(id))}>Checked, it’s fine</button>{err && <span className="err">{err}</span>}</span>;
}

export function ClockOutFix({ id, suggest }: { id: string; suggest: string }) {
  const { pending, err, run } = useRun();
  const [t, setT] = useState(suggest);
  return (
    <span className="btnrow">
      <input type="time" value={t} onChange={(e) => setT(e.target.value)} aria-label="Clock-out time" style={{ width: 120 }} />
      <button className="btn blue small" disabled={pending || !t} onClick={() => run(() => setClockOut(id, t))}>Set clock-out</button>
      {err && <span className="err">{err}</span>}
    </span>
  );
}

export function EmailTimesheet({ siteId, week, emails }: { siteId: string; week: string; emails: string }) {
  const { pending, err, run } = useRun();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(emails);
  const [ok, setOk] = useState('');
  if (!open) return <button className="btn ghost" onClick={() => setOpen(true)}>Email to client…</button>;
  return (
    <span className="btnrow">
      <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@client.co.uk" style={{ minWidth: 240 }} aria-label="Send to" />
      <button className="btn blue" disabled={pending || !to.trim()} onClick={() => run(() => emailTimesheet(siteId, week, to), (m) => { setOk(m ?? 'Sent.'); setOpen(false); })}>{pending ? 'Sending…' : 'Send timesheet'}</button>
      <button className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
      {err && <span className="err">{err}</span>}{ok && <span className="okmsg">{ok}</span>}
    </span>
  );
}
