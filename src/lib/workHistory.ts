import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Each temp's history with us, from their shift offers:
 * - worked: shifts they were booked on that have now happened (not no-shows)
 * - offers: shift texts they've been sent
 * - replied: whether they've ever answered one (took it, said no, interested, standby)
 * Used to filter out people who've never worked for us, or never reply, before spending on texts.
 *
 * Uses the temp_work_history database function (supabase/2026-12-02-temps-speed.sql) when it's there,
 * which does the counting inside the database. Until then it falls back to reading the offers, without
 * joining shifts, a few pages at a time.
 */
export type WorkHistory = { worked: number; offers: number; replied: boolean };

const REPLIED = new Set(['accepted', 'declined', 'interested', 'standby', 'noshow']);

export async function workHistory(db: SupabaseClient, tempIds?: string[]): Promise<Map<string, WorkHistory>> {
  const out = new Map<string, WorkHistory>();

  // Fast path: counted in the database.
  const rpc = async (ids: string[] | null) => {
    const { data, error } = await db.rpc('temp_work_history', { p_ids: ids });
    if (error) throw error;
    for (const r of (data ?? []) as { temp_id: string; worked: number; offers: number; replied: boolean }[])
      out.set(r.temp_id, { worked: r.worked, offers: r.offers, replied: r.replied });
  };
  try {
    if (tempIds) { for (let i = 0; i < tempIds.length; i += 500) await rpc(tempIds.slice(i, i + 500)); }
    else await rpc(null);
    return out;
  } catch { out.clear(); }

  // Fallback: shifts already past, then the offers themselves (no join).
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const past = new Set<string>();
  for (let from = 0; from < 200000; from += 1000) {
    const { data } = await db.from('shifts').select('id').lt('shift_date', today).order('id').range(from, from + 999);
    (data ?? []).forEach((s) => past.add(s.id));
    if (!data || data.length < 1000) break;
  }
  const add = (rows: { temp_id: string; shift_id: string; status: string; responded_at: string | null }[]) => {
    for (const o of rows) {
      const h = out.get(o.temp_id) ?? { worked: 0, offers: 0, replied: false };
      h.offers++;
      if (o.responded_at || REPLIED.has(o.status)) h.replied = true;
      if (o.status === 'accepted' && past.has(o.shift_id)) h.worked++;
      out.set(o.temp_id, h);
    }
  };
  const cols = 'temp_id,shift_id,status,responded_at';
  if (tempIds) {
    for (let i = 0; i < tempIds.length; i += 200) {
      const chunk = tempIds.slice(i, i + 200);
      for (let from = 0; from < 100000; from += 1000) {
        const { data } = await db.from('offers').select(cols).in('temp_id', chunk).order('id').range(from, from + 999);
        add((data ?? []) as Parameters<typeof add>[0]);
        if (!data || data.length < 1000) break;
      }
    }
  } else {
    const { count } = await db.from('offers').select('id', { count: 'exact', head: true });
    const pages = Math.ceil(Math.min(count ?? 0, 300000) / 1000);
    for (let p = 0; p < pages; p += 3) {
      const batch = await Promise.all(Array.from({ length: Math.min(3, pages - p) }, (_, i) =>
        db.from('offers').select(cols).order('id').range((p + i) * 1000, (p + i) * 1000 + 999)));
      for (const { data } of batch) add((data ?? []) as Parameters<typeof add>[0]);
    }
  }
  return out;
}
