import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Each temp's history with us, from their shift offers:
 * - worked: shifts they were booked on that have now happened (not no-shows)
 * - offers: shift texts they've been sent
 * - replied: whether they've ever answered one (took it, said no, interested, standby)
 * Used to filter out people who've never worked for us, or never reply, before spending on texts.
 */
export type WorkHistory = { worked: number; offers: number; replied: boolean };

const REPLIED = new Set(['accepted', 'declined', 'interested', 'standby', 'noshow']);

export async function workHistory(db: SupabaseClient, tempIds?: string[]): Promise<Map<string, WorkHistory>> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const out = new Map<string, WorkHistory>();
  const add = (rows: { temp_id: string; status: string; responded_at: string | null; shifts: { shift_date: string } | null }[]) => {
    for (const o of rows) {
      const h = out.get(o.temp_id) ?? { worked: 0, offers: 0, replied: false };
      h.offers++;
      if (o.responded_at || REPLIED.has(o.status)) h.replied = true;
      if (o.status === 'accepted' && o.shifts && o.shifts.shift_date < today) h.worked++;
      out.set(o.temp_id, h);
    }
  };
  const cols = 'temp_id,status,responded_at,shifts(shift_date)';
  if (tempIds) {
    for (let i = 0; i < tempIds.length; i += 200) {
      const chunk = tempIds.slice(i, i + 200);
      for (let from = 0; from < 100000; from += 1000) {
        const { data } = await db.from('offers').select(cols).in('temp_id', chunk).order('id').range(from, from + 999);
        add((data ?? []) as unknown as Parameters<typeof add>[0]);
        if (!data || data.length < 1000) break;
      }
    }
  } else {
    // Every offer ever sent: count them, then fetch the 1,000-row pages several at a time rather than one after another,
    // so the Temps page doesn't time out as the offers table grows.
    const { count } = await db.from('offers').select('id', { count: 'exact', head: true });
    const pages = Math.ceil(Math.min(count ?? 0, 300000) / 1000);
    for (let p = 0; p < pages; p += 8) {
      const batch = await Promise.all(Array.from({ length: Math.min(8, pages - p) }, (_, i) =>
        db.from('offers').select(cols).order('id').range((p + i) * 1000, (p + i) * 1000 + 999)));
      for (const { data } of batch) add((data ?? []) as unknown as Parameters<typeof add>[0]);
    }
  }
  return out;
}
