'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { publishJob, type PublishInput } from '../actions';
import { CopyButton } from '@/components/Copy';

/** Put a job on the public jobs page (free, and listed on Google for Jobs). */
export function PublishJob({ id, initial, url, ready }: { id: string; initial: PublishInput; url: string; ready: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = (published: boolean) => start(async () => {
    const r = await publishJob(id, { ...f, published });
    setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
    if (r.ok) setF({ ...f, published });
    router.refresh();
  });
  if (!ready) return <p className="alert">Run <b>supabase/2026-12-03b-jobs-page.sql</b> in Supabase to switch on the public jobs page.</p>;
  return (
    <div className="compose" style={{ marginTop: 0 }}>
      <div className="btnrow" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Public jobs page</h3>
        <span className={`pill ${f.published ? 'ok' : 'mute'}`}>{f.published ? 'Showing' : 'Not showing'}</span>
      </div>
      <p className="note" style={{ margin: 0 }}>Free to post. People apply with their name and mobile, get your registration text straight away, and show under Sign-ups with a note saying which job they applied for. Google for Jobs can list it too (it can take a few days to appear the first time).</p>
      <div className="f"><label className="l" htmlFor="pAdvert">Advert <span className="note">what people read: the work, hours, pay, what they need</span></label>
        <textarea id="pAdvert" value={f.advert} onChange={(e) => setF({ ...f, advert: e.target.value })} style={{ minHeight: 140 }} placeholder={'We’re looking for warehouse operatives for a busy parcel hub.\n\n- Days 06:00-14:00, afters 14:00-22:00\n- Weekly pay\n- Safety boots and hi-vis needed'} /></div>
      <div className="form">
        <div className="f"><label className="l" htmlFor="pTown">Town</label><input id="pTown" value={f.town} onChange={(e) => setF({ ...f, town: e.target.value })} placeholder="Coventry" /></div>
        <div className="f"><label className="l" htmlFor="pPc">Postcode <span className="note">optional</span></label><input id="pPc" value={f.postcode} onChange={(e) => setF({ ...f, postcode: e.target.value })} placeholder="CV3 4FR" /></div>
        <div className="f"><label className="l" htmlFor="pClose">Stop showing after <span className="note">optional</span></label><input id="pClose" type="date" value={f.closesOn} onChange={(e) => setF({ ...f, closesOn: e.target.value })} /></div>
        <div className="f"><span className="l">Client name</span><label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={f.showClient} onChange={(e) => setF({ ...f, showClient: e.target.checked })} /> Show it publicly</label></div>
      </div>
      {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
      <div className="btnrow" style={{ justifyContent: 'space-between' }}>
        <span className="btnrow">{f.published && <><span className="note mono">{url.replace(/^https?:\/\//, '')}</span><CopyButton text={url} /></>}</span>
        <span className="btnrow">
          {f.published && <button className="btn ghost" disabled={pending} onClick={() => save(false)}>Take off the jobs page</button>}
          <button className="btn blue" disabled={pending} onClick={() => save(true)}>{pending ? 'Saving…' : f.published ? 'Save changes' : 'Put on the jobs page'}</button>
        </span>
      </div>
    </div>
  );
}
