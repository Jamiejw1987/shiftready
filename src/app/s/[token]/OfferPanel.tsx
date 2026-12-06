'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { respond, confirmBooking } from './actions';
import { ShareJob } from '@/components/ShareJob';
import { AcceptPromises } from '@/components/AcceptPromises';

type Props = {
  token: string; firstName: string; tempActive: boolean; onHold?: boolean; bankUrl: string | null; offerStatus: string; standbyPos: number;
  shiftState: 'open' | 'full' | 'cancelled' | 'past' | 'busy'; placesLeft: number; otherShift?: string | null;
  /** Client-requested shift: saying yes puts them on the list for the office to confirm, it doesn't book them. */
  interestOnly?: boolean;
  /** Link to our jobs page that credits this temp if a friend applies. */
  shareUrl?: string | null;
  shift: { client: string; site: string; when: string; whenShort: string; hours: number; pay: number; role: string; duties: string[]; ppe: string[]; miles: number | null };
};

function State({ badge, kind, title, text, children }: { badge: string; kind: string; title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="state">
      <div className={`badge ${kind}`}>{badge}</div>
      <div className="big">{title}</div>
      <p>{text}</p>
      {children}
    </div>
  );
}

export function OfferPanel(p: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ticked, setTicked] = useState<boolean[]>(p.shift.ppe.map(() => false));
  const [declining, setDeclining] = useState(false);
  const [err, setErr] = useState('');
  // Before accepting: a pop-up to confirm they can get there, have boots and hi-vis, and understand the no-show rule.
  const [asking, setAsking] = useState(false);
  const [promised, setPromised] = useState([false, false, false]);
  const s = p.shift;
  const postcode = s.site.split(',').pop()?.trim() ?? '';

  function act(action: Parameters<typeof respond>[1], reason?: string) {
    setErr('');
    if (action === 'accept' && ticked.some((t) => !t)) return setErr(`Tick each item above to confirm, then ${p.interestOnly ? 'reply' : 'accept'}.`);
    start(async () => {
      const r = await respond(p.token, action, { ppeTicked: ticked.filter(Boolean).length, reason });
      if (r.result === 'error') setErr('Something went wrong. Please try again, or call the office.');
      if (r.result === 'not_active') setErr('Your profile is on hold. Please call the office.');
      if (r.result === 'hours') setErr('Sorry, this shift would put you over the hours you’re allowed to work that week, so you can’t take it. Call the office if you think this is wrong.');
      if (r.result === 'clash') setErr('You already have a shift that day, so you can’t take this one. Call the office if you need to swap.');
      if (r.result === 'closed') setErr('Sorry, this shift isn’t available to you. Please call the office if you have any questions.');
      setDeclining(false);
      router.refresh();
    });
  }

  if (p.shiftState === 'cancelled') return <State badge="✕" kind="mute" title="Shift cancelled" text={`Sorry, the ${s.client} shift on ${s.whenShort} was cancelled. You don't need to attend.`} />;
  if (p.offerStatus === 'awaiting')
    return <State badge="?" kind="blue" title="Please confirm" text={`We’ve booked you on ${s.client}, ${s.when}, at ${s.site}. Can you do it?`}>
      {err && <p className="err">{err}</p>}
      <div className="stack">
        <button className="btn blue" disabled={pending} onClick={() => start(async () => { const r = await confirmBooking(p.token, true); if (!r.ok) setErr('Something went wrong. Please call the office.'); router.refresh(); })}>Yes, I’ll be there</button>
        <button className="btn ghost" disabled={pending} onClick={() => start(async () => { const r = await confirmBooking(p.token, false); if (!r.ok) setErr('Something went wrong. Please call the office.'); router.refresh(); })}>I can’t do it</button>
      </div></State>;
  if (p.offerStatus === 'passed') return <State badge="–" kind="mute" title="This shift is covered" text={`Thanks ${p.firstName}, we’ve got this shift covered this time. We’ll keep texting you about other shifts.`} />;
  if (p.offerStatus === 'removed') return <State badge="–" kind="mute" title="Taken off this shift" text="The office has taken you off this shift, so you don’t need to attend. Call the office if you have any questions." />;
  if (p.offerStatus === 'noshow') return <State badge="!" kind="mute" title="Marked as no-show" text="Your consultant recorded you as not attending this shift. Call the office if this is wrong." />;
  if (p.offerStatus === 'accepted')
    return <State badge="✓" kind="ok" title="Shift confirmed" text={`${s.client}, ${s.when}. Arrive 10 minutes early at ${s.site}. We'll text you a reminder the day before.`}>
      {p.bankUrl && <><p style={{ color: 'var(--ink)', fontWeight: 600 }}>Before your first shift, add your bank details so we can pay you.</p><a className="btn blue" href={p.bankUrl}>Add bank details</a></>}
      {p.shareUrl && <div style={{ marginTop: 14 }}><p style={{ color: 'var(--ink)', fontWeight: 600 }}>Know someone who wants work? Send them our jobs.</p><ShareJob url={p.shareUrl} text="Temp jobs with Staff Selection UK" label="Share our jobs with a friend" /></div>}</State>;
  if (p.shiftState === 'past') return <State badge="–" kind="mute" title="This shift has passed" text="Keep an eye on your texts for new shifts." />;
  if (p.shiftState === 'busy') return <State badge="!" kind="mute" title="You already have a shift that day" text={`You’re already down for ${p.otherShift ?? 'another shift'}, so you can’t take ${s.client} as well. Call the office if you’d rather swap.`} />;
  if (p.onHold) return <State badge="!" kind="mute" title="You’re on hold" text="You’ve been placed on hold, so you can’t take shifts at the moment. Please contact the office and we’ll take you off hold." />;
  if (!p.tempActive) return <State badge="!" kind="mute" title="Can’t accept right now" text="Your profile isn’t active for shift offers. Please call the office." />;
  if (p.offerStatus === 'declined')
    return <State badge="–" kind="mute" title="Shift declined" text="Thanks for letting us know. We'll keep sending shifts that suit you.">
      {p.shiftState === 'open' && <button className="btn ghost" disabled={pending} onClick={() => act('reset')}>Change my answer</button>}</State>;
  if (p.offerStatus === 'interested')
    return <State badge="✓" kind="blue" title="Provisionally accepted" text={`Thanks ${p.firstName}, you’re provisionally accepted for ${s.client}, ${s.when}, awaiting approval from our team. We’ll call you to confirm. You’re not booked until then.`}>
      {p.shiftState === 'open' || p.shiftState === 'full' ? <button className="btn ghost" disabled={pending} onClick={() => act('reset')}>I can’t do it now</button> : null}</State>;
  if (p.offerStatus === 'standby')
    return <State badge={`#${p.standbyPos}`} kind="blue" title="You’re on standby" text="If someone drops out you're offered the place in this order. We'll text you straight away.">
      <button className="btn ghost" disabled={pending} onClick={() => act('reset')}>Leave standby</button></State>;
  if (p.offerStatus === 'alerts')
    return <State badge="✓" kind="ok" title="Alerts on" text={`We'll text you when similar ${s.role.toLowerCase()} shifts come up near you.`} />;
  if (p.shiftState === 'full' && !p.interestOnly)
    return <State badge="✕" kind="mute" title="Shift covered" text="Sorry, all places on this shift have been filled.">
      <div className="stack">
        <button className="btn blue" disabled={pending} onClick={() => act('standby')}>Put me on standby</button>
        <button className="btn ghost" disabled={pending} onClick={() => act('alerts')}>Notify me of similar shifts</button>
      </div></State>;

  return (
    <div className="card">
      <div className="top">
        <div className="pay">£{s.pay.toFixed(2)}<small> /hr</small></div>
        {p.interestOnly
          ? <span className="pill blue">{p.shiftState === 'full' ? 'Reserve list' : `${p.placesLeft} place${p.placesLeft === 1 ? '' : 's'}`}</span>
          : <span className={`pill ${p.placesLeft <= 1 ? 'warn' : 'ok'}`}>{p.placesLeft} place{p.placesLeft === 1 ? '' : 's'} left</span>}
      </div>
      <div className="in">
        <p style={{ margin: 0 }}>Hi {p.firstName}, here’s a shift for you.{p.interestOnly ? ' Let us know if you can do it. You’ll be provisionally accepted and we’ll call you to confirm.' : ''}</p>
        <div className="note">{s.hours.toFixed(1)} hrs · about £{(s.hours * s.pay).toFixed(2)} before tax</div>
        <dl className="meta">
          <dt>Role</dt><dd>{s.role}</dd>
          <dt>Client</dt><dd>{s.client}</dd>
          <dt>When</dt><dd>{s.when}</dd>
          <dt>Where</dt><dd>{s.site}{s.miles != null ? ` · ${s.miles} mi` : ''}</dd>
        </dl>
        {s.duties.length > 0 && <div><h3>Duties</h3><ul className="duties">{s.duties.map((d) => <li key={d}>{d}</li>)}</ul></div>}
        {declining ? (
          <>
            <div><h3>Reason (optional)</h3>
              <div className="reasons">{['Not available', 'Too far', 'Pay rate', 'Other'].map((r) => (
                <button key={r} className="btn ghost small" disabled={pending} onClick={() => act('decline', r)}>{r}</button>))}</div></div>
            <div className="actions"><button className="btn ghost" onClick={() => setDeclining(false)}>Back</button>
              <button className="btn" disabled={pending} onClick={() => act('decline')}>Decline without reason</button></div>
          </>
        ) : (
          <>
            {s.ppe.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <h3>Confirm before {p.interestOnly ? 'replying' : 'accepting'}</h3>
                {s.ppe.map((item, i) => (
                  <label key={item} className="tick">
                    <input type="checkbox" checked={ticked[i]} onChange={(e) => setTicked(ticked.map((v, j) => (j === i ? e.target.checked : v)))} />
                    I have {item.toLowerCase()}
                  </label>
                ))}
              </div>
            )}
            {err && <p className="err">{err}</p>}
            <div className="actions">
              <button className="btn ghost" disabled={pending} onClick={() => setDeclining(true)}>Decline</button>
              <button className="btn blue" disabled={pending} onClick={() => {
                setErr('');
                if (ticked.some((t) => !t)) return setErr(`Tick each item above to confirm, then ${p.interestOnly ? 'reply' : 'accept'}.`);
                setPromised([false, false, false]); setAsking(true);
              }}>{pending ? 'Sending…' : p.interestOnly ? 'I can do this shift' : 'Accept shift'}</button>
            </div>
          </>
        )}
        {asking && (
          <div role="dialog" aria-modal="true" aria-labelledby="promiseTitle" onClick={(e) => { if (e.target === e.currentTarget) setAsking(false); }}
            style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(11,13,16,.55)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: 12 }}>
            <div style={{ width: '100%', maxWidth: 480, background: '#fff', borderRadius: 20, padding: '20px 18px', display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '90dvh', overflow: 'auto' }}>
              <h2 id="promiseTitle" style={{ margin: 0, fontSize: 21 }}>Before you {p.interestOnly ? 'reply' : 'accept'}</h2>
              <p style={{ margin: 0, color: 'var(--muted)' }}>{s.client}, {s.when}. Please tick to confirm:</p>
              <AcceptPromises postcode={postcode} ticked={promised} onChange={setPromised} />
              <button className="btn blue" disabled={pending || promised.some((t) => !t)} onClick={() => { setAsking(false); act('accept'); }}>
                {promised.some((t) => !t) ? 'Tick all three to continue' : p.interestOnly ? 'Confirm, I can do this shift' : 'Confirm and accept'}</button>
              <button className="btn ghost" disabled={pending} onClick={() => setAsking(false)}>Go back</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
