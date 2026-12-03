import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { loadSites, loadHours, sum, people, fmtH, type HourRow } from '@/lib/hours';
import { londonNow, mondayOf, addDays, weekLabel } from '@/lib/poolWeek';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const monthStart = (d: string) => d.slice(0, 8) + '01';
const monthEnd = (d: string) => { const x = new Date(Date.parse(monthStart(d) + 'T12:00:00Z')); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };
const dd = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const pct = (a: number, b: number) => {
  if (!b) return a ? <span className="pill ok">New</span> : <span className="note">-</span>;
  const p = Math.round(((a - b) / b) * 100);
  return <span className={`pill ${p > 0 ? 'ok' : p < 0 ? 'bad' : 'mute'}`}>{p > 0 ? '▲' : p < 0 ? '▼' : ''} {Math.abs(p)}%</span>;
};

/** Internal reports: is each account growing? Compare any two periods by client and site, and see the weekly trend. */
export default async function Reports({ searchParams }: { searchParams: { a1?: string; a2?: string; b1?: string; b2?: string } }) {
  const { supabase } = await requireStaff();
  const today = londonNow().date;
  const prevMonth = addDays(monthStart(today), -1);
  const a1 = ISO.test(searchParams.a1 ?? '') ? searchParams.a1! : monthStart(today), a2 = ISO.test(searchParams.a2 ?? '') ? searchParams.a2! : today;
  const b1 = ISO.test(searchParams.b1 ?? '') ? searchParams.b1! : monthStart(prevMonth), b2 = ISO.test(searchParams.b2 ?? '') ? searchParams.b2! : monthEnd(prevMonth);
  const sites = await loadSites(supabase);
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(mondayOf(today), -7 * (7 - i)));
  const [A, B, trend] = await Promise.all([
    loadHours(supabase, a1, a2, sites), loadHours(supabase, b1, b2, sites), loadHours(supabase, weeks[0], addDays(weeks[7], 6), sites),
  ]);
  const label = (id: string | null) => sites.find((s) => s.id === id)?.label ?? 'Sites not set up in Pools';
  const clientOf = (r: HourRow) => sites.find((s) => s.id === r.poolId)?.client ?? r.client;
  const group = (key: (r: HourRow) => string) => {
    const keys = [...new Set([...A, ...B].map(key))];
    return keys.map((k) => ({ k, a: sum(A.filter((r) => key(r) === k)), b: sum(B.filter((r) => key(r) === k)), pa: people(A.filter((r) => key(r) === k)) })).sort((x, y) => y.a - x.a);
  };
  const byClient = group((r) => clientOf(r).trim());
  const bySite = group((r) => r.poolId ?? 'none');
  const siteIds = [...new Set(trend.map((r) => r.poolId ?? 'none'))];
  const weekSum = (id: string, w: string) => sum(trend.filter((r) => (r.poolId ?? 'none') === id && r.date >= w && r.date <= addDays(w, 6)));
  const peak = Math.max(1, ...siteIds.flatMap((id) => weeks.map((w) => weekSum(id, w))));

  return (
    <>
      <section className="panel">
        <p className="note" style={{ margin: '0 0 6px' }}><Link href="/hours">← Hours</Link></p>
        <h1>Reports</h1>
        <p className="lede">Internal only. Compare hours between two periods to see which accounts are growing.</p>
        <form className="filters" action="/hours/reports" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr)) auto' }}>
          <div className="f"><label className="l" htmlFor="a1">This period from</label><input id="a1" type="date" name="a1" defaultValue={a1} /></div>
          <div className="f"><label className="l" htmlFor="a2">to</label><input id="a2" type="date" name="a2" defaultValue={a2} /></div>
          <div className="f"><label className="l" htmlFor="b1">Compared with from</label><input id="b1" type="date" name="b1" defaultValue={b1} /></div>
          <div className="f"><label className="l" htmlFor="b2">to</label><input id="b2" type="date" name="b2" defaultValue={b2} /></div>
          <div className="f" style={{ justifyContent: 'flex-end' }}><button className="btn blue">Compare</button></div>
        </form>
        <div className="btnrow" style={{ gap: 24 }}>
          <span><b style={{ fontSize: 28 }}>{fmtH(sum(A))}</b> <span className="note">hours, {dd(a1)} to {dd(a2)}</span></span>
          <span><b style={{ fontSize: 28 }}>{fmtH(sum(B))}</b> <span className="note">hours, {dd(b1)} to {dd(b2)}</span></span>
          <span>{pct(sum(A), sum(B))}</span>
        </div>
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>By client</h2>
        <div className="tablewrap"><table className="cards"><thead><tr><th>Client</th><th>This period</th><th>People</th><th>Compared with</th><th>Change</th></tr></thead><tbody>
          {byClient.map((r) => <tr key={r.k}><td><b>{r.k}</b></td><td className="num" data-l="This period">{fmtH(r.a)}</td><td className="num" data-l="People">{r.pa}</td><td className="num" data-l="Compared with">{fmtH(r.b)}</td><td data-l="Change">{pct(r.a, r.b)}</td></tr>)}
          {!byClient.length && <tr><td colSpan={5} className="note">No clock-ins in either period.</td></tr>}
        </tbody></table></div>
        <h2>By site</h2>
        <div className="tablewrap"><table className="cards"><thead><tr><th>Site</th><th>This period</th><th>People</th><th>Compared with</th><th>Change</th></tr></thead><tbody>
          {bySite.map((r) => <tr key={r.k}><td><b>{label(r.k === 'none' ? null : r.k)}</b></td><td className="num" data-l="This period">{fmtH(r.a)}</td><td className="num" data-l="People">{r.pa}</td><td className="num" data-l="Compared with">{fmtH(r.b)}</td><td data-l="Change">{pct(r.a, r.b)}</td></tr>)}
        </tbody></table></div>
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Last 8 weeks by site</h2>
        <p className="note" style={{ marginTop: 0 }}>Hours each week (Monday to Sunday). The bar shows the week against the busiest week of any site.</p>
        <div className="tablewrap"><table>
          <thead><tr><th>Site</th>{weeks.map((w) => <th key={w} style={{ whiteSpace: 'nowrap' }}>{weekLabel(w).replace('w/c ', '')}</th>)}</tr></thead>
          <tbody>{siteIds.map((id) => <tr key={id}><td><b>{label(id === 'none' ? null : id)}</b></td>
            {weeks.map((w) => { const h = weekSum(id, w); return <td key={w} style={{ minWidth: 70 }}>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--blue)', width: `${Math.max(h ? 6 : 0, (h / peak) * 100)}%`, marginBottom: 4 }} aria-hidden="true" />
              <span style={{ fontSize: 13 }}>{h ? fmtH(h) : '-'}</span></td>; })}
          </tr>)}
          {!siteIds.length && <tr><td colSpan={9} className="note">No clock-ins in the last 8 weeks.</td></tr>}</tbody>
        </table></div>
      </section>
    </>
  );
}
