'use client';
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { displayMobile } from '@/lib/phone';
import { revealBank, sendBankLinks, type BankDetails } from './actions';
import { sendBankLink, sendBankChangeLink } from '../temps/[id]/actions';
import { CopyButton } from '@/components/Copy';

/** Booked on or worked a recent shift (latest/next one), or an ongoing worker at a client. */
export type Working = { next: string | null; last: string | null; client: string; ongoing: boolean };
export type BankRow = {
  id: string; first: string; last: string; mobile: string; status: string; onFile: boolean; last4: string | null; addedAt: string | null; address: string[];
  registered: boolean; working: Working | null; noComms: boolean;
};

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }) : '');
const shiftDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const workingLine = (w: Working) => {
  const where = w.client ? ` · ${w.client}` : '';
  if (w.next) return `Booked ${shiftDay(w.next)}${where}${w.last ? ` (also worked ${shiftDay(w.last)})` : ''}`;
  if (w.last) return `Last worked ${shiftDay(w.last)}${where}${w.ongoing ? ' · ongoing' : ''}`;
  return `Ongoing worker${where}`;
};
/** Soonest upcoming shift first, then whoever worked most recently, then ongoing workers. */
const urgency = (w: Working | null) => (w?.next ? `0${w.next}` : w?.last ? `1${String(99999999 - Number(w.last.replace(/-/g, '')))}` : '2');
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function BankClient({ rows, lookbackWeeks }: { rows: BankRow[]; lookbackWeeks: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [q, setQ] = useState('');
  const [view, setView] = useState<'on' | 'working' | 'missing'>('on');
  const [shown, setShown] = useState<Record<string, BankDetails>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const onFile = rows.filter((r) => r.onFile);
  const missing = rows.filter((r) => !r.onFile);
  const workingNoBank = useMemo(() => missing.filter((r) => r.working).sort((a, b) => urgency(a.working).localeCompare(urgency(b.working))), [missing]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase().replace(/\s+/g, ' ');
    const digits = s.replace(/\D/g, '');
    return (view === 'on' ? onFile : view === 'working' ? workingNoBank : missing).filter((r) =>
      !s || `${r.first} ${r.last}`.toLowerCase().includes(s) || (digits.length >= 3 && (r.mobile.includes(digits.replace(/^0/, '')) || (r.last4 ?? '').includes(digits))));
  }, [q, view, onFile, missing, workingNoBank]);

  function show(ids: string[]) {
    setMsg(null);
    start(async () => {
      const r = await revealBank(ids, 'view');
      if (!r.ok) return setMsg({ ok: false, text: r.error! });
      setShown((s) => ({ ...s, ...r.details }));
    });
  }

  function download() {
    setMsg(null);
    const ids = list.filter((r) => r.onFile).map((r) => r.id);
    start(async () => {
      const r = await revealBank(ids, 'download');
      if (!r.ok) return setMsg({ ok: false, text: r.error! });
      const lines = [['First name', 'Surname', 'Mobile', 'Name on account', 'Sort code', 'Account number'].join(',')];
      for (const row of list) {
        const d = r.details![row.id];
        if (d) lines.push([row.first, row.last, displayMobile(row.mobile), d.name, d.sortCode, d.account].map(csvCell).join(','));
      }
      const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url; a.download = `bank-details-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setMsg({ ok: true, text: `Downloaded ${lines.length - 1} temps. Keep the file safe and delete it once payroll is done.` });
    });
  }

  function request(id: string, change = false) {
    setMsg(null);
    start(async () => {
      const r = await (change ? sendBankChangeLink(id) : sendBankLink(id));
      setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
      if (r.ok) router.refresh();
    });
  }

  function textAll() {
    const ids = list.filter((r) => !r.noComms).map((r) => r.id);
    if (!ids.length) return setMsg({ ok: false, text: 'Everyone on this list has messages switched off, so they need a call.' });
    if (!confirm(`Text the bank details link to ${ids.length} ${ids.length === 1 ? 'person' : 'people'}?`)) return;
    setMsg(null);
    start(async () => {
      const r = await sendBankLinks(ids);
      setMsg({ ok: r.ok, text: (r.ok ? r.message : r.error) ?? '' });
      router.refresh();
    });
  }

  const anyHidden = list.some((r) => r.onFile && !shown[r.id]);

  return (
    <section className="panel">
      <h1>Bank details</h1>
      <p className="lede">Admins only. Details stay hidden until you press Show, and every view or download is recorded in the audit trail on the Team page.</p>

      <div className="btnrow" style={{ marginBottom: 12 }}>
        <button type="button" className={`chip${view === 'on' ? ' on' : ''}`} onClick={() => setView('on')}>On file ({onFile.length})</button>
        <button type="button" className={`chip${view === 'working' ? ' on' : ''}`} onClick={() => setView('working')} style={workingNoBank.length && view !== 'working' ? { borderColor: 'var(--warn, #b45309)', color: 'var(--warn, #b45309)' } : undefined}>Working, no bank details ({workingNoBank.length})</button>
        <button type="button" className={`chip${view === 'missing' ? ' on' : ''}`} onClick={() => setView('missing')}>All missing ({missing.length})</button>
      </div>

      <div className="bank-tools">
        <label className="f" style={{ flex: 1, minWidth: 0 }}><span className="l">Search</span>
          <input type="search" placeholder="Name, mobile or last 4 digits" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></label>
        {view === 'working' && list.length > 0 && (
          <div className="btnrow">
            <button className="btn blue" disabled={pending} onClick={textAll}>{pending ? 'Sending…' : `Text bank link to all ${list.filter((r) => !r.noComms).length}`}</button>
          </div>
        )}
        {view === 'on' && (
          <div className="btnrow">
            {anyHidden
              ? <button className="btn ghost" disabled={pending || !list.length} onClick={() => show(list.filter((r) => !shown[r.id]).map((r) => r.id))}>Show all {list.length}</button>
              : <button className="btn ghost" disabled={!list.length} onClick={() => setShown({})}>Hide all</button>}
            <button className="btn blue" disabled={pending || !list.length} onClick={download}>{pending ? 'Working…' : 'Download CSV'}</button>
          </div>
        )}
      </div>

      {view === 'working' && <p className="note" style={{ margin: '10px 0 0' }}>Everyone booked on a shift, or who has worked one in the last {lookbackWeeks} weeks, or is an ongoing worker at a client, with no bank details yet. Soonest shift first. Chase these before payroll.</p>}
      {msg && <p className={msg.ok ? 'okmsg' : 'err'} style={{ margin: '10px 0' }}>{msg.text}</p>}

      {!list.length ? (
        <p className="note" style={{ marginTop: 14 }}>{q ? 'Nobody matches that search.' : view === 'on' ? 'No bank details on file yet.' : view === 'working' ? 'Everyone who’s booked or has worked recently has bank details on file.' : 'Everyone registered has added bank details.'}</p>
      ) : (
        <div className="members" style={{ marginTop: 14 }}>
          {list.map((r) => {
            const d = shown[r.id];
            return (
              <article key={r.id} className="bank-row">
                <div className="member-name">
                  <Link href={`/temps/${r.id}`}><b>{r.first} {r.last}</b></Link>
                  <div className="note">{displayMobile(r.mobile)}{r.status === 'hold' ? ' · on hold' : ''}{r.status === 'out' ? ' · opted out' : ''}</div>
                  {!r.onFile && r.working && <div className="note"><b>{workingLine(r.working)}</b></div>}
                  {!r.onFile && (!r.registered || r.noComms) && <div className="btnrow" style={{ gap: 6, marginTop: 4 }}>
                    {!r.registered && <span className="pill mute">Not registered online</span>}
                    {r.noComms && <span className="pill bad">{r.status === 'out' ? 'Opted out of texts' : 'Messages off'}: ring them</span>}
                  </div>}
                  {r.address.length > 0 && <div className="note withcopy">{r.address.join(', ')}<CopyButton text={r.address.join('\n')} label="Copy address" /></div>}
                </div>
                {r.onFile ? (
                  d ? (
                    <dl className="bank-details">
                      <div><dt>Name on account</dt><dd className="withcopy"><span>{d.name}</span><CopyButton text={d.name} /></dd></div>
                      <div><dt>Sort code</dt><dd className="withcopy"><span className="mono">{d.sortCode}</span><CopyButton text={d.sortCode.replace(/-/g, '')} /></dd></div>
                      <div><dt>Account</dt><dd className="withcopy"><span className="mono">{d.account}</span><CopyButton text={d.account} /></dd></div>
                    </dl>
                  ) : (
                    <div className="bank-hidden"><span className="mono">•••• {r.last4}</span><span className="note"> · added {day(r.addedAt)}</span></div>
                  )
                ) : (
                  <div className="bank-hidden"><span className="pill warn">No bank details</span></div>
                )}
                <div className="btnrow bank-act">
                  {r.onFile
                    ? (d ? <><CopyButton className="btn blue small" label="Copy all" text={[`Name: ${r.first} ${r.last}`, r.address.length ? `Address: ${r.address.join(', ')}` : '', `Name on account: ${d.name}`, `Sort code: ${d.sortCode}`, `Account number: ${d.account}`].filter(Boolean).join('\n')} /><button className="btn ghost small" onClick={() => setShown(({ [r.id]: _, ...rest }) => rest)}>Hide</button></>
                         : <><button className="btn ghost small" disabled={pending} onClick={() => show([r.id])}>Show</button><button className="btn ghost small" disabled={pending} onClick={() => request(r.id, true)}>Text change link</button></>)
                    : <button className="btn ghost small" disabled={pending || r.noComms} title={r.noComms ? 'Messages are switched off for this worker' : undefined} onClick={() => request(r.id)}>Text bank details link</button>}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {view === 'on' && <p className="note" style={{ marginTop: 12 }}>Use the Copy buttons to grab one detail, or Copy all for everything on that person. To change someone’s details, use Text change link: their new details replace the old ones when they submit (the link works for 48 hours).</p>}
    </section>
  );
}
