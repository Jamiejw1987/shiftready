import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/auth';
import { boardUrl, stillOpen } from '@/lib/boards';
import { fmtDate, hhmm, shiftWhen } from '@/lib/format';
import { displayMobile } from '@/lib/phone';
import { TempLink } from '@/components/TempLink';
import { BoardEditor, type PickShift } from './BoardEditor';
import { RemindPanel } from './RemindPanel';
import { reminderCounts } from '../actions';
import { ShiftForm } from '../../shifts/ShiftForm';

export const dynamic = 'force-dynamic';

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; heads: number; status: string; job_type: string; offers: { status: string }[] | null };
type Pick = { id: string; status: string; temp_id: string; responded_at: string | null; temps: { first_name: string; last_name: string; mobile: string } | null; shifts: { id: string; client: string; shift_date: string; start_time: string; end_time: string } | null };

export default async function BoardDetail({ params, searchParams }: { params: { id: string }; searchParams: { added?: string } }) {
  const { supabase } = await requireStaff();
  const { data: b } = await supabase.from('boards').select('id,slug,title,intro,active').eq('id', params.id).maybeSingle();
  if (!b) notFound();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const [{ data: on }, { data: upcoming }, { data: picks }, { count: sentTo }, { count: opened }] = await Promise.all([
    supabase.from('board_shifts').select('shift_id,position').eq('board_id', b.id).order('position'),
    supabase.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,heads,status,job_type,offers(status)').gte('shift_date', today).neq('status', 'cancelled').order('shift_date').order('start_time').limit(400),
    supabase.from('offers').select('id,status,temp_id,responded_at,temps(first_name,last_name,mobile),shifts(id,client,shift_date,start_time,end_time)').eq('via_board', b.id).in('status', ['interested', 'accepted']).order('responded_at', { ascending: false }).limit(300),
    supabase.from('board_links').select('code', { count: 'exact', head: true }).eq('board_id', b.id).gt('sent_count', 0),
    supabase.from('board_links').select('code', { count: 'exact', head: true }).eq('board_id', b.id).gt('sent_count', 0).not('opened_at', 'is', null),
  ]);
  const shifts: PickShift[] = ((upcoming ?? []) as unknown as Shift[]).filter(stillOpen).map((s) => ({
    id: s.id, client: s.client, place: `${s.site}, ${s.site_postcode}`, date: s.shift_date, dateLabel: fmtDate(s.shift_date),
    time: `${hhmm(s.start_time)}-${hhmm(s.end_time)}`, role: s.job_type, heads: s.heads,
    booked: (s.offers ?? []).filter((o) => o.status === 'accepted').length, interested: (s.offers ?? []).filter((o) => o.status === 'interested').length,
  }));
  const chosen = (on ?? []).map((r) => r.shift_id);
  const list = (picks ?? []) as unknown as Pick[];
  const counts = sentTo ? await reminderCounts(b.id) : { unopened: 0, unpicked: 0 };
  const m = b.title.match(/^Shifts in (.+)$/i);
  const area = m ? ` in ${m[1]}` : '';

  return (
    <>
      <section className="panel">
        <p className="note" style={{ margin: '0 0 6px' }}><Link href="/boards">← All boards</Link></p>
        <h1>{b.title}</h1>
        <p className="lede" style={{ marginBottom: 10 }}>Pick the shifts below, then text the board: on <Link href={`/temps?board=${b.id}`}>Temps</Link>, select who to send it to, press <b>Text selected</b> and choose this board. Each person gets their own short link, so the board knows who they are.</p>
        <div className="btnrow">
          <Link className="btn blue" href={`/temps?board=${b.id}`}>Text this board</Link>
          <a className="btn ghost" href={`/v/${b.slug}`} target="_blank" rel="noreferrer">Preview as a temp</a>
        </div>
        <p className="note" style={{ marginTop: 10 }}>
          Plain link (asks for their mobile number first): <span className="mono">{boardUrl(b.slug).replace(/^https?:\/\//, '')}</span>
        </p>
        {sentTo ? <div className="btnrow" style={{ marginTop: 10, gap: 16 }}>
          <span><b>{sentTo}</b> <span className="note">texted</span></span>
          <span><b>{opened ?? 0}</b> <span className="note">opened it ({Math.round((100 * (opened ?? 0)) / sentTo)}%)</span></span>
          <span><b>{list.length}</b> <span className="note">picked a shift</span></span>
        </div> : null}
      </section>

      {sentTo ? <RemindPanel boardId={b.id} area={area} unopened={counts.unopened} unpicked={counts.unpicked} sample={boardUrl('AbC123')} /> : null}

      {searchParams.added && <p className="okmsg">{Number(searchParams.added) > 1 ? `${searchParams.added} new shifts` : 'New shift'} created and added to this board. Nobody has been texted yet.</p>}
      <details style={{ marginBottom: 16 }}>
        <summary className="btn blue" style={{ display: 'inline-flex', cursor: 'pointer' }}>+ Create a new shift on this board</summary>
        <div style={{ marginTop: 12 }}><ShiftForm boardId={b.id} /></div>
      </details>

      <BoardEditor board={{ id: b.id, slug: b.slug, title: b.title, intro: b.intro ?? '', active: b.active }} shifts={shifts} chosen={chosen} />

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Picked from this board <span className="note">({list.length})</span></h2>
        <p className="note" style={{ marginTop: 0 }}>Ring them, then book them from the shift’s page (they’re under <b>Interested</b>).</p>
        <div className="tablewrap"><table className="cards">
          <thead><tr><th>Temp</th><th>Mobile</th><th>Shift</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {list.map((o) => (
              <tr key={o.id}>
                <td><b>{o.temps ? <TempLink id={o.temp_id}>{o.temps.first_name} {o.temps.last_name}</TempLink> : 'Deleted temp'}</b></td>
                <td className="num" data-l="Mobile">{o.temps ? displayMobile(o.temps.mobile) : ''}</td>
                <td data-l="Shift">{o.shifts ? `${o.shifts.client}, ${shiftWhen(o.shifts)}` : ''}</td>
                <td><span className={`pill ${o.status === 'accepted' ? 'ok' : 'blue'}`}>{o.status === 'accepted' ? 'Booked' : 'Interested'}</span></td>
                <td>{o.shifts && <Link className="btn ghost small" href={`/shifts/${o.shifts.id}`}>Open shift</Link>}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={5} className="note">Nobody yet.</td></tr>}
          </tbody>
        </table></div>
      </section>
    </>
  );
}
