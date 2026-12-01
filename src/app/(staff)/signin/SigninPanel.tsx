import Link from 'next/link';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fmtDateTime } from '@/lib/format';
import { poolForShift, shiftTimes, emailList, clock } from '@/lib/signinSheet';
import { SendSigninButton, SheetToggle, EditEntry } from './SigninControls';

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; signin_sheet?: boolean };

/** On the shift page: the sign-in sheet's status, who's signed in, send now, download. */
export async function SigninPanel({ supabase, shift, booked }: { supabase: SupabaseClient; shift: Shift; booked: { tempId: string; name: string }[] }) {
  const [{ data: sheet, error }, { data: ents }, pool] = await Promise.all([
    supabase.from('signin_sheets').select('prealert_sent_at,prealert_to,final_sent_at,final_to,last_error').eq('shift_id', shift.id).maybeSingle(),
    supabase.from('signin_entries').select('id,name,temp_id,in_at,out_at,break_mins,edited_at').eq('shift_id', shift.id),
    poolForShift(supabase, shift).catch(() => null),
  ]);
  if (error || shift.signin_sheet === undefined) return <section className="panel"><h2>Sign-in sheet</h2><p className="note">Run <b>supabase/2026-11-29-signin-sheets.sql</b> in Supabase to switch on digital sign-in sheets.</p></section>;
  if (!shift.signin_sheet) return (
    <section className="panel">
      <h2>Sign-in sheet</h2>
      <p className="note" style={{ marginTop: 0 }}>This shift doesn’t have a sign-in sheet. Add one for bigger sites: names go on as people are booked, and workers sign in and out on the site tablet.</p>
      <SheetToggle shiftId={shift.id} on={false} />
    </section>
  );
  type E = { id: string; name: string | null; temp_id: string | null; in_at: string | null; out_at: string | null; break_mins: number | null; edited_at: string | null };
  const allE = (ents ?? []) as E[];
  const byTemp = new Map(allE.filter((e) => e.temp_id).map((e) => [e.temp_id as string, e]));
  // Booked people, then anyone the site supervisor wrote on by hand.
  const rows = [...booked.map((b) => ({ key: b.tempId, name: b.name, e: byTemp.get(b.tempId), onSite: false })), ...allE.filter((e) => !e.temp_id).map((e) => ({ key: `w:${e.id}`, name: e.name ?? '', e, onSite: true }))];
  const to = emailList(pool?.signin_emails);
  const { start } = shiftTimes(shift);
  const preAt = new Date(start.getTime() - 120 * 6e4);
  const inCount = rows.filter((r) => r.e?.in_at).length, outCount = rows.filter((r) => r.e?.out_at).length;

  return (
    <section className="panel">
      <h2>Sign-in sheet</h2>
      {!pool ? <p className="note">This site gets its settings once someone is booked on a shift here (on its Pools page).</p>
        : <p className="note" style={{ marginTop: 0 }}>Nothing is sent automatically: check each sheet and send it yourself. {to.length ? <>Usual contacts: {to.join(', ')} (<Link href={`/pools/${pool.id}`}>change</Link>).</> : <>Add the client’s usual emails on the <Link href={`/pools/${pool.id}`}>site’s Pools page</Link> so they’re filled in for you.</>}</p>}
      <div className="tablewrap"><table className="cards">
        <tbody>
          <tr><td><b>Pre-alert</b></td><td>{sheet?.prealert_sent_at ? <span className="pill ok">Sent {fmtDateTime(sheet.prealert_sent_at)}</span> : Date.now() >= preAt.getTime() ? <span className="pill warn">Pre-alert due: check and send</span> : <span className="pill mute">Due {fmtDateTime(preAt.toISOString())}</span>}</td></tr>
          <tr><td><b>On site</b></td><td>{inCount} of {rows.length} signed in · {outCount} signed out</td></tr>
          <tr><td><b>Completed sheet</b></td><td>{sheet?.final_sent_at ? <span className="pill ok">Sent {fmtDateTime(sheet.final_sent_at)}</span> : inCount > 0 && inCount === outCount ? <span className="pill warn">Ready to check and send</span> : <span className="pill mute">Not sent: send it once everyone has signed out</span>}</td></tr>
        </tbody>
      </table></div>
      {sheet?.last_error && <p className="alert bad" style={{ marginTop: 8 }}>{sheet.last_error}</p>}
      {rows.length > 0 && (
        <div className="tablewrap" style={{ marginTop: 8 }}><table className="cards">
          <thead><tr><th>Name</th><th>In</th><th>Out</th><th>Break</th><th></th></tr></thead>
          <tbody>{rows.map((b) => { const e = b.e; return (
            <tr key={b.key}><td><b>{b.name}</b>{b.onSite && <> <span className="pill warn">Added on site</span></>}</td><td data-l="In">{clock(e?.in_at ?? null) || '–'}</td><td data-l="Out">{clock(e?.out_at ?? null) || '–'}</td><td data-l="Break">{e?.break_mins != null ? `${e.break_mins} min` : '–'}{e?.edited_at && <> <span className="pill mute" title="Corrected by the office">Corrected</span></>}</td>
              <td><EditEntry shiftId={shift.id} rowKey={b.key} name={b.name} inTime={clock(e?.in_at ?? null)} outTime={clock(e?.out_at ?? null)} breakMins={e?.break_mins != null ? String(e.break_mins) : ''} /></td></tr>
          ); })}</tbody>
        </table></div>
      )}
      <div className="btnrow" style={{ marginTop: 10 }}>
        <Link className="btn ghost small" href={`/signin/${shift.id}`}>Open sign-in sheet</Link>
        <Link className="btn ghost small" href={`/signin/${shift.id}/view`}>View sheet</Link>
        <a className="btn ghost small" href={`/api/signin/${shift.id}?dl=1`}>Download PDF</a>
        <a className="btn ghost small" href={`/api/signin/${shift.id}?f=xlsx`}>Download Excel</a>
        {rows.length > 0 && <SendSigninButton shiftId={shift.id} kind="prealert" emails={to.join(', ')} sentTo={sheet?.prealert_to} label={sheet?.prealert_sent_at ? 'Resend pre-alert' : 'Send pre-alert now'} />}
        {inCount > 0 && <SendSigninButton shiftId={shift.id} kind="final" emails={to.join(', ')} sentTo={sheet?.final_to} label={sheet?.final_sent_at ? 'Resend completed sheet' : 'Check and send completed sheet'} />}
        <SheetToggle shiftId={shift.id} on />
      </div>
    </section>
  );
}
