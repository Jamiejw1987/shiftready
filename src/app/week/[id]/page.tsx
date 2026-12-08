import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/admin';
import { Logo } from '@/components/Logo';
import { shiftHours } from '@/lib/format';
import { seriesWhen } from '@/lib/series';
import { WeekLinkForm } from './WeekLinkForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Shifts | Staff Selection UK', robots: { index: false } };
const UUID = /^[0-9a-f-]{36}$/i;

/** The general link for a weekly shift, to share with anyone (WhatsApp, groups). Shows the shift; temps enter their mobile. */
export default async function WeekLink({ params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) notFound();
  const db = createAdminClient();
  const { data: all } = await db.from('shifts').select('client,site,site_postcode,shift_date,start_time,end_time,pay_rate,ppe,duties,job_type,status').eq('series_id', params.id).order('shift_date');
  if (!all?.length) notFound();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const days = all.filter((d) => d.status !== 'cancelled' && d.shift_date >= today);
  const s0 = days[0] ?? all[0];
  return (
    <main className="tpage">
      <div className="tbar"><Logo small /></div>
      <div className="tbody">
        <div className="card"><div className="in">
          <h2 className="sech">{s0.client}</h2>
          <p style={{ margin: 0 }}><b>{seriesWhen(days.length ? days : all)}</b></p>
          <p style={{ margin: 0 }}>{s0.site}, {s0.site_postcode}</p>
          <p style={{ margin: 0 }}>£{Number(s0.pay_rate).toFixed(2)}/hr · {shiftHours(s0).toFixed(1)} hrs a day · {s0.job_type}</p>
          {(s0.ppe ?? []).length > 0 && <p style={{ margin: 0 }}>You need: {(s0.ppe as string[]).join(', ').toLowerCase()}</p>}
          {(s0.duties ?? []).length > 0 && <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{(s0.duties as string[]).map((d) => <li key={d}>{d}</li>)}</ul>}
        </div></div>
        {days.length ? <WeekLinkForm seriesId={params.id} /> : <div className="state"><div className="badge mute">!</div><div className="big">This shift has closed</div><p>Keep an eye on your texts for more shifts.</p></div>}
      </div>
    </main>
  );
}
