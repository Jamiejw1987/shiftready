'use server';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { respondToOffer, type OfferAction } from '@/lib/offerFlow';
import { awaitingFor, answerBooking } from '@/lib/confirm';
import { PASSED_OVER } from '@/lib/format';
import { weeklyReplyPush } from '@/lib/weeklyReplyPush';

const UUID = /^[0-9a-f-]{36}$/i;

export async function respond(token: string, action: OfferAction, opts: { ppeTicked?: number; reason?: string } = {}) {
  if (!UUID.test(token)) return { result: 'not_found' };
  const db = createAdminClient();

  if (action === 'accept') {
    const { data: o } = await db.from('offers').select('shifts(ppe)').eq('token', token).maybeSingle();
    const ppe = (o?.shifts as unknown as { ppe: string[] } | null)?.ppe ?? [];
    if ((opts.ppeTicked ?? 0) < ppe.length) return { result: 'ppe' };
  }
  const result = await respondToOffer(db, token, action, opts.reason);
  revalidatePath(`/s/${token}`);
  return { result };
}

/** A temp tells us which days of a weekly shift they're free for. Nothing is booked until a consultant confirms. */
export async function setAvailability(token: string, offerIds: string[]) {
  if (!UUID.test(token)) return { ok: false, error: 'Link not valid.' };
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('temp_id,temps(first_name,last_name,status),shifts(series_id,client)').eq('token', token).maybeSingle();
  const series = (o?.shifts as unknown as { series_id: string | null; client: string } | null);
  const t = o?.temps as unknown as { first_name: string; last_name: string; status: string } | null;
  if (!o || !series?.series_id || !t) return { ok: false, error: 'Link not valid.' };
  if (t.status !== 'active') return { ok: false, error: 'Your profile isn’t active. Please call the office.' };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const { data: days } = await db.from('shifts').select('id').eq('series_id', series.series_id).neq('status', 'cancelled').gte('shift_date', today);
  const { data: mine } = await db.from('offers').select('id,status,decline_reason').eq('temp_id', o.temp_id).in('shift_id', (days ?? []).map((d) => d.id));
  const now = new Date().toISOString();
  let yes = 0;
  for (const m of mine ?? []) {
    if (m.status === 'accepted' || m.status === 'noshow' || (m.status === 'declined' && (m.decline_reason === 'Removed by office' || m.decline_reason === PASSED_OVER))) continue;
    const available = offerIds.includes(m.id);
    if (available) yes++;
    await db.from('offers').update({ available, available_at: now, ppe_confirmed: available || undefined, responded_at: now }).eq('id', m.id);
  }
  await db.from('audit_log').insert({ actor: null, action: 'offer.availability', detail: `${t.first_name} ${t.last_name} said they can do ${yes} day${yes === 1 ? '' : 's'} of ${series.client}` });
  await weeklyReplyPush(db, { tempId: o.temp_id, name: `${t.first_name} ${t.last_name}`, seriesId: series.series_id, client: series.client, via: 'link' });
  revalidatePath(`/s/${token}`);
  return { ok: true };
}

/** The temp confirms or turns down a booking the office made. For weekly shifts this covers all their unconfirmed days. */
export async function confirmBooking(token: string, yes: boolean) {
  if (!UUID.test(token)) return { ok: false };
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('id,temp_id,temps(id,first_name,last_name),shifts(series_id)').eq('token', token).maybeSingle();
  if (!o) return { ok: false };
  const t = o.temps as unknown as { id: string; first_name: string; last_name: string };
  const series = (o.shifts as unknown as { series_id: string | null }).series_id;
  let ids: string[] = [o.id];
  if (series) {
    const { data: days } = await db.from('shifts').select('id').eq('series_id', series);
    const { data: mine } = await db.from('offers').select('id').eq('temp_id', o.temp_id).in('shift_id', (days ?? []).map((d) => d.id));
    ids = (mine ?? []).map((m) => m.id);
  }
  const items = await awaitingFor(db, o.temp_id, ids);
  await answerBooking(db, t, items, yes);
  revalidatePath(`/s/${token}`);
  return { ok: true };
}
