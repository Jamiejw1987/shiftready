import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { fmtDateTime } from '@/lib/format';
import { ampm, shiftTimes, PRE_ALERT_MINS } from '@/lib/signinSheet';
import { SheetToggle } from './SigninControls';
import { AutoRefresh } from '../shifts/[id]/BoardActions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign-in sheets | ShiftReady' };

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; heads: number };
type Filter = 'all' | 'open' | 'sent';

const todayLondon = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const shiftDay = (d: string, by: number) => new Date(Date.parse(d + 'T12:00:00Z') + by * 864e5).toISOString().slice(0, 10);
const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));

/**
 * All sign-in sheets for a day (by the shift's date), as blocks: tap one to open the sheet.
 * Open sheets first, then submitted ones (completed sheet sent to the client). Search by client or site, filter
 * open/submitted. Refreshes every 15 seconds.
 */
export default async function SigninsPage({ searchParams }: { searchParams: { d?: string; q?: string; f?: string } }) {
  const { supabase } = await requireStaff();
  const today = todayLondon();
  const date = isDate(searchParams.d) ? searchParams.d! : today;
  const q = (searchParams.q ?? '').trim().slice(0, 60);
  const filter: Filter = searchParams.f === 'open' || searchParams.f === 'sent' ? searchParams.f : 'all';
  const now = Date.now();

  const [{ data: sRaw }, { data: noSheetRaw }] = await Promise.all([
    supabase.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,heads').eq('shift_date', date).neq('status', 'cancelled').eq('signin_sheet', true).order('start_time'),
    supabase.from('shifts').select('id,client,site,start_time,end_time,heads').eq('shift_date', date).neq('status', 'cancelled').eq('signin_sheet', false).order('client').order('start_time'),
  ]);
  const shifts = (sRaw ?? []) as Shift[];
  const noSheet = (noSheetRaw ?? []) as { id: string; client: string; site: string; start_time: string; end_time: string; heads: number }[];
  const ids = shifts.map((s) => s.id);
  // Counts only: names are on each sheet's own page.
  // removed_at needs the not-coming SQL; fall back to the older columns until it's run.
  const entriesQ = async () => {
    const r = await supabase.from('signin_entries').select('shift_id,temp_id,in_at,out_at,removed_at').in('shift_id', ids);
    return r.error ? supabase.from('signin_entries').select('shift_id,temp_id,in_at,out_at').in('shift_id', ids) : r;
  };
  const [{ data: oRaw }, { data: eRaw, error }, { data: sheets }] = ids.length
    ? await Promise.all([
        supabase.from('offers').select('shift_id').in('shift_id', ids).eq('status', 'accepted'),
        entriesQ(),
        supabase.from('signin_sheets').select('shift_id,prealert_sent_at,final_sent_at,final_to,last_error').in('shift_id', ids),
      ])
    : [{ data: [] }, { data: [], error: null }, { data: [] }];
  const bookedN = new Map<string, number>();
  for (const o of (oRaw ?? []) as { shift_id: string }[]) bookedN.set(o.shift_id, (bookedN.get(o.shift_id) ?? 0) + 1);
  const ent = (eRaw ?? []) as { shift_id: string; temp_id: string | null; in_at: string | null; out_at: string | null; removed_at?: string | null }[];
  const sheet = new Map((sheets ?? []).map((x) => [x.shift_id as string, x as { prealert_sent_at: string | null; final_sent_at: string | null; final_to: string | null; last_error: string | null }]));

  const tiles = shifts.map((s) => {
    const { start, end } = shiftTimes(s);
    const st = now < start.getTime() ? 'upcoming' : now < end.getTime() ? 'live' : 'done';
    const mine = ent.filter((e) => e.shift_id === s.id);
    const walkIns = mine.filter((e) => !e.temp_id).length;
    const ins = mine.filter((e) => e.in_at).length, outs = mine.filter((e) => e.out_at).length;
    const sh = sheet.get(s.id);
    const booked = (bookedN.get(s.id) ?? 0) - mine.filter((e) => e.temp_id && e.removed_at).length;
    const sent = !!sh?.final_sent_at;
    // What needs doing, most urgent first.
    const status: [string, string] = sent ? ['ok', `Submitted ${fmtDateTime(sh!.final_sent_at!)}`]
      : ins > 0 && ins === outs && st !== 'upcoming' ? ['warn', 'Ready to check and send']
      : !sh?.prealert_sent_at && st !== 'done' && now >= start.getTime() - PRE_ALERT_MINS * 6e4 ? ['warn', 'Pre-alert due']
      : st === 'live' ? ['blue', 'On now']
      : st === 'upcoming' ? ['mute', sh?.prealert_sent_at ? 'Pre-alert sent' : 'Not started']
      : ['mute', 'Finished'];
    return { s, st, booked, walkIns, ins, outs, sent, status, error: sh?.last_error, total: booked + walkIns };
  });
  const order = { live: 0, upcoming: 1, done: 2 } as const;
  tiles.sort((a, b) => Number(a.sent) - Number(b.sent) || order[a.st as keyof typeof order] - order[b.st as keyof typeof order] || a.s.client.localeCompare(b.s.client));
  const openCount = tiles.filter((t) => !t.sent).length, sentCount = tiles.length - openCount;
  const needle = q.toLowerCase();
  const shown = tiles.filter((t) => (filter === 'all' || (filter === 'open' ? !t.sent : t.sent)) && (!needle || `${t.s.client} ${t.s.site} ${t.s.site_postcode}`.toLowerCase().includes(needle)));
  const nice = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const link = (p: { d?: string; f?: Filter }) => {
    const u = new URLSearchParams();
    u.set('d', p.d ?? date);
    if (q) u.set('q', q);
    const f = p.f ?? filter;
    if (f !== 'all') u.set('f', f);
    return `/signin?${u.toString()}`;
  };
  const group = (title: string, list: typeof shown) => list.length > 0 && (
    <>
      <h2 className="sech" style={{ margin: '4px 0 0' }}>{title} <span className="note">({list.length})</span></h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 250px), 1fr))', gap: 12 }}>
        {list.map((t) => (
          <Link key={t.s.id} href={`/signin/${t.s.id}`} className="panel" style={{ padding: 14, textDecoration: 'none', color: 'inherit', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <b style={{ fontSize: 16, lineHeight: 1.25 }}>{t.s.client}</b>
            <span className="note" style={{ marginTop: -4 }}>{t.s.site} · {ampm(t.s.start_time)} to {ampm(t.s.end_time)}</span>
            <span style={{ display: 'flex', gap: 14, fontVariantNumeric: 'tabular-nums', fontSize: 14 }}>
              <span><b>{t.booked}</b>/{t.s.heads} booked{t.walkIns ? ` +${t.walkIns}` : ''}</span>
              <span><b>{t.ins}</b> in</span>
              <span><b>{t.outs}</b> out</span>
            </span>
            <span><span className={`pill ${t.status[0]}`}>{t.status[1]}</span>{t.error && <> <span className="pill bad">Problem</span></>}</span>
          </Link>
        ))}
      </div>
    </>
  );

  return (
    <>
      <AutoRefresh seconds={15} />
      <section className="panel">
        <h1>Sign-in sheets</h1>
        <p className="lede">Every sign-in sheet for the day. Tap a block to open the sheet: names, live sign in and out times, corrections and sending. Nothing is sent to the client automatically. Updates every 15 seconds.</p>
        <form className="btnrow" action="/signin" method="get" style={{ marginBottom: 8 }}>
          <Link className="btn ghost small" href={link({ d: shiftDay(date, -1) })} aria-label="Previous day">← Previous day</Link>
          <label className="l" htmlFor="d" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Day <input id="d" type="date" name="d" defaultValue={date} style={{ width: 170 }} /></label>
          <label className="l" htmlFor="q" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Search <input id="q" type="search" name="q" defaultValue={q} placeholder="Client, site or postcode" style={{ width: 210 }} /></label>
          {filter !== 'all' && <input type="hidden" name="f" value={filter} />}
          <button className="btn small">Show</button>
          <Link className="btn ghost small" href={link({ d: shiftDay(date, 1) })} aria-label="Next day">Next day →</Link>
          {date !== today && <Link className="btn ghost small" href={link({ d: today })}>Today</Link>}
        </form>
        <div className="chips" style={{ marginBottom: 6 }}>
          <Link href={link({ f: 'all' })} className={`chip${filter === 'all' ? ' on' : ''}`}>All ({tiles.length})</Link>
          <Link href={link({ f: 'open' })} className={`chip${filter === 'open' ? ' on' : ''}`}>Open ({openCount})</Link>
          <Link href={link({ f: 'sent' })} className={`chip${filter === 'sent' ? ' on' : ''}`}>Submitted ({sentCount})</Link>
        </div>
        <p className="note" style={{ margin: 0 }}><b>{nice(date)}</b>{date === today ? ' (today)' : ''}{q ? ` · matching “${q}”` : ''}{date === today ? '. Last night’s shifts are under yesterday.' : ''}</p>
        {error && <p className="alert">Run <b>supabase/2026-11-29-signin-sheets.sql</b> in Supabase to switch on sign-in sheets.</p>}
        {!tiles.length && <p className="note">No shifts with a sign-in sheet on this day yet.{noSheet.length ? ' Add one to a shift below.' : ' Tick “Include a sign-in sheet” when you create a shift.'}</p>}
        {tiles.length > 0 && !shown.length && <p className="note">No sheets match. <Link href={`/signin?d=${date}`}>Clear the search</Link>.</p>}
        {noSheet.length > 0 && (
          <details open={!tiles.length} style={{ marginTop: 10 }}>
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

      {group('Open', shown.filter((t) => !t.sent))}
      {group('Submitted', shown.filter((t) => t.sent))}
    </>
  );
}
