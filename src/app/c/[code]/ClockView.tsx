'use client';
import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Logo } from '@/components/Logo';
import { FullscreenSign } from '@/components/FullscreenSign';
import { clockMe, clockOther } from './actions';
import css from './clock.module.css';

type State =
  | { kind: 'nosite' } | { kind: 'unknown' } | { kind: 'notbooked' }
  | { kind: 'early'; shift: string; from: string }
  | { kind: 'booked'; shift: string; stage: 'in' | 'out' | 'done'; inAt: string | null };

/** Shrinks a photo to a small JPEG in the browser, so it uploads fast on a weak signal. */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 480, scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('photo')); };
    img.src = url;
  });
}
/** Their location, or null if they say no or it can't be found within 10 seconds. */
function locate(): Promise<{ lat: number; lng: number; acc: number } | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }), () => resolve(null), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
}

export function ClockView(p: { code: string; site?: string; first?: string; fullName?: string; state: State; others?: { id: string; label: string; inNow: boolean }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [step, setStep] = useState('');
  const [other, setOther] = useState('');
  // Signatures for the sign-in sheet: their own, and one for "clock in someone else".
  const [sig, setSig] = useState<string | null>(null);
  const [otherSig, setOtherSig] = useState<string | null>(null);
  const mine = useRef<HTMLInputElement>(null);
  const theirs = useRef<HTMLInputElement>(null);

  async function go(file: File | undefined, forId: string | null) {
    if (!file) return;
    setMsg(null);
    start(async () => {
      try {
        setStep('Getting your photo ready…');
        const photo = await shrink(file);
        setStep('Checking your location…');
        const fix = await locate();
        setStep('Saving…');
        const r = forId ? await clockOther(p.code, forId, photo, fix, otherSig) : await clockMe(p.code, photo, fix, sig);
        setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
        if (r.ok && forId) { setOther(''); setOtherSig(null); }
        if (r.ok && !forId) setSig(null);
      } catch {
        setMsg({ ok: false, text: 'That photo didn’t work. Please try again.' });
      }
      setStep('');
      router.refresh();
    });
  }

  const s = p.state;
  const label = s.kind === 'booked' ? (s.stage === 'out' ? 'Clock out' : 'Clock in') : 'Clock in';
  return (
    <main className={css.page}>
      <header className={css.head}>
        <Logo small />
        {p.site && <p className={css.site}>{p.site}</p>}
        {p.first && <h1 className={css.title}>Hi {p.first}</h1>}
      </header>
      <div className={css.body}>
        {msg && <p className={msg.ok ? css.ok : css.err} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

        {s.kind === 'nosite' && <p className={css.card}>This QR code isn’t in use any more. Please speak to the office.</p>}
        {s.kind === 'unknown' && <div className={css.card}>
          <h2 className={css.h2}>We don’t know this phone yet</h2>
          <p>If you work for Staff Selection UK, open any link we’ve texted you (your shift, or shifts list), then scan this code again. You only need to do this once.</p>
          <p>No smartphone? Text <b>IN</b> when you arrive and <b>OUT</b> when you leave to our ShiftReady number.</p>
          <p className={css.small}>Working for a different agency? This code isn’t for you, please speak to your own agency.</p>
        </div>}
        {s.kind === 'early' && <div className={css.card}><h2 className={css.h2}>Too early to clock in</h2><p>You’re booked on {s.shift}. You can clock in from {s.from}.</p></div>}
        {s.kind === 'notbooked' && <div className={css.card}>
          <h2 className={css.h2}>You’re not booked here today</h2>
          <p>You can still clock in or out. We’ll save your time and the office will check it.</p>
        </div>}
        {s.kind === 'booked' && s.stage === 'done' && !msg && <div className={css.card}><h2 className={css.h2}>All done</h2><p>You’ve clocked in and out for {s.shift}. Thanks.</p></div>}
        {s.kind === 'booked' && s.stage !== 'done' && <div className={css.card}><span className={css.small}>Your shift</span><b className={css.shift}>{s.shift}</b>
          {s.stage === 'out' && s.inAt && <span className={css.small}>Clocked in at {new Date(s.inAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}</span>}</div>}

        {(s.kind === 'notbooked' || (s.kind === 'booked' && s.stage !== 'done')) && <>
          <input ref={mine} type="file" accept="image/*" capture="user" hidden onChange={(e) => { go(e.target.files?.[0], null); e.target.value = ''; }} />
          <span className={css.small}>1. Sign for the sign-in sheet</span>
          <FullscreenSign onChange={setSig} value={sig} title={`${p.fullName ?? 'Sign'}: sign to ${label.toLowerCase()}`} resetKey={label} />
          <span className={css.small}>2. Take a selfie</span>
          <button className={css.big} disabled={pending || !sig} onClick={() => mine.current?.click()}>{pending && !other ? step || 'Saving…' : !sig ? 'Sign above first' : `${label}: take a selfie`}</button>
          <p className={css.small} style={{ textAlign: 'center' }}>Your signature goes on the sign-in sheet. We take a quick selfie and check you’re on site. Allow location if your phone asks.{p.fullName ? ` Clocking ${s.kind === 'booked' && s.stage === 'out' ? 'out' : 'in'} as ${p.fullName}.` : ''}</p>
        </>}

        {p.others && p.others.length > 0 && <details className={css.card}>
          <summary className={css.summary}>Clock in someone else (dead phone or no smartphone)</summary>
          <label className={css.label} htmlFor="who">Who?</label>
          <select id="who" className={css.input} value={other} onChange={(e) => setOther(e.target.value)}>
            <option value="">Pick their name</option>
            {p.others.map((o) => <option key={o.id} value={o.id}>{o.label}{o.inNow ? ' (clock out)' : ''}</option>)}
          </select>
          <input ref={theirs} type="file" accept="image/*" capture="user" hidden onChange={(e) => { go(e.target.files?.[0], other); e.target.value = ''; }} />
          {other && <FullscreenSign onChange={setOtherSig} value={otherSig} title={`${p.others.find((o) => o.id === other)?.label ?? 'They'}: sign here`} resetKey={other} />}
          <button className={css.second} disabled={pending || !other || !otherSig} onClick={() => theirs.current?.click()}>{pending && other ? step || 'Saving…' : other && !otherSig ? 'They sign above first' : 'Take a selfie of them'}</button>
          <p className={css.small}>Their selfie is checked by the office. It shows as done on your phone.</p>
        </details>}
      </div>
    </main>
  );
}
