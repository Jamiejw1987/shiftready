import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/auth';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { ampm, clock, shiftTimes, poolForShift, emailList, PRE_ALERT_MINS } from '@/lib/signinSheet';
import { SendSigninButton, EditEntry, SheetToggle, OffSheetButton } from '../SigninControls';
import { AutoRefresh } from '../../shifts/[id]/BoardActions';
import { AddToShift } from '../../shifts/[id]/AddToShift';
import { ClockPanel } from '../../pools/[id]/ClockPanel';
import { EmailTimesheet } from '../../hours/HoursControls';
import { qrSvg, clockUrl } from '@/lib/clockPoster';
import { mondayOf, weekLabel } from '@/lib/poolWeek';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign-in sheet | ShiftReady' };

type Offer = { temp_id: string; temps: { first_name: string; last_name: string } | null };
type Entry = { id: string; name: string | null; temp_id: string | null; in_at: string | null; out_at: string | null; break_mins: number | null; travel: string | null; edited_at: string | null; removed_at?: string | null; removed_note?: string | null };

/** One sign-in sheet: everyone on it, live times, corrections, send, last-minute adds. Refreshes every 15 seconds. */
export default async function SheetPage({ params }: { params: { shiftId: string } }) {
  const { supabase } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,heads,status,signin_sheet').eq('id', params.shiftId).maybeSingle();
  if (!s) notFound();
  const [{ data: oRaw }, { data: eRaw }, { data: sh }, pool] = await Promise.all([
    supabase.from('offers').select('temp_id,temps(first_name,last_name)').eq('shift_id', s.id).eq('status', 'accepted'),
    supabase.from('signin_entries').select('*').eq('shift_id', s.id),
    supabase.from('signin_sheets').select('prealert_sent_at,prealert_to,final_sent_at,final_to,last_error').eq('shift_id', s.id).maybeSingle(),
    poolForShift(supabase, s).catch(() => null),
  ]);
  const now = Date.now();
  const { start, end } = shiftTimes(s);
  const st = now < start.getTime() ? 'upcoming' : now < end.getTime() ? 'live' : 'done';
  const entries = (eRaw ?? []) as Entry[];
  const byTemp = new Map(entries.filter((e) => e.temp_id).map((e) => [e.temp_id as string, e]));
  const all = ((oRaw ?? []) as unknown as Offer[]).filter((o) => o.temps)
    .map((o) => ({ id: o.temp_id, name: `${o.temps!.first_name} ${o.temps!.last_name}`, e: byTemp.get(o.temp_id), onSite: false }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Taken off as not coming: still booked, but not on the client's sheet.
  const offSheet = all.filter((p) => p.e?.removed_at);
  const people = all.filter((p) => !p.e?.removed_at);
  const booked = people.length;
  // Written on by the site supervisor: not booked in ShiftReady.
  const walkIns = entries.filter((e) => !e.temp_id).map((e) => ({ id: `w:${e.id}`, name: e.name ?? '', e, onSite: true }));
  people.push(...walkIns);
  const ins = people.filter((p) => p.e?.in_at).length, outs = people.filter((p) => p.e?.out_at).length;
  const contacts = emailList(pool?.signin_emails).join(', ');
  const cancelled = s.status === 'cancelled';
  // The site's QR poster and weekly timesheet, so both can be done from here (skipped quietly before the QR SQL is run).
  const { data: ck, error: ckErr } = pool ? await supabase.from('pools').select('clock_code,clock_label,clock_radius_m').eq('id', pool.id).maybeSingle() : { data: null, error: null };
  const clockSvg = ck?.clock_code ? await qrSvg(ck.clock_code) : null;
  const week = mondayOf(s.shift_date);
  const siteLabel = pool?.signin_name || `${s.client} ${s.site}`;

  return (
    <>
      <AutoRefresh seconds={15} />
      <section className="panel">
        <p className="note" style={{ margin: '0 0 6px' }}><Link href={`/signin?d=${s.shift_date}`}>← All sign-in sheets for {fmtDate(s.shift_date)}</Link> · <Link href={`/shifts/${s.id}`}>Shift page</Link></p>
        <div className="bar" style={{ marginTop: 0 }}>
          <span>
            <h1 style={{ margin: 0 }}>{s.client} · {s.site}</h1>
            <span className="note">{fmtDate(s.shift_date)} · {ampm(s.start_time)} to {ampm(s.end_time)} · {booked}/{s.heads} booked{walkIns.length ? ` + ${walkIns.length} added on site` : ''}</span>
          </span>
          <span className="btnrow">
            {cancelled ? <span className="pill bad">Shift cancelled</span> : st === 'live' ? <span className="pill blue">On now</span> : st === 'upcoming' ? <span className="pill mute">Not started</span> : <span className="pill mute">Finished</span>}
            <span className="pill ok">{ins} in · {outs} out</span>
            {sh?.prealert_sent_at ? <span className="pill mute">Pre-alert sent {fmtDateTime(sh.prealert_sent_at)}</span>
              : st !== 'done' && now >= start.getTime() - PRE_ALERT_MINS * 6e4 ? <span className="pill warn">Pre-alert due</span> : null}
            {sh?.final_sent_at ? <span className="pill ok">Submitted {fmtDateTime(sh.final_sent_at)}{sh.final_to ? ` to ${sh.final_to}` : ''}</span> : ins > 0 && ins === outs ? <span className="pill warn">Ready to check and send</span> : null}
          </span>
        </div>
        {!s.signin_sheet && <p className="alert" style={{ marginTop: 10 }}>This shift doesn’t have a sign-in sheet switched on, so it isn’t on the site tablet. <SheetToggle shiftId={s.id} on={false} /></p>}
        {sh?.last_error && <p className="alert bad">{sh.last_error}</p>}
        <div className="btnrow" style={{ marginTop: 10 }}>
          <Link className="btn ghost small" href={`/signin/${s.id}/view`}>View sheet</Link>
          <a className="btn ghost small" href={`/api/signin/${s.id}?dl=1`}>Download PDF</a>
          <a className="btn ghost small" href={`/api/signin/${s.id}?f=xlsx`}>Download Excel</a>
          {people.length > 0 && <SendSigninButton shiftId={s.id} kind="prealert" emails={contacts} sentTo={sh?.prealert_to} label={sh?.prealert_sent_at ? 'Resend pre-alert' : 'Check and send pre-alert'} />}
          {ins > 0 && <SendSigninButton shiftId={s.id} kind="final" emails={contacts} sentTo={sh?.final_to} label={sh?.final_sent_at ? 'Resend completed sheet' : 'Check and send completed sheet'} />}
        </div>
      </section>

      <section className="panel">
        <h2>On the sheet <span className="note">({people.length})</span></h2>
        {!people.length && <p className="note">Nobody is booked yet. Names go on as people are booked.</p>}
        {people.length > 0 && (
          <div className="tablewrap"><table className="cards">
            <thead><tr><th>Name</th><th>In</th><th>Out</th><th>Break</th><th>Travel</th><th></th></tr></thead>
            <tbody>{people.map((p) => (
              <tr key={p.id}>
                <td><b>{p.name}</b>{p.onSite && <> <span className="pill warn">Added on site</span></>}</td>
                <td data-l="In">{p.e?.in_at ? clock(p.e.in_at) : st === 'upcoming' ? '–' : <span className="pill warn">Not in</span>}</td>
                <td data-l="Out">{p.e?.out_at ? clock(p.e.out_at) : p.e?.in_at ? <span className="pill blue">On site</span> : '–'}</td>
                <td data-l="Break">{p.e?.break_mins != null ? `${p.e.break_mins} min` : '–'}</td>
                <td data-l="Travel">{p.e?.travel ?? '–'}{p.e?.edited_at && <> <span className="pill mute">Corrected</span></>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{!p.onSite && !p.e?.in_at && <OffSheetButton shiftId={s.id} tempId={p.id} off={false} />}{' '}{st !== 'upcoming' && <EditEntry shiftId={s.id} rowKey={p.id} name={p.name} inTime={clock(p.e?.in_at ?? null)} outTime={clock(p.e?.out_at ?? null)} breakMins={p.e?.break_mins != null ? String(p.e.break_mins) : ''} />}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {offSheet.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <h3 style={{ margin: '0 0 6px' }}>Taken off the sheet <span className="note">({offSheet.length}): still booked, not sent to the client</span></h3>
            <div className="tablewrap"><table className="cards"><tbody>{offSheet.map((p) => (
              <tr key={p.id}><td><s>{p.name}</s><br /><span className="note">{p.e?.removed_note ?? 'Taken off the sheet'}</span></td>
                <td style={{ textAlign: 'right' }}><OffSheetButton shiftId={s.id} tempId={p.id} off /></td></tr>
            ))}</tbody></table></div>
          </div>
        )}
        {st !== 'done' && !cancelled && (
          <details style={{ marginTop: 10 }}><summary className="note" style={{ cursor: 'pointer' }}>+ Add someone last minute</summary>
            <AddToShift id={s.id} full={all.length >= s.heads} lastMinute />
          </details>
        )}
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Weekly timesheet <span className="note">w/c {weekLabel(week)}</span></h2>
        {pool ? <>
          <p className="note" style={{ marginTop: 0 }}>The standard Staff Selection UK timesheet for {siteLabel}: everyone’s times and hours at this site, Monday to Sunday this week.</p>
          <div className="btnrow">
            <a className="btn blue" href={`/api/hours/timesheet?site=${pool.id}&w=${week}`} target="_blank" rel="noreferrer">Download timesheet (PDF)</a>
            <a className="btn ghost" href={`/api/hours/timesheet?site=${pool.id}&w=${week}&f=xlsx`}>Download timesheet (Excel)</a>
            <EmailTimesheet siteId={pool.id} week={week} emails={pool.signin_emails ?? ''} />
            <Link className="btn ghost small" href={`/hours/${pool.id}?w=${week}`}>Hours for this site</Link>
          </div>
        </> : <p className="note">This shift isn’t linked to a site pool yet, so there’s no weekly timesheet or QR code for it.</p>}
      </section>

      {pool && <section className="panel">
        {ckErr
          ? <p className="note">Run <b>supabase/2026-12-03c-qr-clock.sql</b> in Supabase to switch on QR clock-in for this site.</p>
          : <ClockPanel poolId={pool.id} on={!!ck?.clock_code} svg={clockSvg} label={ck?.clock_label ?? ''} defaultLabel={siteLabel}
              radius={ck?.clock_radius_m ?? 300} emails={pool.signin_emails ?? ''} url={ck?.clock_code ? clockUrl(ck.clock_code) : null} />}
      </section>}
    </>
  );
}
