'use client';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { findTempsForShift, addToShift } from '../actions';
import { TempLink } from '@/components/TempLink';

type Hit = Awaited<ReturnType<typeof findTempsForShift>>[number];

/** Book someone on by hand after they ring or text the office. */
export function AddToShift({ id, full = false, lastMinute = false }: { id: string; full?: boolean; lastMinute?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [mode, setMode] = useState<'ask' | 'tell' | 'silent'>(lastMinute ? 'tell' : 'ask');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) return setHits([]);
    const t = setTimeout(async () => setHits(await findTempsForShift(id, q)), 300);
    return () => clearTimeout(t);
  }, [id, q]);

  return (
    <div className="compose" style={{ marginTop: 14, marginBottom: 0 }}>
      <h3 style={{ margin: 0 }}>{lastMinute ? 'Add someone last minute' : 'Add someone by hand'}</h3>
      <p className="note" style={{ margin: 0 }}>{full ? 'The shift is full: anyone you book now goes on as an extra (cover on top of what the client asked for). ' : ''}{lastMinute ? 'They go straight onto the site tablet and the sign-in sheet.' : 'For temps who rang or texted the office to take this shift.'}</p>
      <input type="search" aria-label="Find a temp" placeholder="Search name or mobile" value={q} onChange={(e) => { setQ(e.target.value); setMsg(null); }} autoComplete="off" />
      {hits.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {hits.map((h) => {
            const block = h.onShift ? 'Already booked on' : h.blocked ? 'Client asked not to have them back' : h.clash ? 'Has a shift that day' : h.overHours ? 'Over weekly hours limit' : h.status !== 'active' ? (h.status === 'hold' ? 'On hold' : 'Not opted in') : '';
            return (
              <div key={h.id} className="slot" style={{ marginTop: 0 }}>
                <span><TempLink id={h.id} newTab><b>{h.name}</b></TempLink> <span className="note">{h.mobile}{h.postcode ? ` · ${h.postcode}` : ''}</span>{h.clientStars != null && <> <span className="pill blue">★ {h.clientStars.toFixed(1)} here</span></>}{h.stars != null && <> <span className="pill mute">★ {h.stars.toFixed(1)}</span></>}</span>
                {block ? <span className="pill mute" title={h.overHours || undefined}>{block}</span> : (
                  <button className="btn blue small" disabled={pending} onClick={() => start(async () => {
                    const r = await addToShift(id, h.id, mode, full);
                    setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
                    if (r.ok) { setQ(''); setHits([]); router.refresh(); }
                  })}>{full ? 'Add as extra' : 'Book on'}</button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {q.trim().length >= 2 && !hits.length && <span className="note">No temps found.</span>}
      <div className="f" style={{ maxWidth: 420 }}><label className="l" htmlFor="bookMode">When you book them on</label>
        <select id="bookMode" value={mode} onChange={(e) => setMode(e.target.value as 'ask' | 'tell' | 'silent')}>
          <option value="ask">Text and ask them to confirm</option>
          <option value="tell">Text to say they’re booked (already agreed)</option>
          <option value="silent">Don’t text them</option>
        </select></div>
      {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
    </div>
  );
}
