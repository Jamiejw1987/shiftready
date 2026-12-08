import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { pushAdmins } from './push';
import { dayShort } from './series';
import { PASSED_OVER } from './format';

/**
 * Phone alert to admins when a temp answers a weekly (multi-day) shift: which days they can do,
 * and how many people are still to reply. Never throws: alerts must not break the temp's reply.
 */
export async function weeklyReplyPush(db: SupabaseClient, a: { tempId: string; name: string; seriesId: string; client: string; via: string }) {
  try {
    const { data: days } = await db.from('shifts').select('id,shift_date,status').eq('series_id', a.seriesId).order('shift_date');
    const all = days ?? [];
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const live = all.filter((d) => d.status !== 'cancelled' && d.shift_date >= today);
    const dateOf = new Map(all.map((d) => [d.id, d.shift_date]));
    const { data: offers } = await db.from('offers').select('temp_id,shift_id,status,available,decline_reason').in('shift_id', all.map((d) => d.id));
    const list = offers ?? [];
    const mine = list.filter((o) => o.temp_id === a.tempId && live.some((d) => d.id === o.shift_id));
    const yes = mine.filter((o) => o.available).map((o) => dateOf.get(o.shift_id)!).sort();
    const asked = new Set<string>(), replied = new Set<string>();
    for (const o of list) {
      asked.add(o.temp_id);
      if (o.available !== null || ['accepted', 'noshow', 'standby'].includes(o.status) || (o.status === 'declined' && o.decline_reason !== 'Removed by office' && o.decline_reason !== PASSED_OVER)) replied.add(o.temp_id);
    }
    const waiting = asked.size - replied.size;
    const what = yes.length ? `Can do ${yes.length} of ${mine.length} day${mine.length === 1 ? '' : 's'}: ${yes.map(dayShort).join(', ')}` : 'Can’t do any of the days';
    await pushAdmins(db, 'weekly', {
      title: `${a.name} replied: ${a.client}`,
      body: `${what} (by ${a.via}). ${waiting ? `${waiting} still to reply.` : 'Everyone has replied.'}`,
      url: `/shifts/series/${a.seriesId}`,
      tag: `weekly-${a.seriesId}-${a.tempId}`,
    });
  } catch { /* alerts are best-effort */ }
}
