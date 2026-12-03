'use client';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { markOnSite } from '../actions';

/**
 * On each booked name: "On site" button. Pressed, a big green ON SITE stamp goes diagonally across their card.
 * Press "Undo" if it was the wrong person. Nothing is texted.
 */
export function OnSite({ offerId, first, at }: { offerId: string; first: string; at: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [on, setOn] = useState(!!at);
  const [err, setErr] = useState('');
  useEffect(() => setOn(!!at), [at]);
  const time = at ? new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '';

  const flip = (next: boolean) => start(async () => {
    setErr(''); setOn(next);
    const r = await markOnSite(offerId, next);
    if (!r.ok) { setOn(!next); setErr(r.error ?? 'Couldn’t save.'); }
    router.refresh();
  });

  return (
    <>
      {on && <span className="onsite-stamp" aria-hidden>ON SITE</span>}
      {on
        ? <button className="btn ghost small onsite-undo" disabled={pending} title={`Take the on-site mark off ${first}`} onClick={() => flip(false)}>{time ? `On site ${time} · ` : ''}Undo</button>
        : <button className="btn small onsite-btn" disabled={pending} title={`${first} has arrived`} onClick={() => flip(true)}>{pending ? 'Saving…' : 'On site'}</button>}
      {err && <span className="err">{err}</span>}
    </>
  );
}
