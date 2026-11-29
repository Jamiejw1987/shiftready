import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { ampm, clock, shiftTimes, poolForShift, emailList, PRE_ALERT_MINS } from '@/lib/signinSheet';
import { SendSigninButton, EditEntry } from './SigninControls';
import { AutoRefresh } from '../shifts/[id]/BoardActions';
import { AddToShift } from '../shifts/[id]/AddToShift';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign-ins | ShiftReady' };

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; heads: number };
type Offer = { shift_id: string; temp_id: string; temps: { first_name: string; last_name: string } | null };
type Entry = { id: string; name: string | null; shift_id: string; temp_id: string | null; in_at: string | null; out_at: string | null; break_mins: number | null; travel: string | null; edited_at: string | null };

const day = (offset: number) => new Date(Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' }) + 'T12:00:00Z') + offset * 864e5).toISOString().slice(0, 10);

/**
 * Live sign-ins: every shift from last night to tomorrow, with its sign-in sheet as it stands.
 * Names go on as people are booked; times appear as they sign in and out on the site tablet. Refreshes every 15 seconds.
 */
export default async function SigninsPage() {
  const { supabase } = await requireStaff();
  const { data: sRaw } = await supabase.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,heads')
    .in('shift_date', [day(-1), day(0), day(1)]).neq('status', 'cancelled').eq('signin_sheet', true).order('shift_date').order('start_time');
  const now = Date.now();
  // Last night's shifts only while they're still running or just finished.
  const shifts = ((sRaw ?? []) as Shift[]).filter((s) => s.shift_date !== day(-1) || shiftTimes(s).end.getTime() > now - 6 * 3600e3);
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
  const withPeople = shifts.filter((s) => offers.some((o) => o.shift_id === s.id) || allEntries.some((e) => e.shift_id === s.id));

  const state = (s: Shift) => {
    const { start, end } = shiftTimes(s);
    return now < start.getTime() ? 'upcoming' : now < end.getTime() ? 'live' : 'done';
  };
  const order = { live: 0, upcoming: 1, done: 2 } as const;
  withPeople.sort((a, b) => order[state(a)] - order[state(b)]);
  // Each site's usual contacts, to start the send box with.
  const contacts = new Map(await Promise.all(withPeople.map(async (s) => [s.id, emailList((await poolForShift(supabase, s).catch(() => null))?.signin_emails).join(', ')] as const)));

  return (
    <>
      <AutoRefresh seconds={15} />
      <section className="panel">
        <h1>Sign-ins</h1>
        <p className="lede">Each shift’s sign-in sheet as it stands. Names go on as people are booked, and sign in and sign out times appear here as they happen on the site tablet. Nothing is sent automatically: check and send the pre-alert (flagged 2 hours before), and the completed sheet once everyone has signed out, to whoever you choose. Updates every 15 seconds.</p>
        {error && <p className="alert">Run <b>supabase/2026-11-29-signin-sheets.sql</b> in Supabase to switch on sign-in sheets.</p>}
        {!withPeople.length && <p className="note">No shifts with a sign-in sheet from last night to tomorrow have anyone booked yet. Tick “Include a sign-in sheet” when you create a shift, or on the shift’s page.</p>}
      </section>

      {withPeople.map((s) => {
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
          <section key={s.id} className="panel">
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
                {sh?.final_sent_at ? <span className="pill ok">Completed sheet sent {fmtDateTime(sh.final_sent_at)}</span> : ins > 0 && ins === outs ? <span className="pill warn">Ready to check and send</span> : null}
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
        );
      })}
    </>
  );
}
