'use client';
import { useState, useTransition } from 'react';
import { requestWeekLink, type WeekLinkResult } from './actions';

export function WeekLinkForm({ seriesId }: { seriesId: string }) {
  const [pending, start] = useTransition();
  const [mobile, setMobile] = useState('');
  const [website, setWebsite] = useState('');
  const [r, setR] = useState<WeekLinkResult | null>(null);

  if (r?.state === 'sent' || r?.state === 'already') return (
    <div className="state">
      <div className="badge ok">✓</div>
      <div className="big">Check your texts</div>
      <p>{r.state === 'already' ? 'We’ve just texted you this shift.' : 'We’ve texted you a link for this shift.'} Open it to tell us which days you can do{r.masked ? ` (sent to ${r.masked})` : ''}.</p>
      <p className="note">You’re not booked yet: we’ll be in touch to confirm your days.</p>
    </div>
  );
  if (r?.state === 'unknown') return (
    <div className="state">
      <div className="badge mute">!</div>
      <div className="big">You’re not registered with us yet</div>
      <p>Register with Staff Selection UK first. It takes about 10 minutes, then we can offer you shifts like this one.</p>
      <a className="btn blue" style={{ minHeight: 52 }} href="/join?from=shift-link">Register now</a>
      <button className="btn ghost" onClick={() => setR(null)}>Try a different number</button>
    </div>
  );
  if (r?.state === 'office') return <div className="state"><div className="badge mute">!</div><div className="big">Please call the office</div><p>We can’t offer you this shift online. Please give the office a call.</p></div>;
  if (r?.state === 'busy') return <div className="state"><div className="badge mute">!</div><div className="big">You’re already busy those days</div><p>You have other shifts on these days, or they’d take you over your weekly hours. Call the office if that’s wrong.</p></div>;
  if (r?.state === 'closed') return <div className="state"><div className="badge mute">!</div><div className="big">This shift has closed</div><p>Keep an eye on your texts for more shifts.</p></div>;

  return (
    <div className="card"><div className="in">
      <h2 className="sech">Want these shifts?</h2>
      <p style={{ margin: 0 }}>Enter the mobile number you registered with and we’ll text you a link to pick your days.</p>
      <div className="f"><label className="l" htmlFor="wm">Mobile</label><input id="wm" type="tel" autoComplete="tel" placeholder="07…" value={mobile} onChange={(e) => setMobile(e.target.value)} /></div>
      <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} style={{ position: 'absolute', left: '-9999px' }} aria-hidden="true" />
      {r?.state === 'error' && <p className="err">{r.error}</p>}
      <button className="btn blue" style={{ minHeight: 52 }} disabled={pending || !mobile.trim()} onClick={() => start(async () => setR(await requestWeekLink(seriesId, { mobile, website })))}>{pending ? 'Sending…' : 'Text me my link'}</button>
    </div></div>
  );
}
