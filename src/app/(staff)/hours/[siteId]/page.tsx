import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/auth';
import { loadSites, loadHours, sum, fmtH, type HourRow } from '@/lib/hours';
import { londonNow, mondayOf, addDays, weekLabel } from '@/lib/poolWeek';
import { clock } from '@/lib/signinSheet';
import { EmailTimesheet } from '../HoursControls';

export const dynamic = 'force-dynamic';
const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** One site's week: each worker's clock-ins Monday to Sunday, with the timesheet to download or send. */
export default async function SiteHours({ params, searchParams }: { params: { siteId: string }; searchParams: { w?: string } }) {
  const { supabase } = await requireStaff();
  const sites = await loadSites(supabase);
  const site = sites.find((s) => s.id === params.siteId);
  if (!site) notFound();
  const thisWeek = mondayOf(londonNow().date);
  const week = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? mondayOf(searchParams.w!) : thisWeek;
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const rows = (await loadHours(supabase, week, days[6], sites)).filter((r) => r.poolId === site.id);
  const { data: si } = await supabase.from('pools').select('signin_emails').eq('id', site.id).maybeSingle();
  const workers = new Map<string, HourRow[]>();
  for (const r of rows) { const k = r.tempId ?? `n:${r.name}`; workers.set(k, [...(workers.get(k) ?? []), r]); }
  const list = [...workers.values()].sort((a, b) => a[0].name.localeCompare(b[0].name));

  return (
    <section className="panel">
      <p className="note" style={{ margin: '0 0 6px' }}><Link href={`/hours?w=${week}`}>← Hours</Link></p>
      <h1 style={{ marginBottom: 4 }}>{site.label}</h1>
      <div className="btnrow" style={{ justifyContent: 'space-between', margin: '8px 0 12px' }}>
        <span className="btnrow">
          <Link className="chip" href={`/hours/${site.id}?w=${addDays(week, -7)}`}>←</Link>
          <b>{weekLabel(week)}</b>
          {week < thisWeek && <Link className="chip" href={`/hours/${site.id}?w=${addDays(week, 7)}`}>→</Link>}
        </span>
        <span><b style={{ fontSize: 22 }}>{fmtH(sum(rows))}</b> <span className="note">hours · {list.length} people</span></span>
      </div>
      <div className="tablewrap"><table>
        <thead><tr><th>Name</th>{days.map((d, i) => <th key={d}>{DAY[i]} {Number(d.slice(8))}</th>)}<th>Total</th></tr></thead>
        <tbody>
          {list.map((rs) => <tr key={rs[0].tempId ?? rs[0].name}>
            <td><b>{rs[0].tempId ? <Link href={`/temps/${rs[0].tempId}`}>{rs[0].name}</Link> : rs[0].name}</b></td>
            {days.map((d) => { const r = rs.find((x) => x.date === d); return <td key={d} style={{ whiteSpace: 'nowrap', fontSize: 13 }}>
              {r ? <>
                {r.inPhoto ? <a href={`/api/clock/photo?entry=${r.entryId}&which=in`} target="_blank" rel="noreferrer" title="Clock-in selfie">{clock(r.inAt)}</a> : clock(r.inAt)}
                {' - '}
                {r.outAt ? (r.outPhoto ? <a href={`/api/clock/photo?entry=${r.entryId}&which=out`} target="_blank" rel="noreferrer" title="Clock-out selfie">{clock(r.outAt)}</a> : clock(r.outAt)) : <span className="pill warn">not out</span>}
                <br /><b>{r.hours != null ? `${fmtH(r.hours)} hrs` : ''}</b>{r.flag && !r.flagCleared && <span className="pill warn" title={r.flag} style={{ marginLeft: 4 }}>!</span>}
              </> : <span className="note">-</span>}
            </td>; })}
            <td className="num"><b>{fmtH(sum(rs))}</b></td>
          </tr>)}
          {!list.length && <tr><td colSpan={9} className="note">No clock-ins this week.</td></tr>}
        </tbody>
      </table></div>
      <p className="note">Tap a time to see that selfie. ! = flagged, check it under Hours.</p>
      <div className="btnrow" style={{ marginTop: 12 }}>
        <a className="btn blue" href={`/api/hours/timesheet?site=${site.id}&w=${week}`} target="_blank" rel="noreferrer">Timesheet (PDF)</a>
        <a className="btn ghost" href={`/api/hours/timesheet?site=${site.id}&w=${week}&f=xlsx`}>Timesheet (Excel)</a>
        <EmailTimesheet siteId={site.id} week={week} emails={si?.signin_emails ?? ''} />
      </div>
      <p className="note">The timesheet is the standard Staff Selection UK one: client, site, week commencing, and each person’s times and hours. Nothing is sent unless you send it.</p>
    </section>
  );
}
