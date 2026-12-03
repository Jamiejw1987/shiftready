'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { plainText, segmentInfo } from '@/lib/smsText';
import { sendReminder } from '../actions';

/** Text a reminder only to people who were sent the board and haven't opened it, or opened it without picking. */
export function RemindPanel({ boardId, area, unopened, unpicked, sample }: { boardId: string; area: string; unopened: number; unpicked: number; sample: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [who, setWho] = useState<'unopened' | 'unpicked' | null>(null);
  const [body, setBody] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const texts = {
    unopened: `Hi {first}, we've still got shifts${area}. Have a look and pick one here: {board} - Staff Selection`,
    unpicked: `Hi {first}, there are still places left on our shifts${area}. Grab one before they go: {board} - Staff Selection`,
  };
  const seg = segmentInfo(plainText(body.replace(/\{first\}/g, 'Christopher').replace(/\{board\}/g, sample)));
  const open = (w: 'unopened' | 'unpicked') => { setWho(w); setBody(texts[w]); setMsg(null); };
  return (
    <section className="panel">
      <h2 style={{ marginTop: 0 }}>Reminders</h2>
      <p className="note" style={{ marginTop: 0 }}>Only goes to people you’ve texted this board who haven’t picked a shift on it, and haven’t had a reminder since your last send. Nobody gets chased twice.</p>
      <div className="btnrow">
        <button className="btn ghost" disabled={!unopened || pending} onClick={() => open('unopened')}>Remind people who haven’t opened it ({unopened})</button>
        <button className="btn ghost" disabled={!unpicked || pending} onClick={() => open('unpicked')}>Remind people who opened it but didn’t pick ({unpicked})</button>
      </div>
      {msg && <p className={msg.ok ? 'okmsg' : 'err'} style={{ marginTop: 10 }}>{msg.text}</p>}
      {who && (
        <div className="compose" style={{ marginTop: 12 }}>
          <div className="f"><label className="l" htmlFor="remBody">Message <span className="note">{'{first}'} = first name, {'{board}'} = their own link</span></label>
            <textarea id="remBody" value={body} onChange={(e) => setBody(e.target.value)} style={{ minHeight: 90 }} />
            <span className="counter">{seg.chars} characters · {seg.segments} text{seg.segments > 1 ? 's' : ''} per person{seg.unicode ? ' · contains special characters or emoji, which make texts shorter and cost more' : ''}</span></div>
          <div className="btnrow" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setWho(null)}>Cancel</button>
            <button className="btn blue" disabled={pending || !/\{board\}/.test(body)} onClick={() => start(async () => {
              const r = await sendReminder(boardId, who, body);
              setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
              if (r.ok) setWho(null);
              router.refresh();
            })}>{pending ? 'Sending…' : `Send to ${who === 'unopened' ? unopened : unpicked}`}</button>
          </div>
        </div>
      )}
    </section>
  );
}
