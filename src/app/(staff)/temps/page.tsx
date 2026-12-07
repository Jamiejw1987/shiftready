import { requireStaff } from '@/lib/auth';
import { TempsClient, type TempRow } from './TempsClient';
import { boardUrl } from '@/lib/boards';

export const dynamic = 'force-dynamic';
// Loads every temp, so allow longer than the default. Shift history loads separately once the page is showing.
export const maxDuration = 60;

export default async function TempsPage({ searchParams }: { searchParams: { board?: string } }) {
  const { supabase, profile } = await requireStaff();
  // Supabase returns at most 1,000 rows per request, so load the list in pages.
  const cols = 'id,first_name,last_name,mobile,postcode,lat,lng,job_types,status,wa_status,added_by,created_at,registered_at';
  // Weekly hours limit and messages-off flag come in the same pages as the list (one pass instead of three).
  // If an older database doesn't have those columns yet, fall back to loading the list without them.
  const extra = ',hours_cap,no_comms';
  const loadAll = async (withExtra: boolean) => {
    const sel = withExtra ? cols + extra : cols;
    const { count } = await supabase.from('temps').select('id', { count: 'exact', head: true }).not('status', 'in', '(invited,review)');
    const pages = Math.max(1, Math.ceil(Math.min(count ?? 0, 51000) / 1000));
    const all: TempRow[] = [];
    for (let p = 0; p < pages; p += 5) {
      const res = await Promise.all(Array.from({ length: Math.min(5, pages - p) }, (_, i) =>
        supabase.from('temps').select(sel).not('status', 'in', '(invited,review)')
          .order('created_at', { ascending: false }).order('id').range((p + i) * 1000, (p + i) * 1000 + 999)));
      for (const { data, error } of res) {
        if (error) return null;
        all.push(...((data ?? []) as unknown as TempRow[]));
      }
    }
    return all;
  };
  const [loaded, { data: users }, { data: boards }] = await Promise.all([
    loadAll(true),
    supabase.from('profiles').select('id,full_name').order('full_name'),
    // Shift boards for {board} in bulk texts (none until supabase/2026-12-03-shift-boards.sql is run).
    supabase.from('boards').select('id,title').eq('active', true).order('updated_at', { ascending: false }),
  ]);
  const temps = loaded ?? (await loadAll(false)) ?? [];
  for (const t of temps) { t.hours_cap = t.hours_cap ?? null; t.no_comms = !!t.no_comms; }
  return (
    <TempsClient
      temps={temps}
      users={users ?? []}
      me={{ id: profile.id, name: profile.full_name, admin: profile.role === 'admin' }}
      boards={boards ?? []}
      startBoard={(boards ?? []).some((b) => b.id === searchParams.board) ? searchParams.board! : null}
      boardSample={boardUrl('AbC123')}
    />
  );
}
