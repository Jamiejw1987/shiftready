'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { SignaturePad } from '@/components/SignaturePad';
import { workerSignIn, workerSignOut, undoSignin, addOnSite, removeOnSite } from './actions';

export type SigninPerson = { key: string; addedOnSite: boolean; name: string; travel: string; vehicle: string; inAt: string | null; outAt: string | null; breakMins: number | null };
const TRAVEL = ['Walk', 'Cycle', 'Car', 'Passenger', 'Other'];
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '');
const recent = (iso: string | null) => !!iso && Date.now() - Date.parse(iso) < 10 * 6e4;

export function SigninList({ shiftId, people }: { shiftId: string; people: SigninPerson[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [travel, setTravel] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [brk, setBrk] = useState('30');
  const [sig, setSig] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');

  const pick = (p: SigninPerson) => {
    if (open === p.key) { setOpen(null); return; }
    setOpen(p.key); setTravel(p.travel); setVehicle(p.vehicle); setBrk(p.breakMins != null ? String(p.breakMins) : '30'); setSig(null); setMsg(null);
  };
  const run = (f: () => Promise<{ ok: boolean; error?: string; message?: string }>) => start(async () => {
    const r = await f();
    setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Saved.' : r.error ?? 'Something went wrong.' });
    if (r.ok) { setOpen(null); router.refresh(); }
  });

  const signedIn = people.filter((p) => p.inAt).length, signedOut = people.filter((p) => p.outAt).length;
  const shown = people.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const groups: [string, SigninPerson[]][] = [
    ['To sign in', shown.filter((p) => !p.inAt)],
    ['On site: sign out at the end', shown.filter((p) => p.inAt && !p.outAt)],
    ['Signed out', shown.filter((p) => p.outAt)],
  ];

  return (
    <>
      <p className="note" style={{ margin: 0 }}><b>{signedIn}</b> of {people.length} signed in · <b>{signedOut}</b> signed out</p>
      <input type="search" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search by name" />
      {msg && <p className={msg.ok ? 'okmsg' : 'err'} role="status">{msg.text}</p>}
      {groups.map(([title, list]) => list.length > 0 && (
        <div key={title} style={{ display: 'contents' }}>
          <h2 className="sech" style={{ margin: '6px 0 0' }}>{title} <span className="note">({list.length})</span></h2>
          {list.map((p) => {
            const isOpen = open === p.key;
            return (
              <section key={p.key} className="card"><div className="in" style={{ gap: 10 }}>
                <button onClick={() => pick(p)} aria-expanded={isOpen} style={{ all: 'unset', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span><b style={{ fontSize: 18 }}>{p.name}</b>{p.addedOnSite && <> <span className="pill warn">Added on site</span></>}</span>
                  {p.outAt ? <span className="pill ok">In {clock(p.inAt)} · out {clock(p.outAt)}</span>
                    : p.inAt ? <span className="pill blue">In {clock(p.inAt)}</span>
                    : <span className="pill mute">Tap to sign in</span>}
                </button>

                {isOpen && !p.inAt && (
                  <>
                    <div className="f"><span className="l">How did you get here?</span>
                      <div className="chips">{TRAVEL.map((t) => <button type="button" key={t} className={`chip${travel === t ? ' on' : ''}`} onClick={() => setTravel(t)}>{t}</button>)}</div>
                    </div>
                    {(travel === 'Car' || vehicle) && (
                      <div className="f"><label className="l" htmlFor={`v-${p.key}`}>Registration / make / model{travel === 'Car' ? '' : ' (optional)'}</label>
                        <input id={`v-${p.key}`} value={vehicle} onChange={(e) => setVehicle(e.target.value)} placeholder="e.g. AB12 CDE Ford Focus" autoCapitalize="characters" maxLength={80} /></div>
                    )}
                    <SignaturePad onChange={setSig} label={`${p.name.split(' ')[0]}, sign here to sign in`} resetKey={`in-${p.key}`} />
                    <button className="btn blue" disabled={pending} onClick={() => run(() => workerSignIn({ shiftId, key: p.key, travel, vehicle, sig }))}>{pending ? 'Saving…' : 'Sign in now'}</button>
                    {p.addedOnSite && <button className="btn ghost small" disabled={pending} onClick={() => run(() => removeOnSite({ shiftId, key: p.key }))}>Added by mistake? Remove</button>}
                  </>
                )}

                {isOpen && p.inAt && !p.outAt && (
                  <>
                    <div className="f"><label className="l" htmlFor={`b-${p.key}`}>Break (minutes)</label>
                      <input id={`b-${p.key}`} inputMode="numeric" value={brk} onChange={(e) => setBrk(e.target.value.replace(/\D/g, '').slice(0, 3))} style={{ maxWidth: 120 }} /></div>
                    <SignaturePad onChange={setSig} label={`${p.name.split(' ')[0]}, sign here to sign out`} resetKey={`out-${p.key}`} />
                    <button className="btn blue" disabled={pending} onClick={() => run(() => workerSignOut({ shiftId, key: p.key, breakMins: Number(brk || 0), sig }))}>{pending ? 'Saving…' : 'Sign out now'}</button>
                    {recent(p.inAt) && <button className="btn ghost small" disabled={pending} onClick={() => run(() => undoSignin({ shiftId, key: p.key, which: 'in' }))}>Wrong person? Undo sign in</button>}
                  </>
                )}

                {isOpen && p.outAt && (
                  <>
                    <p className="note" style={{ margin: 0 }}>Signed in {clock(p.inAt)}, signed out {clock(p.outAt)}{p.breakMins != null ? `, ${p.breakMins} min break` : ''}.</p>
                    {recent(p.outAt) && <button className="btn ghost small" disabled={pending} onClick={() => run(() => undoSignin({ shiftId, key: p.key, which: 'out' }))}>Wrong person? Undo sign out</button>}
                  </>
                )}
              </div></section>
            );
          })}
        </div>
      ))}
      {!shown.length && <p className="note">No one matches “{q}”.</p>}

      <section className="card"><div className="in" style={{ gap: 10 }}>
        <b>Someone here who isn’t on the list?</b>
        {!adding
          ? <button className="btn ghost" onClick={() => { setAdding(true); setMsg(null); }}>Add someone by hand</button>
          : <>
              <p className="note" style={{ margin: 0 }}>Write their full name. They go on the sign-in sheet and the office can see they were added on site. Then they sign in like everyone else.</p>
              <div className="f"><label className="l" htmlFor="new-name">First name and surname</label>
                <input id="new-name" value={newName} onChange={(e) => setNewName(e.target.value)} autoCapitalize="words" autoComplete="off" maxLength={80} /></div>
              <div className="btnrow">
                <button className="btn blue" disabled={pending} onClick={() => start(async () => {
                  const r = await addOnSite({ shiftId, name: newName });
                  setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
                  if (r.ok) { setAdding(false); setNewName(''); router.refresh(); if (r.key) { setOpen(r.key); setTravel(''); setVehicle(''); setSig(null); } }
                })}>{pending ? 'Adding…' : 'Add to sheet'}</button>
                <button className="btn ghost" onClick={() => { setAdding(false); setNewName(''); }}>Cancel</button>
              </div>
            </>}
      </div></section>

    </>
  );
}
