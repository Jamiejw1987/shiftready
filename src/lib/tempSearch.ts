import type { SupabaseClient } from '@supabase/supabase-js';

export type TempHit = { id: string; first_name: string; last_name: string; mobile: string; postcode: string | null; status: string };

const COLS = 'id,first_name,last_name,mobile,postcode,status';

/**
 * Finds temps by name or mobile, filtering in the database.
 * (Loading a batch of temps and filtering afterwards missed people at random once
 * there were more temps than the batch size, e.g. after the KISREC import.)
 * Every word must appear in the first or last name; 4+ digits match the mobile
 * whether typed as 07…, 447… or +447….
 */
export async function searchTemps(db: SupabaseClient, q: string, statuses: string[], max = 12): Promise<TempHit[]> {
  const query = q.trim();
  if (query.length < 2) return [];
  const found = new Map<string, TempHit>();

  const digits = query.replace(/\D/g, '');
  if (digits.length >= 4) {
    const rest = digits.startsWith('44') ? digits.slice(2) : digits.startsWith('0') ? digits.slice(1) : null;
    const pats = rest ? [`44${rest}`, `0${rest}`] : [digits];
    const { data } = await db.from('temps').select(COLS).in('status', statuses)
      .or(pats.map((p) => `mobile.ilike.%${p}%`).join(','))
      .order('status').order('first_name').limit(max);
    for (const t of (data ?? []) as TempHit[]) found.set(t.id, t);
  }

  // Letters, apostrophes and hyphens only, so a name can't break the filter syntax.
  const words = query.toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}'\-]/gu, '')).filter(Boolean);
  if (words.length) {
    const each = words.map((w) => `or(first_name.ilike.%${w}%,last_name.ilike.%${w}%)`);
    const filter = each.length === 1 ? each[0].slice(3, -1) : `and(${each.join(',')})`;
    const { data } = await db.from('temps').select(COLS).in('status', statuses)
      .or(filter).order('status').order('first_name').order('last_name').limit(max);
    for (const t of (data ?? []) as TempHit[]) if (!found.has(t.id)) found.set(t.id, t);
  }

  return [...found.values()].slice(0, max);
}
