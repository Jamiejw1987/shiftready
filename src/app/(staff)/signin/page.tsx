import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { ampm, clock, shiftTimes, poolForShift, emailList, PRE_ALERT_MINS } from '@/lib/signinSheet';
import { SendSigninButton, EditEntry, SheetToggle } from './SigninControls';
import { AutoRefresh } from '../shifts/[id]/BoardActions';
import { AddToShift } from '../shifts/[id]/AddToShift';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign-ins | ShiftReady' };

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; heads: number };
type Offer = { shift_id: string; temp_id: string; temps: { first_name: string; last_name: string } | null };
type Entry = { id: string; name: string | null; shift_id: string; temp_id: string | null; in_at: string | null; out_at: string | null; break_mins: number | null; travel: string | null; edited_at: string | null };

const todayLondon = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const shiftDay = (d: string, by: number) => new Date(Date.parse(d + 'T12:00:00Z') + by * 864e5).toISOString().slice(0, 10);
const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));

/**
 * All sign-in sheets, one day at a time (by the shift's date): open sheets first, then submitted ones
 * (the completed sheet has been sent to the client). Names go on as people are booked; times appear as they
 * sign in and out on the site tablet. Refreshes every 15 seconds.
 */
export default async function SigninsPage({ searchParams }: { searchParams: { d?: string } }) {
  const { supabase } = await requireStaff();
  const today = todayLondon();
  const date = isDate(searchParams.d) ? searchParams.d! : today;
  const { data: sRaw } = await supabase.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,heads')
    .eq('shift_date', date).neq('status', 'cancelled').eq('signin_sheet', true).order('start_time');
  const now = Date.now();
  const shifts = (sRaw ?? []) as Shift[];
  // That day's shifts without a sheet, so one can be added to a shift that's already made.
  const { data: noSheetRaw } = await supabase.from('shifts').select('id,client,site,start_time,end_time,heads')
    .eq('shift_date', date).neq('status', 'cancelled').eq('signin_sheet', false).order('client').order('start_time');
  const noSheet = (noSheetRaw ?? []) as { id: string; client: string; site: string; start_time: string; end_time: string; heads: number }[];
  const ids = shifts.map((s) => s.id);
  const [{ data: oRaw }, { data: eRaw, error }, { data: sheets }] = ids.length
    ? await Promise.all([
        supabase.from('offers').select('shift_id,temp_id,temps(first_name,last_name)').in('shift_id', ids).eq('status', 'accepted'),
        supabase.from('signin_entries').select('id,name,shift_id,temp_id,in_at,out_at,break_mins,travel,edited_at').in('shift_id', ids),
        supabase.from('signin_sheets').select('shift_id,prealert_sent_at,prealert_to,final_sent_at,final_to,last_error').in('shift_id', ids),
      ])
    : [{ data: [] }, { data: [], error: null }, { data: [] }];
  const offers = (oRaw ?? []) as unknown as Offer[];
  const allEntries = (eRaw ?? []) as Entry[];
  const entries = new Map(allEntries.filter((e) => e.temp_id).map((e) => [`${e.shift_id}:${e.temp_id}`, e]));
  const sheet = new Map((sheets ?? []).map((x) => [x.shift_id as string, x as { prealert_sent_at: string | null; prealert_to: string | null; final_sent_at: string | null; final_to: string | null; last_error: string | null }]));
  const withPeople = [...shifts];

  const state = (s: Shift) => {
    const { start, end } = shiftTimes(s);
    return now < start.getTime() ? 'upcoming' : now < end.getTime() ? 'live' : 'done';
  };
  const order = { live: 0, upcoming: 1, done: 2 } as const;
  const submitted = (s: Shift) => !!sheet.get(s.id)?.final_sent_at;
  withPeople.sort((a, b) => Number(submitted(a)) - Number(submitted(b)) || order[state(a)] - order[state(b)]);
  const openCount = withPeople.filter((s) => !submitted(s)).length, sentCount = withPeople.length - openCount;
  const firstSent = withPeople.findIndex(submitted);
  const nice = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  // Each site's usual contacts, to start the send box with.
  const contacts = new Map(await Promise.all(withPeople.map(async (s) => [s.id, emailList((await poolForShift(supabase, s).catch(() => null))?.signin_emails).join(', ')] as const)));

  return (
    <>
      <AutoRefresh seconds={15} />
      <section className="panel">
        <h1>Sign-in sheets</h1>
        <p className="lede">Every sign-in sheet for the day, open ones first, then submitted ones (completed sheet sent to the client). Names go on as people are booked, and times appear as people sign in and out on the site tablet. Nothing is sent automatically. Updates every 15 seconds.</p>
        <form className="btnrow" action="/signin" method="get" style={{ marginBottom: 8 }}>
          <Link className="btn ghost small" href={`/signin?d=${shiftDay(date, -1)}`} aria-label="Previous day">← Previous day</Link>
          <label className="l" htmlFor="d" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Day <input id="d" type="date" name="d" defaultValue={date} style={{ width: 170 }} /></label>
          <button className="btn small">Show</button>
          <Link className="btn ghost small" href={`/signin?d=${shiftDay(date, 1)}`} aria-label="Next day">Next day →</Link>
          {date !== today && <Link className="btn ghost small" href="/signin">Today</Link>}
        </form>
        <p className="note" style={{ margin: 0 }}><b>{nice(date)}</b>{date === today ? ' (today)' : ''}: {openCount} open · {sentCount} submitted{date === today ? '. Last night’s shifts are under yesterday.' : ''}</p>
        {error && <p className="alert">Run <b>supabase/2026-11-29-signin-sheets.sql</b> in Supabase to switch on sign-in sheets.</p>}
        {!withPeople.length && <p className="note">No shifts with a sign-in sheet on this day yet.{noSheet.length ? ' Add one to a shift below.' : ' Tick “Include a sign-in sheet” when you create a shift.'}</p>}
        {noSheet.length > 0 && (
          <details open={!withPeople.length} style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer' }}><b>+ Add a sign-in sheet to a shift already made</b> <span className="note">({noSheet.length} on this day without one)</span></summary>
            <div className="tablewrap" style={{ marginTop: 8 }}><table className="cards">
              <tbody>{noSheet.map((x) => (
                <tr key={x.id}>
                  <td><b><Link href={`/shifts/${x.id}`}>{x.client} · {x.site}</Link></b><br /><span className="note">{ampm(x.start_time)} to {ampm(x.end_time)} · {x.heads} needed</span></td>
                  <td style={{ textAlign: 'right' }}><SheetToggle shiftId={x.id} on={false} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          </details>
        )}
      </section>

      {withPeople.map((s, idx) => {
        const st = state(s), sh = sheet.get(s.id);
        const people = offers.filter((o) => o.shift_id === s.id && o.temps)
          .map((o) => ({ id: o.temp_id, name: `${o.temps!.first_name} ${o.temps!.last_name}`, e: entries.get(`${s.id}:${o.temp_id}`), onSite: false }))
          .sort((a, b) => a.name.localeCompare(b.name));
        // Written on by the site supervisor: not booked in ShiftReady.
        const walkIns = allEntries.filter((e) => e.shift_id === s.id && !e.temp_id).map((e) => ({ id: `w:${e.id}`, name: e.name ?? '', e, onSite: true }));
        const booked = people.length;
        people.push(...walkIns);
        const ins = people.filter((p) => p.e?.in_at).length, outs = people.filter((p) => p.e?.out_at).length;
        return (
          <div key={s.id} style={{ display: 'contents' }}>
          {idx === 0 && openCount > 0 && <h2 className="sech" style={{ margin: '4px 0 0' }}>Open <span className="note">({openCount})</span></h2>}
          {idx === firstSent && <h2 className="sech" style={{ margin: '8px 0 0' }}>Submitted <span className="note">({sentCount})</span></h2>}
          <section className="panel">
            <div className="bar" style={{ marginTop: 0 }}>
              <span>
                <b style={{ fontSize: 18 }}><Link href={`/shifts/${s.id}`}>{s.client} · {s.site}</Link></b><br />
                <span className="note">{fmtDate(s.shift_date)} · {ampm(s.start_time)} to {ampm(s.end_time)} · {booked}/{s.heads} booked{walkIns.length ? ` + ${walkIns.length} added on site` : ''}</span>
              </span>
              <span className="btnrow">
                {st === 'live' ? <span className="pill blue">On now</span> : st === 'upcoming' ? <span className="pill mute">Not started</span> : <span className="pill mute">Finished</span>}
                <span className="pill ok">{ins} in · {outs} out</span>
                {sh?.prealert_sent_at ? <span className="pill mute">Pre-alert sent {fmtDateTime(sh.prealert_sent_at)}</span>
                  : st !== 'done' && now >= shiftTimes(s).start.getTime() - PRE_ALERT_MINS * 6e4 ? <span className="pill warn">Pre-alert due</span> : null}
                {sh?.final_sent_at ? <span className="pill ok">Submitted {fmtDateTime(sh.final_sent_at)}{sh.final_to ? ` to ${sh.final_to}` : ''}</span> : ins > 0 && ins === outs ? <span className="pill warn">Ready to check and send</span> : null}
                <a className="btn ghost small" href={`/api/signin/${s.id}`} target="_blank" rel="noreferrer">Sheet PDF</a>
              </span>
            </div>
            {sh?.last_error && <p className="alert bad">{sh.last_error}</p>}
            <div className="tablewrap"><table className="cards">
              <thead><tr><th>Name</th><th>In</th><th>Out</th><th>Break</th><th>Travel</th><th></th></tr></thead>
              <tbody>{people.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b>{p.onSite && <> <span className="pill warn">Added on site</span></>}</td>
                  <td data-l="In">{p.e?.in_at ? clock(p.e.in_at) : st === 'upcoming' ? '–' : <span className="pill warn">Not in</span>}</td>
                  <td data-l="Out">{p.e?.out_at ? clock(p.e.out_at) : p.e?.in_at ? <span className="pill blue">On site</span> : '–'}</td>
                  <td data-l="Break">{p.e?.break_mins != null ? `${p.e.break_mins} min` : '–'}</td>
                  <td data-l="Travel">{p.e?.travel ?? '–'}{p.e?.edited_at && <> <span className="pill mute">Corrected</span></>}</td>
                  <td>{st !== 'upcoming' && <EditEntry shiftId={s.id} rowKey={p.id} name={p.name} inTime={clock(p.e?.in_at ?? null)} outTime={clock(p.e?.out_at ?? null)} breakMins={p.e?.break_mins != null ? String(p.e.break_mins) : ''} />}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <div className="btnrow" style={{ marginTop: 10 }}>
              {st !== 'done' && <SendSigninButton shiftId={s.id} kind="prealert" emails={contacts.get(s.id) ?? ''} sentTo={sh?.prealert_to} label={sh?.prealert_sent_at ? 'Resend pre-alert' : 'Check and send pre-alert'} />}
              {ins > 0 && <SendSigninButton shiftId={s.id} kind="final" emails={contacts.get(s.id) ?? ''} sentTo={sh?.final_to} label={sh?.final_sent_at ? 'Resend completed sheet' : 'Check and send completed sheet'} />}
            </div>
            {st !== 'done' && (
              <details><summary className="note" style={{ cursor: 'pointer', marginTop: 10 }}>+ Add someone last minute</summary>
                <AddToShift id={s.id} full={booked >= s.heads} lastMinute />
              </details>
            )}
          </section>
          </div>
        );
      })}
    </>
  );
}
