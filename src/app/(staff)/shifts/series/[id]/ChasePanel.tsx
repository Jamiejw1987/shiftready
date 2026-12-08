'use client';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { plainText, segmentInfo } from '@/lib/smsText';
import { seriesChase } from '../../actions';

type Person = { id: string; name: string; mobile: string; chasedAt: string | null; ready: boolean };

const ago = (iso: string) => {
  const h = Math.round((Date.now() - Date.parse(iso)) / 36e5);
  return h < 1 ? 'under an hour ago' : h < 24 ? `${h} hr${h === 1 ? '' : 's'} ago` : `${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? '' : 's'} ago`;
};

/** Text everyone on a weekly shift who hasn't said which days they can do yet. */
export function ChasePanel({ seriesId, people, error, sampleDays }: { seriesId: string; people: Person[]; error?: string; sampleDays: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('Hi {first}, we still need people for {client}, {days}. Tell us which days you can do: {link} or reply ALL for every day, NO for none. - Staff Selection');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ready = people.filter((p) => p.ready).length;
  const held = people.length - ready;
  const seg = segmentInfo(plainText(body.replace(/\{first\}/g, 'Christopher').replace(/\{client\}/g, 'DHL Coventry').replace(/\{days\}/g, sampleDays).replace(/\{link\}/g, 'https://shiftready.app/s/00000000-0000-0000-0000-000000000000')));

  if (error) return <p className="err" style={{ marginTop: 14 }}>Chasing non-repliers: {error}</p>;
  if (!people.length && !msg) return null;
  return (
    <div className="compose" style={{ marginTop: 14, marginBottom: 0 }}>
      <h3 style={{ margin: 0 }}>Chase people who haven’t replied</h3>
      <p className="note" style={{ margin: 0 }}>
        {people.length} {people.length === 1 ? 'person hasn’t' : 'people haven’t'} said which days they can do.
        {held ? ` ${held} ${held === 1 ? 'was' : 'were'} chased in the last 12 hours and won’t be texted again yet.` : ''} One text each, with their own link to pick their days.
      </p>
      {people.length > 0 && (
        <details>
          <summary className="note" style={{ cursor: 'pointer' }}>See who</summary>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {people.map((p) => (
              <li key={p.id}><Link href={`/temps/${p.id}`}>{p.name}</Link> <span className="note">{p.mobile}{p.chasedAt ? ` · chased ${ago(p.chasedAt)}` : ''}</span></li>
            ))}
          </ul>
        </details>
      )}
      {!open ? (
        <div className="btnrow">
          <button className="btn blue" disabled={!ready || pending} onClick={() => { setOpen(true); setMsg(null); }}>
            {ready ? `Text the ${ready} who haven’t replied` : 'Nobody to chase right now'}
          </button>
        </div>
      ) : (
        <>
          <div className="f"><label className="l" htmlFor="chaseBody">Message <span className="note">{'{first}'} = first name, {'{client}'} = client, {'{days}'} = the days they were offered, {'{link}'} = their own link</span></label>
            <textarea id="chaseBody" value={body} onChange={(e) => setBody(e.target.value)} style={{ minHeight: 90 }} />
            <span className="counter">{seg.chars} characters · {seg.segments} text{seg.segments > 1 ? 's' : ''} per person{seg.unicode ? ' · contains special characters or emoji, which make texts shorter and cost more' : ''}</span></div>
          <div className="btnrow" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn blue" disabled={pending || !/\{link\}/.test(body)} onClick={() => start(async () => {
              const r = await seriesChase(seriesId, body);
              setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
              if (r.ok) setOpen(false);
              router.refresh();
            })}>{pending ? 'Sending…' : `Send to ${ready}`}</button>
          </div>
        </>
      )}
      {msg && <p className={msg.ok ? 'okmsg' : 'err'}>{msg.text}</p>}
    </div>
  );
}
