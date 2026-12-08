'use server';
import { createAdminClient } from '@/lib/supabase/admin';
import { toE164 } from '@/lib/phone';
import { sendToTemp } from '@/lib/sms';
import { seriesOfferText, offerWa } from '@/lib/texts';
import { seriesWhen } from '@/lib/series';
import { bookingsNear, clashes, overCap } from '@/lib/clash';
import { blockedFor } from '@/lib/clients';
import { milesBetween } from '@/lib/geo';
import { PASSED_OVER } from '@/lib/format';

const UUID = /^[0-9a-f-]{36}$/i;
export type WeekLinkResult =
  | { state: 'sent'; masked: string }
  | { state: 'already'; masked: string }
  | { state: 'unknown' }
  | { state: 'office' }
  | { state: 'busy' }
  | { state: 'closed' }
  | { state: 'error'; error: string };

const mask = (e164: string) => `07••• ••${e164.slice(-4)}`;

/**
 * Someone opened the general link for a weekly shift and typed their mobile. If they're one of our active temps,
 * they're added to the shift and texted their own link to pick days, so the link only ever reaches the real phone
 * (nobody can pick days for someone else by typing their number). Unknown numbers are sent to register.
 */
export async function requestWeekLink(seriesId: string, input: { mobile: string; website: string }): Promise<WeekLinkResult> {
  if (!UUID.test(seriesId)) return { state: 'closed' };
  if (input.website) return { state: 'sent', masked: '' }; // bot
  const mobile = toE164(input.mobile);
  if (!mobile) return { state: 'error', error: 'Enter a UK mobile number starting 07.' };
  const db = createAdminClient();

  // Stop the page being used to send lots of texts.
  const hourAgo = new Date(Date.now() - 36e5).toISOString();
  const { count: recent } = await db.from('messages').select('id', { count: 'exact', head: true }).eq('kind', 'offer_link').gte('created_at', hourAgo);
  if ((recent ?? 0) > 300) return { state: 'error', error: 'Too many requests right now. Please try again later or call the office.' };

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const { data: all } = await db.from('shifts').select('*').eq('series_id', seriesId).order('shift_date');
  const days = (all ?? []).filter((d) => d.status !== 'cancelled' && d.shift_date >= today);
  if (!days.length) return { state: 'closed' };
  const s0 = days[0];

  const { data: t } = await db.from('temps').select('id,first_name,last_name,mobile,status,lat,lng').eq('mobile', mobile).maybeSingle();
  if (!t) return { state: 'unknown' };
  if (t.status !== 'active') return { state: 'office' };
  const { data: quiet } = await db.from('temps').select('id').eq('id', t.id).eq('no_comms', true).maybeSingle();
  if (quiet) return { state: 'office' };
  if ((await blockedFor(db, s0.client_id ?? null)).has(t.id)) return { state: 'office' };

  // Their offers on this week so far.
  const { data: had } = await db.from('offers').select('id,shift_id,status,decline_reason,token').eq('temp_id', t.id).in('shift_id', (all ?? []).map((d) => d.id));
  const mine = had ?? [];
  if (mine.some((o) => o.decline_reason === 'Removed by office' || o.decline_reason === PASSED_OVER)) return { state: 'office' };

  // Already texted the link in the last 10 minutes: don't send again.
  if (mine.length) {
    const tenAgo = new Date(Date.now() - 6e5).toISOString();
    const { count } = await db.from('messages').select('id', { count: 'exact', head: true }).eq('temp_id', t.id).in('offer_id', mine.map((o) => o.id)).gte('created_at', tenAgo);
    if (count) return { state: 'already', masked: mask(mobile) };
  }

  // Add the days they can do (not booked elsewhere that day, not over their weekly hours limit).
  const have = new Set(mine.map((o) => o.shift_id));
  const fresh = days.filter((d) => !have.has(d.id));
  if (fresh.length) {
    const busy = new Map<string, { id: string }[]>();
    for (const d of fresh) {
      const near = (await bookingsNear(db, [t.id], d.shift_date)).get(t.id) ?? [];
      busy.set(d.id, near.filter((b) => b.id !== d.id && clashes(b as never, d)));
    }
    const ok: typeof fresh = [];
    for (const d of fresh) if (!(busy.get(d.id) ?? []).length && !(await overCap(db, [t.id], d)).has(t.id)) ok.push(d);
    const miles = t.lat != null && t.lng != null && s0.lat != null ? Math.round(milesBetween({ lat: s0.lat, lng: s0.lng }, { lat: t.lat, lng: t.lng }) * 10) / 10 : null;
    if (ok.length) await db.from('offers').upsert(ok.map((d) => ({ shift_id: d.id, temp_id: t.id, distance_miles: miles })), { onConflict: 'shift_id,temp_id', ignoreDuplicates: true });
  }
  const { data: now } = await db.from('offers').select('id,shift_id,status,token').eq('temp_id', t.id).in('shift_id', days.map((d) => d.id));
  const open = (now ?? []).filter((o) => o.status !== 'declined' && o.status !== 'noshow');
  if (!open.length) return { state: 'busy' };
  const dateOf = new Map(days.map((d) => [d.id, d.shift_date]));
  open.sort((a, b) => (dateOf.get(a.shift_id) ?? '').localeCompare(dateOf.get(b.shift_id) ?? ''));
  const theirDays = days.filter((d) => open.some((o) => o.shift_id === d.id));
  const info = { first: t.first_name, client: s0.client, when: seriesWhen(theirDays), pay: Number(s0.pay_rate), ppe: s0.ppe ?? [], token: open[0].token };
  const r = await sendToTemp({ db, temp: { id: t.id, mobile: t.mobile }, kind: 'offer_link', offerId: open[0].id, body: seriesOfferText(info),
    wa: { template: 'offer', vars: offerWa({ ...info, site: `${s0.site}, ${s0.site_postcode}`, duties: s0.duties ?? [] }) } });
  if (!r.ok) return r.suppressed ? { state: 'office' } : { state: 'error', error: 'We couldn’t send the text. Please try again or call the office.' };
  await db.from('audit_log').insert({ actor: null, action: 'offer.link_requested', detail: `${t.first_name} ${t.last_name} asked for ${s0.client} weekly shift (${seriesWhen(days)}) from the shared link` });
  return { state: 'sent', masked: mask(mobile) };
}
