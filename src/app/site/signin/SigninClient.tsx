'use client';
import { useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { FullscreenSign } from '@/components/FullscreenSign';
import { workerSignIn, workerSignOut, undoSignin, addOnSite, removeOnSite, notComing, putBack } from './actions';

export type SigninPerson = { key: string; addedOnSite: boolean; name: string; travel: string; vehicle: string; inAt: string | null; outAt: string | null; breakMins: number | null };
const TRAVEL = ['Walk', 'Cycle', 'Car', 'Passenger', 'Taxi', 'Other'];
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '');
const recent = (iso: string | null) => !!iso && Date.now() - Date.parse(iso) < 10 * 6e4;

export function SigninList({ shiftId, people, removed = [] }: { shiftId: string; people: SigninPerson[]; removed?: { key: string; name: string }[] }) {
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
              <Swipe key={p.key} enabled={!p.inAt && !isOpen} label="Not coming" disabled={pending} onAction={() => run(() => notComing({ shiftId, key: p.key }))}>
              <section className="card" style={{ margin: 0 }}><div className="in" style={{ gap: 10 }}>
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
                    <FullscreenSign onChange={setSig} value={sig} title={`${p.name}: sign to sign in`} resetKey={`in-${p.key}`} />
                    <button className="btn blue" disabled={pending} onClick={() => run(() => workerSignIn({ shiftId, key: p.key, travel, vehicle, sig }))}>{pending ? 'Saving…' : 'Sign in now'}</button>
                    {p.addedOnSite
                      ? <button className="btn ghost small" disabled={pending} onClick={() => run(() => removeOnSite({ shiftId, key: p.key }))}>Added by mistake? Remove</button>
                      : <button className="btn ghost small" disabled={pending} onClick={() => run(() => notComing({ shiftId, key: p.key }))}>Not coming? Take off the sheet</button>}
                  </>
                )}

                {isOpen && p.inAt && !p.outAt && (
                  <>
                    <div className="f"><label className="l" htmlFor={`b-${p.key}`}>Break (minutes)</label>
                      <input id={`b-${p.key}`} inputMode="numeric" value={brk} onChange={(e) => setBrk(e.target.value.replace(/\D/g, '').slice(0, 3))} style={{ maxWidth: 120 }} /></div>
                    <FullscreenSign onChange={setSig} value={sig} title={`${p.name}: sign to sign out`} resetKey={`out-${p.key}`} />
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
              </Swipe>
            );
          })}
        </div>
      ))}
      {!shown.length && <p className="note">No one matches “{q}”.</p>}
      {groups[0][1].length > 0 && <p className="note" style={{ margin: 0 }}>Not coming? Swipe their name left to take them off the sheet. They stay booked, and the client won’t see them.</p>}

      {removed.length > 0 && (
        <details>
          <summary className="note" style={{ cursor: 'pointer' }}>Taken off the sheet ({removed.length}): not sent to the client</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
            {removed.map((r) => (
              <div key={r.key} className="card" style={{ margin: 0 }}><div className="in" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--muted)' }}><s>{r.name}</s></span>
                <button className="btn ghost small" disabled={pending} onClick={() => run(() => putBack({ shiftId, key: r.key }))}>Turned up? Put back</button>
              </div></div>
            ))}
          </div>
        </details>
      )}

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

/** Swipe a card left to show one red action button (like a phone's mail app). Vertical scrolling still works. */
function Swipe({ children, enabled, label, onAction, disabled }: { children: ReactNode; enabled: boolean; label: string; onAction: () => void; disabled?: boolean }) {
  const W = 130;
  const [x, setX] = useState(0);
  const start = useRef<{ x: number; y: number; base: number; horiz: boolean | null } | null>(null);
  const down = (e: React.PointerEvent) => { if (!enabled) return; start.current = { x: e.clientX, y: e.clientY, base: x, horiz: null }; };
  const move = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (s.horiz === null && Math.hypot(dx, dy) > 8) s.horiz = Math.abs(dx) > Math.abs(dy);
    if (!s.horiz) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setX(Math.max(-W - 30, Math.min(0, s.base + dx)));
  };
  const up = () => {
    const s = start.current;
    start.current = null;
    if (!s?.horiz) return;
    setX((v) => (v < -W / 2 ? -W : 0));
  };
  const shut = x !== 0;
  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 16 }}>
      {enabled && (
        <button type="button" disabled={disabled} onClick={() => { setX(0); onAction(); }} aria-label={label} tabIndex={shut ? 0 : -1}
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: W, border: 0, background: 'var(--bad, #b42d23)', color: '#fff', fontWeight: 700, fontSize: 16, cursor: 'pointer' }}>
          {label}
        </button>
      )}
      <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onClickCapture={(e) => { if (shut) { e.stopPropagation(); e.preventDefault(); setX(0); } }}
        style={{ transform: `translateX(${enabled ? x : 0}px)`, transition: start.current ? 'none' : 'transform .18s ease', touchAction: 'pan-y', position: 'relative', background: 'var(--bg, #f3f5f9)' }}>
        {children}
      </div>
    </div>
  );
}
