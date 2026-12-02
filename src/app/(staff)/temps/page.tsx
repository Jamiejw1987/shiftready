import { requireStaff } from '@/lib/auth';
import { TempsClient, type TempRow } from './TempsClient';
import { workHistory } from '@/lib/workHistory';

export const dynamic = 'force-dynamic';
// Loads every temp and their full shift history, so allow longer than the default.
export const maxDuration = 60;

export default async function TempsPage() {
  const { supabase, profile } = await requireStaff();
  // Supabase returns at most 1,000 rows per request, so load the list in pages.
  const cols = 'id,first_name,last_name,mobile,postcode,lat,lng,job_types,status,wa_status,added_by,created_at,registered_at';
  const loadTemps = async () => {
    const { count } = await supabase.from('temps').select('id', { count: 'exact', head: true }).not('status', 'in', '(invited,review)');
    const pages = Math.max(1, Math.ceil(Math.min(count ?? 0, 51000) / 1000));
    const all: TempRow[] = [];
    for (let p = 0; p < pages; p += 8) {
      const batch = await Promise.all(Array.from({ length: Math.min(8, pages - p) }, (_, i) =>
        supabase.from('temps').select(cols).not('status', 'in', '(invited,review)')
          .order('created_at', { ascending: false }).order('id').range((p + i) * 1000, (p + i) * 1000 + 999)));
      for (const { data } of batch) all.push(...((data ?? []) as TempRow[]));
    }
    return all;
  };
  const [temps, { data: users }, history] = await Promise.all([
    loadTemps(),
    supabase.from('profiles').select('id,full_name').order('full_name'),
    workHistory(supabase).catch(() => new Map()),
  ]);
  // Weekly hours limits, loaded separately so the list still works before supabase/2026-11-13-hours-limit.sql is run.
  const { data: caps } = await supabase.from('temps').select('id,hours_cap').not('hours_cap', 'is', null);
  const capOf = new Map((caps ?? []).map((c) => [c.id, c.hours_cap as number]));
  for (const t of temps) t.hours_cap = capOf.get(t.id) ?? null;
  // Messages switched off (ongoing workers, imports), loaded separately so the list still works before supabase/2026-11-16-ongoing-workers.sql is run.
  const quiet = new Set<string>();
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase.from('temps').select('id').eq('no_comms', true).order('id').range(from, from + 999);
    if (error || !data) break;
    data.forEach((t) => quiet.add(t.id));
    if (data.length < 1000) break;
  }
  for (const t of temps) t.no_comms = quiet.has(t.id);
  // Shifts worked for us, shift texts sent and whether they've ever replied: to filter out people who never respond.
  for (const t of temps) { const h = history.get(t.id); t.worked = h?.worked ?? 0; t.offers = h?.offers ?? 0; t.replied = h?.replied ?? false; }
  return (
    <TempsClient
      temps={temps}
      users={users ?? []}
      me={{ id: profile.id, name: profile.full_name, admin: profile.role === 'admin' }}
    />
  );
}
