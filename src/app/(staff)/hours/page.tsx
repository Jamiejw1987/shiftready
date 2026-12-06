import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { loadSites, loadHours, sum, people, fmtH, siteFor, type HourRow } from '@/lib/hours';
import { londonNow, mondayOf, addDays, weekLabel } from '@/lib/poolWeek';
import { clock, shiftTimes } from '@/lib/signinSheet';
import { fmtDate, hhmm } from '@/lib/format';
import { PendingActions, FlagOk, ClockOutFix } from './HoursControls';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Pending = { id: string; pool_id: string | null; temp_id: string; kind: string; at: string; via: string; photo: string | null; note: string | null; temps: { first_name: string; last_name: string } | null };

const change = (now: number, before: number) => {
  if (!before) return now ? <span className="pill ok">New</span> : <span className="note">-</span>;
  const pct = Math.round(((now - before) / before) * 100);
  return <span className={`pill ${pct > 0 ? 'ok' : pct < 0 ? 'bad' : 'mute'}`}>{pct > 0 ? '▲' : pct < 0 ? '▼' : ''} {Math.abs(pct)}%</span>;
};

export default async function HoursPage({ searchParams }: { searchParams: { w?: string } }) {
  const { supabase } = await requireStaff();
  const now = londonNow();
  const thisWeek = mondayOf(now.date);
  const week = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? mondayOf(searchParams.w!) : thisWeek;
  const current = week === thisWeek;
  const dayN = current ? now.dow - 1 : 6;                 // compare like with like: Monday to the same weekday
  const last = addDays(week, -7);
  const sites = await loadSites(supabase);
  const [rows, lastRows, recent, { data: pend, error: pendErr }] = await Promise.all([
    loadHours(supabase, week, addDays(week, 6), sites),
    loadHours(supabase, last, addDays(last, 6), sites),
    loadHours(supabase, addDays(now.date, -14), now.date, sites),
    supabase.from('clock_pending').select('id,pool_id,temp_id,kind,at,via,photo,note,temps(first_name,last_name)').eq('status', 'pending').order('at').limit(200),
  ]);
  const lastToDate = lastRows.filter((r) => r.date <= addDays(last, dayN));

  // ---- to check ----
  const flagged = recent.filter((r) => r.flag && !r.flagCleared);
  // Only clock-ins made by QR, text or a mate's phone (or approved by the office). Older site-tablet sign-ins without a
  // sign-out are on their sign-in sheets already and aren't chased here.
  const missed = recent.filter((r) => r.inVia && !r.outAt && Date.parse(r.shiftEnd) + 36e5 < Date.now());
  const pending = (pend ?? []) as unknown as Pending[];
  const poolIds = [...new Set(pending.map((p) => p.pool_id).filter(Boolean))] as string[];
  const shiftOpts = new Map<string, { id: string; label: string }[]>();
  if (pending.length && poolIds.length) {
    const dates = [...new Set(pending.flatMap((p) => { const d = new Date(p.at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }); return [d, addDays(d, -1)]; }))];
    const { data: sh } = await supabase.from('shifts').select('id,client,site_postcode,shift_date,start_time,end_time,status').in('shift_date', dates).neq('status', 'cancelled');
    for (const p of pending) {
      if (!p.pool_id) continue;
      const at = Date.parse(p.at);
      const opts = ((sh ?? []) as { id: string; client: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; status: string }[])
        .filter((s) => siteFor(sites, s)?.id === p.pool_id)
        .filter((s) => { const t = shiftTimes(s); return at >= t.start.getTime() - 4 * 36e5 && at <= t.end.getTime() + 4 * 36e5; })
        .map((s) => ({ id: s.id, label: `${fmtDate(s.shift_date)} ${hhmm(s.start_time)}-${hhmm(s.end_time)}` }));
      shiftOpts.set(p.id, opts);
    }
  }
  const siteName = (id: string | null) => sites.find((s) => s.id === id)?.label ?? 'Unknown site';
  const toCheck = pending.length + flagged.length + missed.length;

  // ---- by site ----
  const ids = [...new Set([...rows, ...lastRows].map((r) => r.poolId ?? 'none'))];
  const by = (rs: HourRow[], id: string) => rs.filter((r) => (r.poolId ?? 'none') === id);
  const table = ids.map((id) => ({ id, label: id === 'none' ? 'Sites not set up in Pools' : siteName(id), now: sum(by(rows, id)), heads: people(by(rows, id)), before: sum(by(lastToDate, id)), lastTotal: sum(by(lastRows, id)) }))
    .sort((a, b) => b.now - a.now);

  return (
    <>
      <section className="panel">
        <div className="btnrow" style={{ justifyContent: 'space-between' }}>
          <h1 style={{ margin: 0 }}>Hours</h1>
          <Link className="btn ghost small" href="/hours/reports">Reports</Link>
        </div>
        <p className="lede">Hours worked from clock-ins (QR posters, the site tablet and office corrections). For SSUK’s eyes only: nothing here goes to clients.</p>
        {pendErr && <p className="alert">Run <b>supabase/2026-12-03c-qr-clock.sql</b> in Supabase to switch on QR clock-in and the checks below.</p>}
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>To check {toCheck ? <span className="navbadge">{toCheck}</span> : null}</h2>
        {!toCheck && <p className="note">Nothing to check. Clock-ins that need a look (not booked, off site, no location, by text, someone else’s phone, missed clock-outs) appear here.</p>}
        {pending.length > 0 && <>
          <h3>Here but not booked ({pending.length})</h3>
          <div className="tablewrap"><table className="cards"><thead><tr><th>Who</th><th>Site</th><th>When</th><th>Notes</th><th></th></tr></thead><tbody>
            {pending.map((p) => <tr key={p.id}>
              <td><b>{p.temps ? <Link href={`/temps/${p.temp_id}`}>{p.temps.first_name} {p.temps.last_name}</Link> : 'Unknown'}</b></td>
              <td data-l="Site">{siteName(p.pool_id)}</td>
              <td data-l="When">Clock-{p.kind} {fmtDate(new Date(p.at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }))} {clock(p.at)}</td>
              <td data-l="Notes">{p.note ?? ''}{p.photo && <> <a href={`/api/clock/photo?pending=${p.id}`} target="_blank" rel="noreferrer">Selfie</a></>}</td>
              <td><PendingActions id={p.id} shifts={shiftOpts.get(p.id) ?? []} /></td>
            </tr>)}
          </tbody></table></div>
        </>}
        {flagged.length > 0 && <>
          <h3>Flagged ({flagged.length})</h3>
          <div className="tablewrap"><table className="cards"><thead><tr><th>Who</th><th>Shift</th><th>Times</th><th>Why</th><th></th></tr></thead><tbody>
            {flagged.map((r) => <tr key={r.entryId}>
              <td><b>{r.tempId ? <Link href={`/temps/${r.tempId}`}>{r.name}</Link> : r.name}</b></td>
              <td data-l="Shift">{siteName(r.poolId)}, {fmtDate(r.date)}</td>
              <td data-l="Times">{clock(r.inAt)}{r.outAt ? ` - ${clock(r.outAt)}` : ''}
                {r.inPhoto && <> · <a href={`/api/clock/photo?entry=${r.entryId}&which=in`} target="_blank" rel="noreferrer">In selfie</a></>}
                {r.outPhoto && <> · <a href={`/api/clock/photo?entry=${r.entryId}&which=out`} target="_blank" rel="noreferrer">Out selfie</a></>}</td>
              <td data-l="Why"><span className="pill warn">{r.flag}</span>{r.flagNote && <><br /><span className="note">{r.flagNote}</span></>}</td>
              <td><FlagOk id={r.entryId} /></td>
            </tr>)}
          </tbody></table></div>
        </>}
        {missed.length > 0 && <>
          <h3>Didn’t clock out ({missed.length})</h3>
          <div className="tablewrap"><table className="cards"><thead><tr><th>Who</th><th>Shift</th><th>Clocked in</th><th></th></tr></thead><tbody>
            {missed.map((r) => <tr key={r.entryId}>
              <td><b>{r.name}</b></td>
              <td data-l="Shift">{siteName(r.poolId)}, {fmtDate(r.date)}</td>
              <td data-l="Clocked in">{clock(r.inAt)}</td>
              <td><ClockOutFix id={r.entryId} suggest={clock(r.shiftEnd)} /></td>
            </tr>)}
          </tbody></table></div>
        </>}
      </section>

      <section className="panel">
        <div className="btnrow" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{current ? 'This week so far' : weekLabel(week)}</h2>
          <span className="btnrow">
            <Link className="chip" href={`/hours?w=${addDays(week, -7)}`}>← Week before</Link>
            {!current && <Link className="chip" href="/hours">This week</Link>}
            {week < thisWeek && <Link className="chip" href={`/hours?w=${addDays(week, 7)}`}>Week after →</Link>}
          </span>
        </div>
        <div className="btnrow" style={{ gap: 24, margin: '12px 0' }}>
          <span><b style={{ fontSize: 28 }}>{fmtH(sum(rows))}</b> <span className="note">hours{current ? ' so far' : ''}</span></span>
          <span><b style={{ fontSize: 28 }}>{people(rows)}</b> <span className="note">people</span></span>
          <span>{change(sum(rows), sum(lastToDate))} <span className="note">vs {current ? 'the same point last week' : 'the week before'} ({fmtH(sum(lastToDate))} hrs)</span></span>
        </div>
        <div className="tablewrap"><table className="cards">
          <thead><tr><th>Site</th><th>Hours</th><th>People</th><th>{current ? 'Same point last week' : 'Week before'}</th><th>Change</th><th>Last week in full</th></tr></thead>
          <tbody>
            {table.map((r) => <tr key={r.id}>
              <td><b>{r.id === 'none' ? r.label : <Link href={`/hours/${r.id}?w=${week}`}>{r.label}</Link>}</b></td>
              <td className="num" data-l="Hours">{fmtH(r.now)}</td>
              <td className="num" data-l="People">{r.heads}</td>
              <td className="num" data-l="Before">{fmtH(r.before)}</td>
              <td data-l="Change">{change(r.now, r.before)}</td>
              <td className="num" data-l="Last week">{fmtH(r.lastTotal)}</td>
            </tr>)}
            {!table.length && <tr><td colSpan={6} className="note">No clock-ins this week yet.</td></tr>}
          </tbody>
        </table></div>
      </section>
    </>
  );
}
