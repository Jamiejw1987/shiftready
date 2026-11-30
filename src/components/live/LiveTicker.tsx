'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import s from './LiveBoard.module.css';

/** Refreshes the board every 20 seconds (while the screen is visible) and shows when it last updated. */
export function LiveTicker({ at, seconds = 20 }: { at: number; seconds?: number }) {
  const router = useRouter();
  const [now, setNow] = useState(at);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const pull = setInterval(() => { if (document.visibilityState === 'visible') router.refresh(); }, seconds * 1000);
    return () => { clearInterval(tick); clearInterval(pull); };
  }, [router, seconds]);
  const ago = Math.max(0, Math.round((now - at) / 1000));
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Europe/London' });
  return (
    <div className={s.ticker} aria-live="off">
      <span className={s.pulse} aria-hidden="true" />
      <b>Live</b>
      <span>Updated {time}{ago > 5 ? ` · ${ago}s ago` : ''}</span>
    </div>
  );
}
