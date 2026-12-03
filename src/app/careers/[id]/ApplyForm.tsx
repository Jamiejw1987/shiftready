'use client';
import { useState, useTransition } from 'react';
import { applyForJob } from './actions';
import css from '../careers.module.css';

export function ApplyForm({ jobId, role, refId = null }: { jobId: string; role: string; refId?: string | null }) {
  const [pending, start] = useTransition();
  const [f, setF] = useState({ first: '', last: '', mobile: '', email: '', postcode: '', ok: false, hp: '' });
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === 'ok' ? e.target.checked : e.target.value });
  if (done) return <section className={css.card} id="apply"><h2 className={css.h2}>Thanks for applying</h2><p className={css.ok} role="status">{done}</p></section>;
  return (
    <section className={css.card} id="apply">
      <h2 className={css.h2}>Apply now</h2>
      <p className={css.small} style={{ fontSize: 15 }}>Takes a minute. We’ll text you a link to register, then send you shifts as they come up.</p>
      <div className={css.two}>
        <div className={css.f}><label className={css.label} htmlFor="aFirst">First name</label><input id="aFirst" className={css.input} autoComplete="given-name" value={f.first} onChange={set('first')} /></div>
        <div className={css.f}><label className={css.label} htmlFor="aLast">Last name</label><input id="aLast" className={css.input} autoComplete="family-name" value={f.last} onChange={set('last')} /></div>
      </div>
      <div className={css.f}><label className={css.label} htmlFor="aMob">Mobile number</label><input id="aMob" className={css.input} type="tel" inputMode="tel" autoComplete="tel" value={f.mobile} onChange={set('mobile')} placeholder="07700 900123" /></div>
      <div className={css.two}>
        <div className={css.f}><label className={css.label} htmlFor="aEmail">Email <span className={css.small}>optional</span></label><input id="aEmail" className={css.input} type="email" autoComplete="email" value={f.email} onChange={set('email')} /></div>
        <div className={css.f}><label className={css.label} htmlFor="aPc">Postcode <span className={css.small}>optional</span></label><input id="aPc" className={css.input} autoComplete="postal-code" value={f.postcode} onChange={set('postcode')} /></div>
      </div>
      <div className={css.hp} aria-hidden="true"><label htmlFor="aCo">Company</label><input id="aCo" tabIndex={-1} autoComplete="off" value={f.hp} onChange={set('hp')} /></div>
      <label className={css.tick}><input type="checkbox" checked={f.ok} onChange={set('ok')} /> <span>I’m happy for Staff Selection UK to text me about this job and other shifts. I can reply STOP at any time.</span></label>
      {err && <p className={css.err} role="alert">{err}</p>}
      <button className={css.btn} disabled={pending || !f.ok} onClick={() => start(async () => {
        setErr('');
        const r = await applyForJob(jobId, f, refId);
        if (!r.ok) return setErr(r.error);
        setDone(r.message);
      })}>{pending ? 'Sending…' : `Apply for ${role.length > 28 ? 'this job' : role}`}</button>
    </section>
  );
}
