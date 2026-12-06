'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { makeClockCode, saveClockSettings, turnOffClock, emailPoster } from '../clockActions';

/** QR clock-in for one site: make the code, set the name under it, download or email the poster. */
export function ClockPanel({ poolId, on, svg, label, defaultLabel, radius, emails, url }: { poolId: string; on: boolean; svg: string | null; label: string; defaultLabel: string; radius: number; emails: string; url: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ label: label || defaultLabel, radius: String(radius), to: emails });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const previewHref = `/api/clock/${poolId}/poster?preview=1&label=${encodeURIComponent(f.label)}`;
  const [confirm, setConfirm] = useState<'' | 'new' | 'off'>('');
  const run = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) => start(async () => {
    const r = await fn(); setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! }); setConfirm(''); router.refresh();
  });
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="btnrow" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>QR clock-in</h2>
        <span className={`pill ${on ? 'ok' : 'mute'}`}>{on ? 'On' : 'Off'}</span>
      </div>
      <p className="note" style={{ margin: 0 }}>Workers scan a poster at this site with their own phone to clock in and out: a selfie and a location check, and their times go straight onto the sign-in sheet. Anything unusual waits under <a href="/hours">Hours</a> for you to check. Nothing changes for this site until you turn it on.</p>
      <div className="form">
        <div className="f w2"><label className="l" htmlFor="cLabel">Site name on the poster</label><input id="cLabel" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder={defaultLabel} /></div>
        {on && <div className="f"><label className="l" htmlFor="cRad">Counts as on site within (metres)</label><input id="cRad" type="number" min={50} max={5000} step={50} value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} /></div>}
      </div>
      {!on && <div className="btnrow"><a className="btn ghost" href={previewHref} target="_blank" rel="noreferrer">Preview poster</a><button className="btn blue" disabled={pending} onClick={() => run(() => makeClockCode(poolId, f.label))}>{pending ? 'Making…' : 'Turn on QR clock-in and make the poster'}</button></div>}
      {on && <>
        <div className="btnrow" style={{ alignItems: 'flex-start', gap: 18 }}>
          {svg && <div style={{ width: 150, height: 150, background: '#fff', border: '1px solid var(--line)', borderRadius: 12, padding: 6 }} dangerouslySetInnerHTML={{ __html: svg }} aria-label="QR code" role="img" />}
          <div style={{ display: 'grid', gap: 8, flex: '1 1 260px' }}>
            <div className="btnrow">
              <a className="btn ghost" href={previewHref} target="_blank" rel="noreferrer">Preview poster</a>
              <a className="btn ghost" href={`/api/clock/${poolId}/poster`} target="_blank" rel="noreferrer">Download poster (PDF)</a>
              <button className="btn ghost" disabled={pending} onClick={() => run(() => saveClockSettings(poolId, f.label, Number(f.radius)))}>Save</button>
            </div>
            <div className="f"><label className="l" htmlFor="cTo">Email the poster to the client</label>
              <div className="btnrow"><input id="cTo" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} placeholder="name@client.co.uk" style={{ flex: '1 1 220px' }} />
                <button className="btn blue" disabled={pending || !f.to.trim()} onClick={() => run(async () => { const s = await saveClockSettings(poolId, f.label, Number(f.radius)); return s.ok ? emailPoster(poolId, f.to) : s; })}>Email poster</button></div>
              <span className="note">They print it, laminate it and put it up by the entrance.</span></div>
            {url && <span className="note mono">{url.replace(/^https?:\/\//, '')}</span>}
          </div>
        </div>
        <div className="btnrow">
          {confirm === 'new'
            ? <><button className="btn small" style={{ background: 'var(--bad)' }} disabled={pending} onClick={() => run(() => makeClockCode(poolId, f.label))}>Yes, make a new code (old poster stops working)</button><button className="btn ghost small" onClick={() => setConfirm('')}>Keep</button></>
            : <button className="btn ghost small" onClick={() => setConfirm('new')}>New code</button>}
          {confirm === 'off'
            ? <><button className="btn small" style={{ background: 'var(--bad)' }} disabled={pending} onClick={() => run(() => turnOffClock(poolId))}>Yes, turn off</button><button className="btn ghost small" onClick={() => setConfirm('')}>Keep</button></>
            : <button className="btn ghost small" onClick={() => setConfirm('off')}>Turn off</button>}
        </div>
      </>}
      {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
    </div>
  );
}
