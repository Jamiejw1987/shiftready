'use server';
import { searchTemps } from '@/lib/tempSearch';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { geocodePostcode, looksLikePostcode, milesBetween, normalisePostcode } from '@/lib/geo';
import { sendMany, sendToTemp } from '@/lib/sms';
import { offerText, offerWa, promotedText, promotedWa, noShowText, replyAccepted, appUrl, seriesOfferText, seriesBookedText, confirmAskText } from '@/lib/texts';
import { displayMobile } from '@/lib/phone';
import { shiftWhen, JOB_TYPES, PPE_OPTIONS, PASSED_OVER } from '@/lib/format';
import { bookingsNear, clashes, overCap, capMessage, lastShifts } from '@/lib/clash';
import { shiftType, type ShiftType } from '@/lib/shiftType';
import { seriesWhen, dayLabel } from '@/lib/series';
import { randomUUID } from 'crypto';
import { allRows } from '@/lib/allRows';
import { siteResolver, clientKey, postcodeKey } from '@/lib/siteNames';
import { workHistory } from '@/lib/workHistory';
import { afterBookingChange, blockedFor, clientAudit, scoresFor } from '@/lib/clients';

export type ShiftInput = {
  client: string; site: string; sitePostcode: string; date: string; start: string; end: string;
  jobType: string; duties: string; pay: number; heads: number; radius: number; ppe: string[];
  /** Several days: one offer covers them all and temps say which days they can do. */
  dates?: string[];
  /** Create the shift without texting anyone: people are added by hand. */
  noSend?: boolean;
  /** Made from a client's request: linked to it, and temps can only say they're interested until the office confirms them. */
  requestId?: string;
  /** Temps the office unticked: they don't get this offer. */
  exclude?: string[];
  /** Let temps book themselves, first come first served. Off by default: temps say they're interested and the office confirms them after a call. */
  firstCome?: boolean;
  /** Build a sign-in sheet for this shift (usually bigger sites). */
  signinSheet?: boolean;
  /** Made on a shift board: goes straight onto that board, nobody is texted (temps see it when the board is texted). */
  boardId?: string;
  /** More start/finish times on the same days (e.g. days, afters and nights at one site). Board shifts only. */
  times?: { start: string; end: string }[];
  /** Whose shift it is (their client): reports and booking alerts go to them. Defaults to whoever puts it on. */
  forUser?: string;
};

/**
 * Sites already set up at a postcode, so a new shift there joins the same site instead of starting a new one
 * (e.g. "Coventry nights" at CV8 3BB when DHL Coventry is already there). Also counts recent shift names there.
 */
export async function sitesAtPostcode(postcode: string): Promise<{ client: string; site: string }[]> {
  const { supabase } = await requireStaff();
  if (!looksLikePostcode(postcode)) return [];
  const r = await siteResolver(supabase);
  const sites = r.atPostcode(postcode).map((p) => ({ client: p.client, site: p.site }));
  // Recent shifts there that never made a pool (nobody booked yet).
  const since = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10);
  const { data } = await supabase.from('shifts').select('client,site,site_postcode').gte('shift_date', since).neq('status', 'cancelled').limit(3000);
  for (const s of data ?? []) {
    if (postcodeKey(s.site_postcode) !== postcodeKey(postcode) || r.of(s.client, s.site_postcode)) continue;
    if (!sites.some((x) => clientKey(x.client) === clientKey(s.client))) sites.push({ client: s.client, site: s.site });
  }
  return sites.slice(0, 6);
}

/** Shift boards that are switched on, for "Add to a shift board" on the Create shift form. */
export async function activeBoards() {
  const { supabase } = await requireStaff();
  const { data } = await supabase.from('boards').select('id,title').eq('active', true).order('title');
  return data ?? [];
}

/** The team list for "Whose shift is this?", plus who usually looks after each client (whoever put on their last shift). */
export async function shiftOwners() {
  const { supabase, profile } = await requireStaff();
  const since = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
  const [{ data: staff }, { data: recent }] = await Promise.all([
    supabase.from('profiles').select('id,full_name').eq('active', true).order('full_name'),
    supabase.from('shifts').select('client,sent_by,created_at').gte('shift_date', since).not('sent_by', 'is', null).order('created_at', { ascending: false }).limit(2000),
  ]);
  const lastByClient: Record<string, string> = {};
  for (const r of recent ?? []) { const k = r.client.trim().toLowerCase(); if (!lastByClient[k]) lastByClient[k] = r.sent_by!; }
  return { me: profile.id, staff: (staff ?? []).map((x) => ({ id: x.id, name: x.full_name })), lastByClient };
}

/** A temp in the "who it goes to" list, before sending. `leftOut`: a consultant unticked them when this shift went out before. */
export type Recipient = {
  id: string; name: string; miles: number; leftOut?: boolean; worked?: number; offers?: number; replied?: boolean;
  /** Their most recent shift in the last 3 weeks was a different pattern (days / afters / nights) from this one. */
  lastType?: ShiftType; otherShift?: boolean;
};
const asRecipients = (list: { id: string; first_name: string; last_name?: string | null; miles: number }[], leftOut?: Set<string>): Recipient[] =>
  list.map((t) => ({ id: t.id, name: `${t.first_name} ${t.last_name ?? ''}`.trim(), miles: Math.round(t.miles * 10) / 10, ...(leftOut?.has(t.id) ? { leftOut: true } : {}) }));
/** Adds each person's history (shifts worked, texts sent, ever replied) so the office can leave out people who never respond. */
async function withHistory(db: Parameters<typeof workHistory>[0], list: Recipient[], shift?: { id?: string; shift_date: string; start_time: string }) {
  const ids = list.map((t) => t.id);
  const [h, last] = await Promise.all([
    workHistory(db, ids).catch(() => new Map()),
    shift ? lastShifts(db, ids, shift.shift_date, shift.id).catch(() => new Map()) : Promise.resolve(new Map()),
  ]);
  const type = shift ? shiftType(shift.start_time) : null;
  return list.map((t) => {
    const x = h.get(t.id);
    const l = last.get(t.id) as { start_time: string } | undefined;
    const lastType = l ? shiftType(l.start_time) : undefined;
    return { ...t, worked: x?.worked ?? 0, offers: x?.offers ?? 0, replied: x?.replied ?? false,
      ...(lastType ? { lastType, otherShift: !!type && lastType !== type } : {}) };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuids = (list?: string[]) => [...new Set((list ?? []).filter((x) => UUID.test(x)))];
/** Who was unticked on any of these shifts (empty until the 2026-11-13-left-out.sql migration has been run). */
const leftOutOf = (rows: { left_out?: string[] | null }[] | null | undefined) => new Set((rows ?? []).flatMap((r) => r.left_out ?? []));

/**
 * Remembers who the consultant unticked, so "Send to more temps" doesn't treat them as new people later.
 * Best-effort: if the database hasn't had the left_out column added yet, sending still works as before.
 */
async function rememberLeftOut(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], filter: { id?: string; series_id?: string }, add: string[]) {
  const ids = uuids(add);
  if (!ids.length) return;
  const q = supabase.from('shifts').select('id,left_out');
  const { data, error } = filter.series_id ? await q.eq('series_id', filter.series_id) : await q.eq('id', filter.id!);
  if (error || !data) return;
  for (const row of data as { id: string; left_out?: string[] | null }[]) {
    const next = [...new Set([...(row.left_out ?? []), ...ids])];
    await supabase.from('shifts').update({ left_out: next }).eq('id', row.id);
  }
}
/** Inserts shifts with left_out; if that column doesn't exist yet, inserts without it so creating shifts never breaks. */
async function insertShifts<T extends Record<string, unknown>>(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], rows: T[], leftOut: string[]) {
  const withCol = rows.map((r) => ({ ...r, left_out: leftOut }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const first = await supabase.from('shifts').insert(withCol as any).select().order('shift_date');
  if (!first.error || !/left_out/.test(first.error.message ?? '')) return first;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return supabase.from('shifts').insert(rows as any).select().order('shift_date');
}
const without = <T extends { id: string }>(list: T[], exclude?: string[]) => {
  if (!exclude?.length) return list;
  const out = new Set(exclude);
  return list.filter((t) => !out.has(t.id));
};

type Temp = { id: string; first_name: string; last_name: string | null; mobile: string; lat: number | null; lng: number | null; job_types: string[] };

async function matchTemps(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], point: { lat: number; lng: number }, jobType: string, radius: number, clientId: string | null = null) {
  const { data } = await supabase.from('temps').select('id,first_name,last_name,mobile,lat,lng,job_types').eq('status', 'active').contains('job_types', [jobType]);
  // Never offer a client's shift to someone that client asked not to have back.
  const blocked = await blockedFor(supabase, clientId);
  // Workers with messages switched off (ongoing at a client, or imported) never get shift offers.
  // Loaded separately so offers still go out before supabase/2026-11-16-ongoing-workers.sql is run.
  const { data: off } = await supabase.from('temps').select('id').eq('no_comms', true);
  const quiet = new Set((off ?? []).map((t) => t.id as string));
  return ((data ?? []) as Temp[])
    .filter((t) => t.lat != null && t.lng != null && !blocked.has(t.id) && !quiet.has(t.id))
    .map((t) => ({ ...t, miles: milesBetween(point, { lat: t.lat!, lng: t.lng! }) }))
    .filter((t) => t.miles <= radius)
    .sort((a, b) => a.miles - b.miles);
}

/** How many temps a shift would go to, before sending. */
export async function previewReach(sitePostcode: string, jobType: string, radius: number, requestId?: string, when?: { date: string; start: string; end: string }, pattern?: { date: string; start: string }) {
  const { supabase } = await requireStaff();
  if (!looksLikePostcode(sitePostcode)) return { ok: false as const, error: 'Enter the site’s full postcode to see who it goes to.' };
  const point = await geocodePostcode(sitePostcode);
  if (!point) return { ok: false as const, error: 'Site postcode not found.' };
  const clientId = requestId ? (await supabase.from('client_requests').select('client_id').eq('id', requestId).maybeSingle()).data?.client_id ?? null : null;
  let list = await matchTemps(supabase, point, jobType, radius, clientId);
  // Leave out anyone who already has a shift that day: they won't be sent it.
  let busy = 0;
  let s: { shift_date: string; start_time: string; end_time: string } | undefined;
  if (when && /^\d{4}-\d{2}-\d{2}$/.test(when.date) && /^\d{2}:\d{2}$/.test(when.start) && /^\d{2}:\d{2}$/.test(when.end)) {
    s = { shift_date: when.date, start_time: when.start, end_time: when.end };
    const booked = await bookingsNear(supabase, list.map((t) => t.id), when.date);
    const free = list.filter((t) => !(booked.get(t.id) ?? []).some((b) => clashes(b, s!)));
    busy = list.length - free.length;
    list = free;
  }
  // Days / afters / nights: so people on a different pattern can be unticked (several-day shifts too).
  if (!s && pattern && /^\d{4}-\d{2}-\d{2}$/.test(pattern.date) && /^\d{2}:\d{2}$/.test(pattern.start)) s = { shift_date: pattern.date, start_time: pattern.start, end_time: pattern.start };
  return { ok: true as const, count: list.length, busy, temps: await withHistory(supabase, asRecipients(list), s) };
}

export async function createAndSendShift(input: ShiftInput): Promise<{ ok: false; error: string } | never> {
  const { supabase, profile } = await requireStaff();
  const problems: string[] = [];
  if (!input.client.trim()) problems.push('client');
  if (!input.site.trim()) problems.push('site address');
  if (!looksLikePostcode(input.sitePostcode)) problems.push('site postcode');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) problems.push('date');
  if (!/^\d{2}:\d{2}$/.test(input.start) || !/^\d{2}:\d{2}$/.test(input.end)) problems.push('start and finish times');
  if (!(JOB_TYPES as readonly string[]).includes(input.jobType)) problems.push('job type');
  if (!(input.pay > 0)) problems.push('pay rate');
  if (!(input.heads >= 1 && input.heads <= 200)) problems.push('heads needed (1 to 200)');
  if (!(input.radius > 0 && input.radius <= 100)) problems.push('radius (1 to 100 miles)');
  if (problems.length) return { ok: false, error: 'Check the ' + problems.join(', ') + '.' };
  if (input.date < new Date().toISOString().slice(0, 10)) return { ok: false, error: 'That date is in the past.' };

  // Putting a shift on for someone else (e.g. they're out of the office): it still counts as theirs.
  if (input.forUser && input.forUser !== profile.id) {
    const { data: owner } = await supabase.from('profiles').select('id,full_name').eq('id', input.forUser).eq('active', true).maybeSingle();
    if (!owner) return { ok: false, error: 'Pick whose shift this is again: that person isn’t on the team.' };
    await audit(supabase, profile.id, 'shift.created_for', `${profile.full_name} put on a ${input.client.trim()} shift (${input.date}) for ${owner.full_name}`);
  } else input = { ...input, forUser: profile.id };

  if (input.boardId) return createForBoard(supabase, profile, input);

  // Made from a client request: one day, linked to the request and its client and site.
  let link: { client_id: string; site_id: string; request_id: string; confirm_first: true } | null = null;
  let req: { id: string; status: string; client_id: string; site_id: string } | null = null;
  if (input.requestId) {
    const { data: r } = await supabase.from('client_requests').select('id,status,client_id,site_id').eq('id', input.requestId).maybeSingle();
    if (!r) return { ok: false, error: 'Request not found.' };
    if (r.status === 'cancelled') return { ok: false, error: 'The client cancelled this request.' };
    const { data: already } = await supabase.from('shifts').select('id').eq('request_id', r.id).neq('status', 'cancelled').maybeSingle();
    if (already) return { ok: false, error: 'There’s already a shift for this request. Refresh the page.' };
    req = r;
    link = { client_id: r.client_id, site_id: r.site_id, request_id: r.id, confirm_first: true };
  }
  const dates = link ? [] : [...new Set((input.dates ?? []).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort();
  if (dates.length > 1) return createSeries(supabase, profile, input, dates);

  const pc = normalisePostcode(input.sitePostcode);
  const point = await geocodePostcode(pc);
  if (!point) return { ok: false, error: `We couldn’t find the postcode ${pc}.` };

  const { data: inserted, error } = await insertShifts(supabase, [{
      client: input.client.trim(), site: input.site.trim(), site_postcode: pc, lat: point.lat, lng: point.lng,
      shift_date: input.date, start_time: input.start, end_time: input.end, job_type: input.jobType,
      duties: input.duties.split('\n').map((s) => s.trim()).filter(Boolean),
      pay_rate: Math.round(input.pay * 100) / 100, heads: Math.round(input.heads), radius_miles: input.radius,
      ppe: input.ppe.filter((p) => (PPE_OPTIONS as readonly string[]).includes(p)), sent_by: input.forUser ?? profile.id,
      confirm_first: !input.firstCome,
      ...(link ?? {}),
    }], input.noSend ? [] : uuids(input.exclude));
  const shift = inserted?.[0];
  if (error || !shift) return { ok: false, error: 'Couldn’t save the shift. Try again.' };
  if (input.signinSheet) await supabase.from('shifts').update({ signin_sheet: true }).eq('id', shift.id);
  if (req) {
    const now = new Date().toISOString();
    await supabase.from('client_requests').update({ status: 'acknowledged', acknowledged_by: profile.id, acknowledged_at: now, updated_at: now }).eq('id', req.id).eq('status', 'submitted');
    await clientAudit(supabase, { actor: profile.id, action: 'request.shift_created', clientId: req.client_id, entity: 'request', entityId: req.id,
      detail: `${profile.full_name} made a shift from ${shift.client}'s request (${shiftWhen(shift)}, ${shift.heads} needed, £${Number(shift.pay_rate).toFixed(2)}/hr)${input.noSend ? '' : ' and sent it out'}` });
  }

  if (input.noSend) {
    await audit(supabase, profile.id, 'shift.created', `Created ${shift.client} shift (${shiftWhen(shift)}, ${shift.heads} needed) without sending it out`);
    revalidatePath('/shifts');
    redirect(`/shifts/${shift.id}?manual=1`);
  }
  const matched = without(await matchTemps(supabase, point, input.jobType, input.radius, shift.client_id ?? null), input.exclude);
  // Skip anyone who already has a shift that day (booked or provisionally accepted).
  const booked = await bookingsNear(supabase, matched.map((t) => t.id), shift.shift_date);
  // ...and anyone it would take over their weekly hours limit.
  const capped = await overCap(supabase, matched.map((t) => t.id), shift);
  const temps = matched.filter((t) => !capped.has(t.id) && !(booked.get(t.id) ?? []).some((b) => clashes(b, shift)));
  const busy = matched.length - temps.length;
  let sent = 0, failed = 0;
  if (temps.length) {
    const { data: offers } = await supabase
      .from('offers')
      .insert(temps.map((t) => ({ shift_id: shift.id, temp_id: t.id, distance_miles: Math.round(t.miles * 10) / 10 })))
      .select('id,temp_id,token');
    const byTemp = new Map(temps.map((t) => [t.id, t]));
    const res = await sendMany(offers ?? [], (o) => {
      const t = byTemp.get(o.temp_id)!;
      const info = { first: t.first_name, client: shift.client, when: shiftWhen(shift), site: `${shift.site}, ${shift.site_postcode}`, pay: Number(shift.pay_rate), duties: shift.duties ?? [], ppe: shift.ppe ?? [], token: o.token, interestOnly: !!shift.confirm_first };
      return sendToTemp({ db: supabase, temp: t, kind: 'offer', offerId: o.id, sentBy: profile.id, body: offerText(info), wa: { template: 'offer', vars: offerWa(info) } });
    });
    sent = res.sent; failed = res.failed;
  }
  await audit(supabase, profile.id, 'shift.sent', `Sent ${shift.client} shift (${shiftWhen(shift)}, ${shift.heads} needed) to ${sent} temps${failed ? `, ${failed} texts failed` : ''}${busy ? `. ${busy} already have a shift that day were skipped` : ''}`);
  revalidatePath('/shifts');
  redirect(`/shifts/${shift.id}?sent=${sent}&failed=${failed}&busy=${busy}`);
}

export async function noShow(offerId: string) {
  const { supabase, profile } = await requireStaff();
  const { data: o } = await supabase.from('offers').select('id,shift_id,temp_id,awaiting_confirm,temps(first_name,last_name,mobile,status),shifts(client,shift_date,start_time,end_time)').eq('id', offerId).single();
  // More booked than the client asked for: an extra covers this place, so nobody on standby is promoted.
  const [{ count: bookedNow }, { data: sh0 }] = await Promise.all([
    supabase.from('offers').select('id', { count: 'exact', head: true }).eq('shift_id', o?.shift_id ?? '').eq('status', 'accepted'),
    supabase.from('shifts').select('heads').eq('id', o?.shift_id ?? '').maybeSingle(),
  ]);
  const coveredByExtra = !!sh0 && (bookedNow ?? 0) > sh0.heads;
  let promotedId: string | null = null, error: unknown = null;
  if (coveredByExtra) {
    const r = await createAdminClient().from('offers').update({ status: 'noshow' }).eq('id', offerId).eq('status', 'accepted');
    error = r.error;
  } else {
    const r = await supabase.rpc('mark_no_show', { p_offer_id: offerId });
    promotedId = r.data as string | null; error = r.error;
  }
  if (error || !o) return { ok: false, error: 'Couldn’t mark this no-show. Refresh and try again.' };
  const t = o.temps as unknown as { first_name: string; last_name: string; mobile: string; status: string };
  const sh = o.shifts as unknown as { client: string; shift_date: string; start_time: string; end_time: string };
  let detail = `Marked ${t.first_name} ${t.last_name} as no-show`;
  // Let the temp know, in case they did attend but weren't recorded (e.g. didn't clock in).
  if (t.status !== 'out') {
    const r = await sendToTemp({ db: supabase, temp: { id: o.temp_id, mobile: t.mobile }, kind: 'system', offerId, sentBy: profile.id, body: noShowText(t.first_name, sh.client, shiftWhen(sh)) });
    detail += r.ok ? ' and texted them' : ' (text to them failed)';
  }
  if (promotedId) {
    const { data: p } = await supabase.from('offers').select('token,temp_id,temps(first_name,last_name,mobile),shifts(client,shift_date,start_time,end_time)').eq('id', promotedId).single();
    if (p) {
      const pt = p.temps as unknown as { first_name: string; last_name: string; mobile: string };
      const ps = p.shifts as unknown as { client: string; shift_date: string; start_time: string; end_time: string };
      const info = { first: pt.first_name, client: ps.client, when: shiftWhen(ps), token: p.token };
      await sendToTemp({ db: supabase, temp: { id: p.temp_id, mobile: pt.mobile }, kind: 'promoted', offerId: promotedId, sentBy: profile.id, body: promotedText(info), wa: { template: 'promoted', vars: promotedWa(info) } });
      detail += `. ${pt.first_name} ${pt.last_name} promoted from standby and texted`;
    }
  } else if (coveredByExtra) detail += '. An extra covers their place';
  else detail += '. Nobody on standby, slot reopened';
  await audit(supabase, profile.id, 'shift.noshow', detail);
  await afterBookingChange(supabase, o.shift_id, o.awaiting_confirm ? undefined : { first: t.first_name, last: t.last_name });
  revalidatePath(`/shifts/${o.shift_id}`);
  return { ok: true };
}

export async function cancelShift(shiftId: string) {
  const { supabase, profile } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('*').eq('id', shiftId).single();
  if (!s || s.status === 'cancelled') return { ok: false, error: 'Shift not found or already cancelled.' };
  await supabase.from('shifts').update({ status: 'cancelled' }).eq('id', shiftId);
  const { data: booked } = await supabase.from('offers').select('temp_id,temps(first_name,mobile)').eq('shift_id', shiftId).in('status', ['accepted', 'standby']);
  const res = await sendMany(booked ?? [], (b) => {
    const t = b.temps as unknown as { first_name: string; mobile: string };
    return sendToTemp({ db: supabase, temp: { id: b.temp_id, mobile: t.mobile }, kind: 'system', sentBy: profile.id, body: `Hi ${t.first_name}, sorry, the ${s.client} shift on ${shiftWhen(s)} has been cancelled by the client. You don't need to attend. - Staff Selection` });
  });
  await audit(supabase, profile.id, 'shift.cancelled', `Cancelled ${s.client} shift (${shiftWhen(s)}). ${res.sent} booked temps texted`);
  if (s.request_id) {
    // The client sees it as cancelled in their portal (unless they cancelled it themselves).
    const now = new Date().toISOString();
    const { data: r } = await supabase.from('client_requests').update({ status: 'cancelled', cancelled_at: now, cancelled_by_client: false, cancel_reason: 'Cancelled by Staff Selection', updated_at: now })
      .eq('id', s.request_id).neq('status', 'cancelled').select('id').maybeSingle();
    if (r) await clientAudit(supabase, { actor: profile.id, action: 'request.cancelled_by_office', clientId: s.client_id, entity: 'request', entityId: s.request_id, detail: `${profile.full_name} cancelled ${s.client}'s shift (${shiftWhen(s)})` });
  }
  revalidatePath(`/shifts/${shiftId}`);
  revalidatePath('/shifts');
  return { ok: true };
}

/**
 * Admins can delete a shift that nobody worked: cancelled shifts, and shifts with no one booked or marked no-show
 * (test shifts, mistakes). Shifts people actually worked are kept as a record (pay, holiday, 12-week rule).
 */
export async function deleteShift(shiftId: string) {
  const { supabase, profile } = await requireStaff({ admin: true });
  const { data: s } = await supabase.from('shifts').select('id,client,shift_date,start_time,end_time,status,offers(status)').eq('id', shiftId).maybeSingle();
  if (!s) return { ok: false, error: 'Shift not found.' };
  const worked = ((s.offers ?? []) as { status: string }[]).some((o) => o.status === 'accepted' || o.status === 'noshow');
  if (worked && s.status !== 'cancelled') return { ok: false, error: 'Someone was booked on this shift, so it’s kept as a record. Cancel it first if it didn’t go ahead.' };
  const { error } = await createAdminClient().from('shifts').delete().eq('id', shiftId);
  if (error) return { ok: false, error: 'Couldn’t delete. Try again.' };
  await audit(supabase, profile.id, 'shift.deleted', `Deleted ${s.client} shift (${shiftWhen(s)})`);
  revalidatePath('/shifts');
  return { ok: true };
}

/**
 * The office has called a booked temp and they've said they're coming: confirms them without waiting for a text.
 * Clears "waiting for them to confirm" and answers the day-before "still coming?" check-in, so nobody is chased.
 * Nothing is texted to the temp.
 */
export async function confirmByPhone(offerId: string) {
  const { supabase, profile } = await requireStaff();
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('id,status,shift_id,awaiting_confirm,checkin_sent_at,checkin_reply,temps(first_name,last_name),shifts(client,shift_date,start_time,end_time)').eq('id', offerId).maybeSingle();
  if (!o || o.status !== 'accepted') return { ok: false, error: 'They’re not booked on this shift any more. Refresh the page.' };
  const checkinOpen = !!o.checkin_sent_at && !o.checkin_reply;
  if (!o.awaiting_confirm && !checkinOpen) return { ok: false, error: 'Already confirmed. Refresh the page.' };
  const now = new Date().toISOString();
  const { error } = await db.from('offers').update({
    awaiting_confirm: false,
    ...(o.awaiting_confirm ? { responded_at: now } : {}),
    ...(checkinOpen ? { checkin_reply: 'phone', checkin_replied_at: now, checkin_alerted_at: now } : {}),
  }).eq('id', offerId);
  if (error) return { ok: false, error: 'Couldn’t confirm. Try again.' };
  const t = o.temps as unknown as { first_name: string; last_name: string } | null;
  const s = o.shifts as unknown as { client: string; shift_date: string; start_time: string; end_time: string };
  // Kept so the shift page shows it in green. Skipped quietly if 2026-11-25-phone-confirm.sql hasn't been run yet.
  await db.from('offers').update({ phone_confirmed_at: now, phone_confirmed_by: profile.id }).eq('id', offerId);
  await audit(supabase, profile.id, 'offer.confirmed_by_phone', `Confirmed ${t?.first_name} ${t?.last_name} by phone for ${s.client} (${shiftWhen(s)})`);
  // Client-requested shifts: the client only sees them, and hears it's full, once they've confirmed.
  if (o.awaiting_confirm) await afterBookingChange(db, o.shift_id);
  revalidatePath(`/shifts/${o.shift_id}`); revalidatePath('/planner');
  return { ok: true };
}

/**
 * Quietly passes over someone who said they're interested: takes them off this shift's interested list without
 * texting them. Nothing counts against them and they still get other shift offers. If they open the link or reply
 * again they're told the shift is covered.
 */
export async function passOver(offerId: string) {
  const { supabase, profile } = await requireStaff();
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('id,status,shift_id,temps(first_name,last_name),shifts(client,shift_date,start_time,end_time)').eq('id', offerId).maybeSingle();
  if (!o || o.status !== 'interested') return { ok: false, error: 'They’re not on the interested list any more. Refresh the page.' };
  const { error } = await db.from('offers').update({ status: 'declined', decline_reason: PASSED_OVER, standby_at: null, awaiting_confirm: false }).eq('id', offerId).eq('status', 'interested');
  if (error) return { ok: false, error: 'Couldn’t update. Try again.' };
  const t = o.temps as unknown as { first_name: string; last_name: string } | null;
  const s = o.shifts as unknown as { client: string; shift_date: string; start_time: string; end_time: string };
  await audit(supabase, profile.id, 'offer.passed_over', `Passed over ${t?.first_name} ${t?.last_name} for ${s.client} (${shiftWhen(s)}). Not told.`);
  revalidatePath(`/shifts/${o.shift_id}`);
  return { ok: true };
}

/**
 * Takes a booked temp off a shift without recording a no-show (double booking, change of plan, client request).
 * The first person on standby who has no other shift that day is moved up and texted; otherwise the place reopens.
 */
export async function removeFromShift(offerId: string) {
  const { supabase, profile } = await requireStaff();
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('id,status,awaiting_confirm,shift_id,temp_id,temps(first_name,last_name,mobile,status),shifts(id,client,shift_date,start_time,end_time,status)').eq('id', offerId).maybeSingle();
  if (!o || o.status !== 'accepted') return { ok: false, error: 'They’re not booked on this shift any more. Refresh the page.' };
  const t = o.temps as unknown as { first_name: string; last_name: string; mobile: string; status: string };
  const s = o.shifts as unknown as { id: string; client: string; shift_date: string; start_time: string; end_time: string; status: string };
  await db.from('offers').update({ status: 'declined', decline_reason: 'Removed by office', standby_at: null }).eq('id', offerId);
  let detail = `Took ${t.first_name} ${t.last_name} off ${s.client} (${shiftWhen(s)})`;
  if (t.status !== 'out') await sendToTemp({ db, temp: { id: o.temp_id, mobile: t.mobile }, kind: 'system', offerId, sentBy: profile.id, body: `Hi ${t.first_name}, you've been taken off the ${s.client} shift on ${shiftWhen(s)}. You don't need to attend. Call the office if you have any questions. - Staff Selection` });

  // Move up the first person on standby who has no other shift that day.
  const { data: standby } = await db.from('offers').select('id,temp_id,token,temps(first_name,last_name,mobile)').eq('shift_id', s.id).eq('status', 'standby').order('standby_at');
  const booked = await bookingsNear(db, (standby ?? []).map((x) => x.temp_id), s.shift_date);
  const capped = await overCap(db, (standby ?? []).map((x) => x.temp_id), s);
  const next = (standby ?? []).find((x) => !capped.has(x.temp_id) && !(booked.get(x.temp_id) ?? []).some((b) => b.id !== s.id && clashes(b, s)));
  if (next && s.status !== 'cancelled') {
    await db.from('offers').update({ status: 'accepted', responded_at: new Date().toISOString(), standby_at: null }).eq('id', next.id);
    const pt = next.temps as unknown as { first_name: string; last_name: string; mobile: string };
    const info = { first: pt.first_name, client: s.client, when: shiftWhen(s), token: next.token };
    await sendToTemp({ db, temp: { id: next.temp_id, mobile: pt.mobile }, kind: 'promoted', offerId: next.id, sentBy: profile.id, body: promotedText(info), wa: { template: 'promoted', vars: promotedWa(info) } });
    detail += `. ${pt.first_name} ${pt.last_name} moved up from standby and texted`;
  } else if (s.status === 'filled') {
    await db.from('shifts').update({ status: 'open' }).eq('id', s.id);
    detail += '. Place reopened';
  }
  await audit(supabase, profile.id, 'shift.removed', detail);
  await afterBookingChange(db, s.id, o.awaiting_confirm ? undefined : { first: t.first_name, last: t.last_name });
  revalidatePath(`/shifts/${s.id}`);
  return { ok: true };
}

/** Temps who'd be new for this shift: matching, within the radius, not sent it before, and with no other shift that day. */
async function newTempsFor(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], shiftId: string, radius: number) {
  const { data: s } = await supabase.from('shifts').select('*').eq('id', shiftId).maybeSingle();
  if (!s || s.lat == null || s.lng == null) return { s: null, temps: [] as (Temp & { miles: number })[], busy: 0 };
  const matched = await matchTemps(supabase, { lat: s.lat, lng: s.lng }, s.job_type, radius, s.client_id ?? null);
  const { data: already } = await supabase.from('offers').select('temp_id').eq('shift_id', shiftId);
  const sent = new Set((already ?? []).map((o) => o.temp_id));
  const fresh = matched.filter((t) => !sent.has(t.id));
  const booked = await bookingsNear(supabase, fresh.map((t) => t.id), s.shift_date);
  const capped = await overCap(supabase, fresh.map((t) => t.id), s);
  const temps = fresh.filter((t) => !capped.has(t.id) && !(booked.get(t.id) ?? []).some((b) => clashes(b, s)));
  return { s, temps, busy: fresh.length - temps.length, leftOut: leftOutOf([s]) };
}

export async function previewMore(shiftId: string, radius: number) {
  const { supabase } = await requireStaff();
  if (!(radius > 0 && radius <= 100)) return { ok: false as const, error: 'Radius must be 1 to 100 miles.' };
  const { s, temps, busy, leftOut } = await newTempsFor(supabase, shiftId, radius);
  if (!s) return { ok: false as const, error: 'Shift not found.' };
  return { ok: true as const, count: temps.length, busy, temps: await withHistory(supabase, asRecipients(temps, leftOut), s) };
}

/** Sends an open shift to temps who haven't had it yet (e.g. newly added temps, or a wider radius). Nobody gets it twice. */
export async function sendToMore(shiftId: string, radius: number, exclude: string[] = []) {
  const { supabase, profile } = await requireStaff();
  if (!(radius > 0 && radius <= 100)) return { ok: false, error: 'Radius must be 1 to 100 miles.' };
  const found = await newTempsFor(supabase, shiftId, radius);
  const { s, busy } = found;
  const temps = without(found.temps, exclude);
  if (!s) return { ok: false, error: 'Shift not found.' };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  if (s.status === 'cancelled' || s.shift_date < today) return { ok: false, error: 'This shift is cancelled or has passed.' };
  if (!temps.length) return { ok: false, error: found.temps.length ? 'Everyone is unticked. Tick at least one person.' : 'There’s nobody new to send it to. Try a bigger radius, or add more temps.' };
  const { data: offers } = await supabase
    .from('offers')
    .upsert(temps.map((t) => ({ shift_id: s.id, temp_id: t.id, distance_miles: Math.round(t.miles * 10) / 10 })), { onConflict: 'shift_id,temp_id', ignoreDuplicates: true })
    .select('id,temp_id,token');
  const byTemp = new Map(temps.map((t) => [t.id, t]));
  const res = await sendMany(offers ?? [], (o) => {
    const t = byTemp.get(o.temp_id)!;
    const info = { first: t.first_name, client: s.client, when: shiftWhen(s), site: `${s.site}, ${s.site_postcode}`, pay: Number(s.pay_rate), duties: s.duties ?? [], ppe: s.ppe ?? [], token: o.token, interestOnly: !!s.confirm_first };
    return sendToTemp({ db: supabase, temp: t, kind: 'offer', offerId: o.id, sentBy: profile.id, body: offerText(info), wa: { template: 'offer', vars: offerWa(info) } });
  });
  if (radius > Number(s.radius_miles)) await supabase.from('shifts').update({ radius_miles: radius }).eq('id', s.id);
  await rememberLeftOut(supabase, { id: s.id }, exclude);
  await audit(supabase, profile.id, 'shift.sent_more', `Sent ${s.client} shift (${shiftWhen(s)}) to ${res.sent} more temps${res.failed ? `, ${res.failed} failed` : ''}${radius > Number(s.radius_miles) ? `, radius now ${radius} mi` : ''}`);
  revalidatePath(`/shifts/${s.id}`);
  return { ok: true, message: `Sent to ${res.sent} more temp${res.sent === 1 ? '' : 's'}${res.failed ? ` (${res.failed} failed)` : ''}${busy ? `. ${busy} already have a shift that day were skipped` : ''}.` };
}

/** Finds active temps by name or mobile to book onto a shift by hand. */
export async function findTempsForShift(shiftId: string, q: string) {
  const { supabase } = await requireStaff();
  const query = q.trim();
  if (query.length < 2) return [];
  const hits = await searchTemps(supabase, query, ['active', 'hold', 'pending']);
  const { data: s } = await supabase.from('shifts').select('id,shift_date,start_time,end_time,client_id').eq('id', shiftId).maybeSingle();
  const { data: mine } = await supabase.from('offers').select('temp_id,status').eq('shift_id', shiftId).in('temp_id', hits.map((h) => h.id));
  const booked = s ? await bookingsNear(supabase, hits.map((h) => h.id), s.shift_date) : new Map();
  const scores = await scoresFor(supabase, hits.map((h) => h.id), s?.client_id ?? null);
  const capped = s ? await overCap(supabase, hits.map((h) => h.id), s) : new Map();
  return hits.map((t) => ({
    blocked: !!scores.get(t.id)?.blocked,
    clientStars: scores.get(t.id)?.client ?? null,
    stars: scores.get(t.id)?.overall ?? null,
    id: t.id, name: `${t.first_name} ${t.last_name}`, mobile: displayMobile(t.mobile), postcode: t.postcode, status: t.status,
    onShift: (mine ?? []).some((o) => o.temp_id === t.id && o.status === 'accepted'),
    clash: s ? (booked.get(t.id) ?? []).some((b: { id: string }) => b.id !== s.id && clashes(b as never, s)) : false,
    overHours: capped.has(t.id) ? capMessage(t.first_name, capped.get(t.id)!) : '',
  }));
}

/** Books a temp onto a shift by hand, e.g. they rang or texted the office to confirm. */
export type BookMode = 'ask' | 'tell' | 'silent';

/** Books a temp onto a shift by hand. 'ask' texts them to confirm (they hold the place until they reply); 'tell' just tells them they're booked. */
export async function addToShift(shiftId: string, tempId: string, mode: BookMode, extra = false) {
  const textThem = mode !== 'silent';
  const { supabase, profile } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('*').eq('id', shiftId).maybeSingle();
  const { data: t } = await supabase.from('temps').select('id,first_name,last_name,mobile,status,registered_at,bank_on_file,reg_token').eq('id', tempId).maybeSingle();
  if (!s || !t) return { ok: false, error: 'Not found. Refresh the page.' };
  if (s.status === 'cancelled') return { ok: false, error: 'This shift is cancelled.' };
  if (t.status !== 'active') return { ok: false, error: `${t.first_name} isn’t active (${t.status === 'hold' ? 'on hold' : 'hasn’t opted in yet'}), so can’t be booked.` };
  const { count } = await supabase.from('offers').select('id', { count: 'exact', head: true }).eq('shift_id', s.id).eq('status', 'accepted');
  // Extra: booked on top of what the client asked for (cover for no-shows). Heads stay as the client's number, so
  // reports show "20 needed, 20 filled + 2 extras"; if someone no-shows, an extra simply covers their place.
  const addPlace = (count ?? 0) >= s.heads;
  if (addPlace && !extra) return { ok: false, error: 'This shift is already full. Take someone off first, or increase the heads.' };
  const clash = (await bookingsNear(supabase, [t.id], s.shift_date)).get(t.id)?.find((b) => b.id !== s.id && clashes(b, s));
  if (clash) return { ok: false, error: `${t.first_name} already has a shift that day (${clash.client}). One shift a day.` };
  const cap = (await overCap(supabase, [t.id], s)).get(t.id);
  if (cap) return { ok: false, error: `${capMessage(t.first_name, cap)} They can’t be booked on.` };
  if ((await blockedFor(supabase, s.client_id ?? null)).has(t.id)) return { ok: false, error: `${s.client} asked for ${t.first_name} not to return, so they can’t be booked on. An admin can lift this on the client’s page.` };
  const now = new Date().toISOString();
  const { data: o, error } = await supabase.from('offers')
    .upsert({ shift_id: s.id, temp_id: t.id, status: 'accepted', responded_at: now, standby_at: null, decline_reason: null, awaiting_confirm: mode === 'ask', confirm_asked_at: mode === 'ask' ? now : null }, { onConflict: 'shift_id,temp_id' })
    .select('id,token').single();
  if (error || !o) return { ok: false, error: 'Couldn’t book them on. Try again.' };
  if (addPlace) await supabase.from('shifts').update({ status: 'filled' }).eq('id', s.id);
  else if ((count ?? 0) + 1 >= s.heads) await supabase.from('shifts').update({ status: 'filled' }).eq('id', s.id);
  if (mode === 'ask') await sendToTemp({ db: supabase, temp: t, kind: 'confirm', offerId: o.id, sentBy: profile.id, body: confirmAskText(t.first_name, s.client, shiftWhen(s), `${s.site}, ${s.site_postcode}`, o.token) });
  else if (mode === 'tell') await sendToTemp({ db: supabase, temp: t, kind: 'system', offerId: o.id, sentBy: profile.id, body: replyAccepted(s.client, shiftWhen(s), `${s.site}, ${s.site_postcode}`, t.registered_at && !t.bank_on_file ? t.reg_token : null) });
  await audit(supabase, profile.id, 'shift.added_manually', `Booked ${t.first_name} ${t.last_name} onto ${s.client} (${shiftWhen(s)}) by hand${addPlace ? ` as an extra (client asked for ${s.heads}, now ${(count ?? 0) + 1} booked)` : ''}${mode === 'ask' ? ' and asked them to confirm' : textThem ? ' and texted them' : ''}`);
  await afterBookingChange(supabase, s.id);
  revalidatePath(`/shifts/${s.id}`);
  revalidatePath('/signin');
  const asExtra = addPlace ? ' as an extra' : '';
  return { ok: true, message: mode === 'ask' ? `${t.first_name} is booked on${asExtra} and has been asked to confirm. The board shows when they reply.` : `${t.first_name} is booked on${asExtra}${textThem ? ' and has been texted' : ''}.` };
}

export type ShiftEdit = { heads: number; pay: number; start: string; end: string; duties: string; ppe: string[]; notify: boolean };

/**
 * Edits an existing shift: number of people needed, pay, times, duties and PPE.
 * Extra places are offered to standby first (in order, if they're free); booked temps can be texted about changes.
 */
export async function updateShift(shiftId: string, e: ShiftEdit) {
  const { supabase, profile } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('*').eq('id', shiftId).maybeSingle();
  if (!s) return { ok: false, error: 'Shift not found.' };
  if (s.status === 'cancelled') return { ok: false, error: 'This shift is cancelled.' };
  const heads = Math.round(e.heads), pay = Math.round(e.pay * 100) / 100;
  if (!(heads >= 1 && heads <= 200)) return { ok: false, error: 'People needed must be 1 to 200.' };
  if (!(pay > 0)) return { ok: false, error: 'Enter the pay rate.' };
  if (!/^\d{2}:\d{2}$/.test(e.start) || !/^\d{2}:\d{2}$/.test(e.end)) return { ok: false, error: 'Check the start and finish times.' };
  const { data: offers } = await supabase.from('offers').select('id,temp_id,status,token,standby_at,temps(first_name,mobile,status)').eq('shift_id', s.id);
  const booked = (offers ?? []).filter((o) => o.status === 'accepted');
  // Fewer than are booked is fine: the rest count as extras (cover on top of what the client asked for).

  const ppe = e.ppe.filter((x) => (PPE_OPTIONS as readonly string[]).includes(x));
  const duties = e.duties.split('\n').map((x) => x.trim()).filter(Boolean);
  const changes: string[] = [];
  if (heads !== s.heads) changes.push(`people needed ${s.heads} → ${heads}`);
  if (pay !== Number(s.pay_rate)) changes.push(`pay £${Number(s.pay_rate).toFixed(2)} → £${pay.toFixed(2)}`);
  if (e.start !== s.start_time.slice(0, 5) || e.end !== s.end_time.slice(0, 5)) changes.push(`times ${s.start_time.slice(0, 5)}-${s.end_time.slice(0, 5)} → ${e.start}-${e.end}`);
  if (JSON.stringify(duties) !== JSON.stringify(s.duties ?? [])) changes.push('duties');
  if (JSON.stringify([...ppe].sort()) !== JSON.stringify([...(s.ppe ?? [])].sort())) changes.push('PPE');
  if (!changes.length) return { ok: false, error: 'Nothing has changed.' };

  const updated = { ...s, heads, pay_rate: pay, start_time: e.start, end_time: e.end, duties, ppe };
  await supabase.from('shifts').update({ heads, pay_rate: pay, start_time: e.start, end_time: e.end, duties, ppe, status: booked.length >= heads ? 'filled' : 'open' }).eq('id', s.id);

  // Fill any new places from standby, in the order people joined it, skipping anyone who now has another shift that day.
  let promoted = 0;
  const free = heads - booked.length;
  if (free > 0) {
    const standby = (offers ?? []).filter((o) => o.status === 'standby').sort((a, b) => (a.standby_at ?? '').localeCompare(b.standby_at ?? ''));
    const busy = await bookingsNear(supabase, standby.map((o) => o.temp_id), updated.shift_date);
    const capped = await overCap(supabase, standby.map((o) => o.temp_id), updated);
    for (const o of standby) {
      if (promoted >= free) break;
      if (capped.has(o.temp_id) || (busy.get(o.temp_id) ?? []).some((b) => b.id !== s.id && clashes(b, updated))) continue;
      await supabase.from('offers').update({ status: 'accepted', responded_at: new Date().toISOString(), standby_at: null }).eq('id', o.id);
      const t = o.temps as unknown as { first_name: string; mobile: string };
      const info = { first: t.first_name, client: s.client, when: shiftWhen(updated), token: o.token };
      await sendToTemp({ db: supabase, temp: { id: o.temp_id, mobile: t.mobile }, kind: 'promoted', offerId: o.id, sentBy: profile.id, body: promotedText(info), wa: { template: 'promoted', vars: promotedWa(info) } });
      promoted++;
    }
    if (booked.length + promoted >= heads) await supabase.from('shifts').update({ status: 'filled' }).eq('id', s.id);
  }

  // If the times changed, flag anyone booked who'd now be over their weekly hours limit (they stay booked; the office decides).
  const overNow = updated.start_time !== s.start_time || updated.end_time !== s.end_time
    ? await overCap(supabase, booked.map((o) => o.temp_id), updated) : new Map();
  const overNames = booked.filter((o) => overNow.has(o.temp_id)).map((o) => (o.temps as unknown as { first_name: string }).first_name);

  // Tell booked temps about changes that affect them (not just the number of people needed).
  let told = 0;
  const affecting = changes.filter((c) => !c.startsWith('people needed'));
  if (e.notify && affecting.length) {
    const res = await sendMany(booked, (o) => {
      const t = o.temps as unknown as { first_name: string; mobile: string; status: string };
      return sendToTemp({ db: supabase, temp: { id: o.temp_id, mobile: t.mobile }, kind: 'system', offerId: o.id, sentBy: profile.id,
        body: `Hi ${t.first_name}, your ${s.client} shift has changed. It's now ${shiftWhen(updated)}, £${pay.toFixed(2)}/hr${ppe.length ? `. Bring: ${ppe.join(', ').toLowerCase()}` : ''}. Details: ${appUrl()}/s/${o.token} - Staff Selection` });
    });
    told = res.sent;
  }
  await audit(supabase, profile.id, 'shift.edited', `Edited ${s.client} shift (${shiftWhen(updated)}): ${changes.join(', ')}${promoted ? `. ${promoted} moved up from standby` : ''}${told ? `. ${told} booked temps texted` : ''}`);
  await afterBookingChange(supabase, s.id);
  revalidatePath(`/shifts/${s.id}`);
  revalidatePath('/shifts');
  return { ok: true, message: `Saved.${promoted ? ` ${promoted} moved up from standby and texted.` : ''}${told ? ` ${told} booked temp${told === 1 ? '' : 's'} texted about the change.` : ''}${free - promoted > 0 ? ` ${free - promoted} place${free - promoted === 1 ? '' : 's'} still to fill: use Send to more temps or Add someone by hand.` : ''}${overNames.length ? ` Warning: ${overNames.join(', ')} ${overNames.length === 1 ? 'is' : 'are'} now over their weekly hours limit. Take them off or shorten the shift.` : ''}` };
}

type Db = Awaited<ReturnType<typeof requireStaff>>['supabase'];
type Me = Awaited<ReturnType<typeof requireStaff>>['profile'];
type DayRow = { id: string; shift_date: string; start_time: string; end_time: string; client: string; site: string; site_postcode: string; pay_rate: number; ppe: string[] | null; duties: string[] | null; [k: string]: unknown };

/** Sends one message per temp covering every day of a weekly shift they're free for. Returns how many were sent. */
async function offerSeries(supabase: Db, profile: Me, days: DayRow[], temps: (Temp & { miles: number })[]) {
  const booked = await bookingsNear(supabase, temps.map((t) => t.id), days[0].shift_date);
  for (const day of days.slice(1)) {
    const more = await bookingsNear(supabase, temps.map((t) => t.id), day.shift_date);
    more.forEach((v, k) => booked.set(k, [...(booked.get(k) ?? []), ...v]));
  }
  const capped = new Map<string, Set<string>>(); // day id -> temps it would take over their weekly limit
  for (const day of days) capped.set(day.id, new Set((await overCap(supabase, temps.map((t) => t.id), day)).keys()));
  const rows = temps.flatMap((t) => days
    .filter((day) => !capped.get(day.id)!.has(t.id) && !(booked.get(t.id) ?? []).some((b) => b.id !== day.id && clashes(b, day)))
    .map((day) => ({ shift_id: day.id, temp_id: t.id, distance_miles: Math.round(t.miles * 10) / 10 })));
  if (!rows.length) return { sent: 0, failed: 0, people: 0 };
  const { data: offers } = await supabase.from('offers').upsert(rows, { onConflict: 'shift_id,temp_id', ignoreDuplicates: true }).select('id,temp_id,token,shift_id');
  const dateOf = new Map(days.map((x) => [x.id, x.shift_date]));
  const firstByTemp = new Map<string, { id: string; token: string; temp_id: string; days: string[] }>();
  for (const o of (offers ?? []).sort((a, b) => (dateOf.get(a.shift_id) ?? '').localeCompare(dateOf.get(b.shift_id) ?? ''))) {
    const cur = firstByTemp.get(o.temp_id);
    if (cur) cur.days.push(o.shift_id); else firstByTemp.set(o.temp_id, { id: o.id, token: o.token, temp_id: o.temp_id, days: [o.shift_id] });
  }
  const byTemp = new Map(temps.map((t) => [t.id, t]));
  const s0 = days[0];
  const res = await sendMany([...firstByTemp.values()], (o) => {
    const t = byTemp.get(o.temp_id)!;
    const theirDays = days.filter((x) => o.days.includes(x.id));
    const when = seriesWhen(theirDays);
    const info = { first: t.first_name, client: s0.client, when, pay: Number(s0.pay_rate), ppe: s0.ppe ?? [], token: o.token };
    const wa = offerWa({ ...info, site: `${s0.site}, ${s0.site_postcode}`, duties: s0.duties ?? [] });
    return sendToTemp({ db: supabase, temp: t, kind: 'offer', offerId: o.id, sentBy: profile.id, body: seriesOfferText(info), wa: { template: 'offer', vars: wa } });
  });
  return { ...res, people: firstByTemp.size };
}

async function createSeries(supabase: Db, profile: Me, input: ShiftInput, dates: string[]): Promise<{ ok: false; error: string } | never> {
  if (dates.length > 14) return { ok: false, error: 'Choose up to 14 days.' };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  if (dates[0] < today) return { ok: false, error: 'One of the days is in the past.' };
  const pc = normalisePostcode(input.sitePostcode);
  const point = await geocodePostcode(pc);
  if (!point) return { ok: false, error: `We couldn’t find the postcode ${pc}.` };
  const seriesId = randomUUID();
  const base = {
    client: input.client.trim(), site: input.site.trim(), site_postcode: pc, lat: point.lat, lng: point.lng,
    start_time: input.start, end_time: input.end, job_type: input.jobType,
    duties: input.duties.split('\n').map((s) => s.trim()).filter(Boolean),
    pay_rate: Math.round(input.pay * 100) / 100, heads: Math.round(input.heads), radius_miles: input.radius,
    ppe: input.ppe.filter((p) => (PPE_OPTIONS as readonly string[]).includes(p)), sent_by: input.forUser ?? profile.id, series_id: seriesId,
  };
  const { data: days, error } = await insertShifts(supabase, dates.map((shift_date) => ({ ...base, shift_date })), input.noSend ? [] : uuids(input.exclude));
  if (error || !days?.length) return { ok: false, error: 'Couldn’t save the shifts. Try again.' };
  if (input.signinSheet) await supabase.from('shifts').update({ signin_sheet: true }).eq('series_id', seriesId);
  if (input.noSend) {
    await audit(supabase, profile.id, 'shift.created', `Created ${base.client} weekly shift (${seriesWhen(days)}) without sending it out`);
    revalidatePath('/shifts');
    redirect(`/shifts/series/${seriesId}?manual=1`);
  }
  const temps = without(await matchTemps(supabase, point, input.jobType, input.radius), input.exclude);
  const res = await offerSeries(supabase, profile, days, temps);
  await audit(supabase, profile.id, 'shift.sent', `Sent ${base.client} weekly shift (${seriesWhen(days)}, ${base.heads} a day) to ${res.sent} temps${res.failed ? `, ${res.failed} texts failed` : ''}`);
  revalidatePath('/shifts');
  redirect(`/shifts/series/${seriesId}?sent=${res.sent}&failed=${res.failed}`);
}

/** Sends a weekly shift to temps who haven't had it yet. */
export async function seriesSendMore(seriesId: string, radius: number, exclude: string[] = []) {
  const { supabase, profile } = await requireStaff();
  if (!(radius > 0 && radius <= 100)) return { ok: false, error: 'Radius must be 1 to 100 miles.' };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const { data: all } = await supabase.from('shifts').select('*').eq('series_id', seriesId).order('shift_date');
  const days = (all ?? []).filter((d) => d.status !== 'cancelled' && d.shift_date >= today);
  if (!days.length) return { ok: false, error: 'No upcoming days left on this shift.' };
  const matched = await matchTemps(supabase, { lat: days[0].lat, lng: days[0].lng }, days[0].job_type, radius);
  const { data: already } = await supabase.from('offers').select('temp_id').in('shift_id', (all ?? []).map((d) => d.id));
  const had = new Set((already ?? []).map((o) => o.temp_id));
  const all2 = matched.filter((t) => !had.has(t.id));
  const fresh = without(all2, exclude);
  if (!fresh.length) return { ok: false, error: all2.length ? 'Everyone is unticked. Tick at least one person.' : 'There’s nobody new to send it to. Try a bigger radius, or add more temps.' };
  const res = await offerSeries(supabase, profile, days, fresh);
  if (radius > Number(days[0].radius_miles)) await supabase.from('shifts').update({ radius_miles: radius }).eq('series_id', seriesId);
  await rememberLeftOut(supabase, { series_id: seriesId }, exclude);
  await audit(supabase, profile.id, 'shift.sent_more', `Sent ${days[0].client} weekly shift to ${res.sent} more temps`);
  revalidatePath(`/shifts/series/${seriesId}`);
  return { ok: true, message: `Sent to ${res.sent} more temp${res.sent === 1 ? '' : 's'}${res.failed ? ` (${res.failed} failed)` : ''}.` };
}

export async function seriesPreviewMore(seriesId: string, radius: number) {
  const { supabase } = await requireStaff();
  const { data: all } = await supabase.from('shifts').select('*').eq('series_id', seriesId);
  if (!all?.length || !(radius > 0)) return [] as Recipient[];
  const matched = await matchTemps(supabase, { lat: all[0].lat, lng: all[0].lng }, all[0].job_type, radius);
  const { data: already } = await supabase.from('offers').select('temp_id').in('shift_id', all.map((d) => d.id));
  const had = new Set((already ?? []).map((o) => o.temp_id));
  const first = [...all].sort((a, b) => a.shift_date.localeCompare(b.shift_date))[0];
  return withHistory(supabase, asRecipients(matched.filter((t) => !had.has(t.id)), leftOutOf(all)), first);
}

/**
 * Books temps onto the days they said they're available, from the week grid. Each person gets one text listing
 * all the days they've been booked on (cheaper than a text per day).
 */
export async function seriesBook(seriesId: string, offerIds: string[], ask = true) {
  const { supabase, profile } = await requireStaff();
  if (!offerIds.length) return { ok: false, error: 'Tick the days you want to book first.' };
  const { data: days } = await supabase.from('shifts').select('*').eq('series_id', seriesId).order('shift_date');
  const dayById = new Map((days ?? []).map((d) => [d.id, d]));
  const { data: offers } = await supabase.from('offers')
    .select('id,shift_id,temp_id,status,token,temps(first_name,last_name,mobile,status,registered_at,bank_on_file,reg_token)')
    .in('shift_id', [...dayById.keys()]);
  const count = new Map<string, number>();
  for (const o of offers ?? []) if (o.status === 'accepted') count.set(o.shift_id, (count.get(o.shift_id) ?? 0) + 1);
  const chosen = (offers ?? []).filter((o) => offerIds.includes(o.id) && o.status !== 'accepted')
    .sort((a, b) => (dayById.get(a.shift_id)!.shift_date).localeCompare(dayById.get(b.shift_id)!.shift_date));
  const skipped: string[] = [];
  const bookedFor = new Map<string, { t: { first_name: string; last_name: string; mobile: string; registered_at: string | null; bank_on_file: boolean; reg_token: string }; days: string[]; offerId: string; token: string }>();
  for (const o of chosen) {
    const d = dayById.get(o.shift_id)!;
    const t = o.temps as unknown as { first_name: string; last_name: string; mobile: string; status: string; registered_at: string | null; bank_on_file: boolean; reg_token: string };
    if (d.status === 'cancelled') { skipped.push(`${dayLabel(d.shift_date)} is cancelled`); continue; }
    if ((count.get(d.id) ?? 0) >= d.heads) { skipped.push(`${dayLabel(d.shift_date)} is full`); continue; }
    if (t.status !== 'active') { skipped.push(`${t.first_name} isn’t active`); continue; }
    const clash = (await bookingsNear(supabase, [o.temp_id], d.shift_date)).get(o.temp_id)?.find((b) => b.id !== d.id && clashes(b, d));
    if (clash) { skipped.push(`${t.first_name} is booked elsewhere on ${dayLabel(d.shift_date)}`); continue; }
    if ((await overCap(supabase, [o.temp_id], d)).has(o.temp_id)) { skipped.push(`${t.first_name} would go over their weekly hours limit on ${dayLabel(d.shift_date)}`); continue; }
    await supabase.from('offers').update({ status: 'accepted', responded_at: new Date().toISOString(), standby_at: null, awaiting_confirm: ask, confirm_asked_at: ask ? new Date().toISOString() : null }).eq('id', o.id);
    count.set(d.id, (count.get(d.id) ?? 0) + 1);
    if ((count.get(d.id) ?? 0) >= d.heads) await supabase.from('shifts').update({ status: 'filled' }).eq('id', d.id);
    const cur = bookedFor.get(o.temp_id) ?? { t, days: [] as string[], offerId: o.id, token: o.token };
    cur.days.push(d.id);
    bookedFor.set(o.temp_id, cur);
  }
  const s0 = days![0];
  const res = await sendMany([...bookedFor.entries()], ([tempId, b]) => {
    const when = seriesWhen((days ?? []).filter((d) => b.days.includes(d.id)));
    return sendToTemp({ db: supabase, temp: { id: tempId, mobile: b.t.mobile }, kind: ask ? 'confirm' : 'system', offerId: b.offerId, sentBy: profile.id,
      body: ask
        ? confirmAskText(b.t.first_name, s0.client, when, `${s0.site}, ${s0.site_postcode}`, b.token)
        : seriesBookedText(b.t.first_name, s0.client, when, `${s0.site}, ${s0.site_postcode}`, b.t.registered_at && !b.t.bank_on_file ? b.t.reg_token : null) });
  });
  const people = [...bookedFor.values()];
  await audit(supabase, profile.id, 'shift.series_booked', `Booked ${people.map((p) => `${p.t.first_name} ${p.t.last_name} (${p.days.length} day${p.days.length === 1 ? '' : 's'})`).join(', ') || 'nobody'} on ${s0.client} weekly shift`);
  revalidatePath(`/shifts/series/${seriesId}`);
  return {
    ok: true,
    message: `${people.length} ${people.length === 1 ? 'person' : 'people'} booked and ${ask ? 'asked to confirm' : 'texted'}${res.failed ? ` (${res.failed} texts failed)` : ''}.${skipped.length ? ` Not booked: ${[...new Set(skipped)].join('; ')}.` : ''}`,
  };
}

const CHASE_GAP_HOURS = 12;
const CHASE_SQL = 'Run supabase/2026-12-08-chase-weekly.sql in Supabase first.';

type ChaseTarget = { tempId: string; first: string; last: string; mobile: string; token: string; dayIds: string[]; chasedAt: string | null };

/**
 * Who a chase would go to on a weekly shift: sent the offer, haven't said which days they can do (or no to all),
 * aren't booked, are active, and still have upcoming days on it. Anyone chased in the last 12 hours is held back.
 */
async function chaseTargets(supabase: Db, seriesId: string) {
  const { error: missing } = await supabase.from('offers').select('chased_at').limit(1);
  if (missing) throw new Error(CHASE_SQL);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const { data: all } = await supabase.from('shifts').select('*').eq('series_id', seriesId).order('shift_date');
  const days = (all ?? []) as DayRow[];
  const live = new Set(days.filter((d) => d.status !== 'cancelled' && d.shift_date >= today).map((d) => d.id));
  const offers = await allRows<{ id: string; shift_id: string; temp_id: string; token: string; status: string; available: boolean | null; decline_reason: string | null; chased_at: string | null; temps: { first_name: string; last_name: string; mobile: string; status: string } | null }>(
    () => supabase.from('offers').select('id,shift_id,temp_id,token,status,available,decline_reason,chased_at,temps(first_name,last_name,mobile,status)').in('shift_id', days.map((d) => d.id)).order('id'));
  const dateOf = new Map(days.map((d) => [d.id, d.shift_date]));
  const replied = new Set<string>();
  const byTemp = new Map<string, ChaseTarget>();
  for (const o of offers) {
    if (o.available !== null || o.status === 'accepted' || o.status === 'noshow' || o.status === 'standby' || (o.status === 'declined' && o.decline_reason !== 'Removed by office' && o.decline_reason !== PASSED_OVER)) replied.add(o.temp_id);
    if (!live.has(o.shift_id) || o.status !== 'sent' || !o.temps || o.temps.status !== 'active') continue;
    const cur = byTemp.get(o.temp_id);
    if (cur) {
      cur.dayIds.push(o.shift_id);
      if (o.chased_at && (!cur.chasedAt || o.chased_at > cur.chasedAt)) cur.chasedAt = o.chased_at;
      if ((dateOf.get(o.shift_id) ?? '') < (dateOf.get(cur.dayIds[0]) ?? '')) cur.token = o.token;
    } else {
      byTemp.set(o.temp_id, { tempId: o.temp_id, first: o.temps.first_name, last: o.temps.last_name, mobile: o.temps.mobile, token: o.token, dayIds: [o.shift_id], chasedAt: o.chased_at });
    }
  }
  const waiting = [...byTemp.values()].filter((t) => !replied.has(t.tempId)).sort((a, b) => a.first.localeCompare(b.first));
  const cutoff = new Date(Date.now() - CHASE_GAP_HOURS * 36e5).toISOString();
  return { days, waiting, ready: waiting.filter((t) => !t.chasedAt || t.chasedAt < cutoff) };
}

/** Numbers and names for the chase panel on a weekly shift. */
export async function chaseInfo(seriesId: string) {
  const { supabase } = await requireStaff();
  try {
    const { waiting, ready } = await chaseTargets(supabase, seriesId);
    const readyIds = new Set(ready.map((t) => t.tempId));
    return { ok: true as const, people: waiting.map((t) => ({ id: t.tempId, name: `${t.first} ${t.last}`, mobile: displayMobile(t.mobile), chasedAt: t.chasedAt, ready: readyIds.has(t.tempId) })) };
  } catch {
    return { ok: false as const, error: CHASE_SQL };
  }
}

/**
 * Texts everyone on a weekly shift who hasn't replied yet, asking them which days they can do.
 * {first} = first name, {days} = the days they were offered, {link} = their own link to pick days.
 */
export async function seriesChase(seriesId: string, body: string) {
  const { supabase, profile } = await requireStaff();
  const text = body.trim();
  if (!/\{link\}/.test(text)) return { ok: false, error: 'Keep {link} in the message: it becomes each person’s own link to pick their days.' };
  if (text.length > 600) return { ok: false, error: 'Keep the message under 600 characters.' };
  let t0: Awaited<ReturnType<typeof chaseTargets>>;
  try { t0 = await chaseTargets(supabase, seriesId); } catch { return { ok: false, error: CHASE_SQL }; }
  const { days, waiting, ready } = t0;
  if (!days.length) return { ok: false, error: 'Shift not found.' };
  if (!ready.length) return { ok: false, error: waiting.length ? `Everyone who hasn’t replied was chased in the last ${CHASE_GAP_HOURS} hours.` : 'Everyone has replied.' };
  const s0 = days[0];
  const res = await sendMany(ready, (t) => sendToTemp({ db: supabase, temp: { id: t.tempId, mobile: t.mobile }, kind: 'chase', sentBy: profile.id,
    body: text.replace(/\{first\}/g, t.first).replace(/\{days\}/g, seriesWhen(days.filter((d) => t.dayIds.includes(d.id)))).replace(/\{client\}/g, s0.client).replace(/\{link\}/g, `${appUrl()}/s/${t.token}`) }));
  const now = new Date().toISOString();
  for (let i = 0; i < ready.length; i += 200) {
    await supabase.from('offers').update({ chased_at: now }).in('shift_id', days.map((d) => d.id)).in('temp_id', ready.slice(i, i + 200).map((t) => t.tempId)).eq('status', 'sent');
  }
  await audit(supabase, profile.id, 'shift.series_chased', `Chased ${res.sent} temps who hadn’t replied to ${s0.client} weekly shift (${seriesWhen(days)})`);
  revalidatePath(`/shifts/series/${seriesId}`);
  return { ok: true, message: `Chase text sent to ${res.sent}${res.failed ? `. ${res.failed} failed` : ''}${res.off ? `. ${res.off} not sent: messages switched off` : ''}.` };
}

/**
 * Clears someone off a weekly shift without texting them: every day they're not booked on is passed over, so they
 * drop off the week grid, won't be chased, and can't pick those days again. Days they're already booked on stay
 * (take them off those from the day's own page). Nothing counts against them and they still get other shifts.
 */
export async function seriesPassOver(seriesId: string, tempId: string) {
  const { supabase, profile } = await requireStaff();
  const db = createAdminClient();
  const { data: days } = await db.from('shifts').select('id,client,shift_date,start_time,end_time').eq('series_id', seriesId).order('shift_date');
  if (!days?.length) return { ok: false, error: 'Shift not found.' };
  const { data: mine } = await db.from('offers').select('id,status').eq('temp_id', tempId).in('shift_id', days.map((d) => d.id));
  const clear = (mine ?? []).filter((o) => ['sent', 'interested', 'standby', 'alerts'].includes(o.status)).map((o) => o.id);
  const kept = (mine ?? []).filter((o) => o.status === 'accepted').length;
  if (!clear.length) return { ok: false, error: kept ? 'They’re booked on every day they had. Take them off from each day’s page.' : 'They’re already off this shift.' };
  const { error } = await db.from('offers').update({ status: 'declined', decline_reason: PASSED_OVER, standby_at: null, awaiting_confirm: false }).in('id', clear);
  if (error) return { ok: false, error: 'Couldn’t update. Try again.' };
  const { data: t } = await db.from('temps').select('first_name,last_name').eq('id', tempId).maybeSingle();
  await audit(supabase, profile.id, 'offer.passed_over', `Cleared ${t?.first_name} ${t?.last_name} off ${days[0].client} weekly shift (${seriesWhen(days)}). Not told.`);
  revalidatePath(`/shifts/series/${seriesId}`);
  return { ok: true, message: `${t?.first_name ?? 'They'} cleared off. They weren’t texted.${kept ? ` They’re still booked on ${kept} day${kept === 1 ? '' : 's'}: take them off from the day’s page if needed.` : ''}` };
}

/** Cancels every remaining day of a weekly shift. Booked temps get one text listing the days they no longer need to attend. */
export async function seriesCancel(seriesId: string) {
  const { supabase, profile } = await requireStaff();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const { data: days } = await supabase.from('shifts').select('*').eq('series_id', seriesId).order('shift_date');
  const live = (days ?? []).filter((d) => d.status !== 'cancelled' && d.shift_date >= today);
  if (!live.length) return { ok: false, error: 'There are no upcoming days left to cancel.' };
  await supabase.from('shifts').update({ status: 'cancelled' }).in('id', live.map((d) => d.id));
  const { data: booked } = await supabase.from('offers').select('temp_id,shift_id,temps(first_name,mobile,status)').in('shift_id', live.map((d) => d.id)).in('status', ['accepted', 'standby']);
  const byTemp = new Map<string, { t: { first_name: string; mobile: string; status: string }; days: string[] }>();
  for (const b of booked ?? []) {
    const cur = byTemp.get(b.temp_id) ?? { t: b.temps as unknown as { first_name: string; mobile: string; status: string }, days: [] };
    cur.days.push(b.shift_id);
    byTemp.set(b.temp_id, cur);
  }
  const res = await sendMany([...byTemp.entries()].filter(([, v]) => v.t.status !== 'out'), ([tempId, v]) =>
    sendToTemp({ db: supabase, temp: { id: tempId, mobile: v.t.mobile }, kind: 'system', sentBy: profile.id,
      body: `Hi ${v.t.first_name}, sorry, the ${live[0].client} shifts on ${seriesWhen(live.filter((d) => v.days.includes(d.id)))} have been cancelled. You don't need to attend. - Staff Selection` }));
  await audit(supabase, profile.id, 'shift.series_cancelled', `Cancelled ${live[0].client} weekly shift (${seriesWhen(live)}). ${res.sent} temps texted`);
  revalidatePath(`/shifts/series/${seriesId}`);
  revalidatePath('/shifts');
  return { ok: true, message: `Cancelled. ${res.sent} temp${res.sent === 1 ? '' : 's'} texted.` };
}

/** Admins can delete a weekly shift nobody worked (all days cancelled, or no one booked), e.g. a test. */
export async function seriesDelete(seriesId: string) {
  const { supabase, profile } = await requireStaff({ admin: true });
  const { data: days } = await supabase.from('shifts').select('id,client,shift_date,start_time,end_time,status,offers(status)').eq('series_id', seriesId);
  if (!days?.length) return { ok: false, error: 'Not found.' };
  const worked = days.some((d) => d.status !== 'cancelled' && ((d.offers ?? []) as { status: string }[]).some((o) => o.status === 'accepted' || o.status === 'noshow'));
  if (worked) return { ok: false, error: 'People are booked on this week, so it’s kept as a record. Cancel the week first if it didn’t go ahead.' };
  const { error } = await createAdminClient().from('shifts').delete().eq('series_id', seriesId);
  if (error) return { ok: false, error: 'Couldn’t delete. Try again.' };
  await audit(supabase, profile.id, 'shift.series_deleted', `Deleted ${days[0].client} weekly shift (${seriesWhen(days)})`);
  revalidatePath('/shifts');
  return { ok: true };
}

/**
 * Ticks a booked temp off as on site (or un-ticks them if pressed by mistake). Just a marker for the office
 * checking people in against the list: nothing is texted and the sign-in sheet's times aren't touched.
 */
export async function markOnSite(offerId: string, on: boolean) {
  const { supabase, profile } = await requireStaff();
  const db = createAdminClient();
  const { data: o } = await db.from('offers').select('id,status,shift_id,temps(first_name,last_name),shifts(client,shift_date,start_time,end_time)').eq('id', offerId).maybeSingle();
  if (!o || o.status !== 'accepted') return { ok: false, error: 'They’re not booked on this shift any more. Refresh the page.' };
  const { error } = await db.from('offers').update(on ? { on_site_at: new Date().toISOString(), on_site_by: profile.id } : { on_site_at: null, on_site_by: null }).eq('id', offerId);
  if (error) return { ok: false, error: /on_site/.test(error.message) ? 'Run supabase/2026-12-03d-on-site.sql in Supabase first.' : 'Couldn’t save. Try again.' };
  const t = o.temps as unknown as { first_name: string; last_name: string } | null;
  const s = o.shifts as unknown as { client: string; shift_date: string; start_time: string; end_time: string };
  await audit(supabase, profile.id, on ? 'offer.on_site' : 'offer.on_site_undone', `${on ? 'Marked' : 'Un-marked'} ${t?.first_name} ${t?.last_name} as on site for ${s.client} (${shiftWhen(s)})`);
  revalidatePath(`/shifts/${o.shift_id}`);
  return { ok: true };
}

/**
 * A shift made from a shift board: one shift per day picked (each its own block on the board), nobody texted,
 * temps say they're interested from the board and the office confirms them. Added to the end of the board.
 */
async function createForBoard(supabase: Db, profile: Me, input: ShiftInput): Promise<{ ok: false; error: string } | never> {
  const boardId = input.boardId!;
  const { data: b } = await supabase.from('boards').select('id,title').eq('id', boardId).maybeSingle();
  if (!b) return { ok: false, error: 'Board not found. Refresh the page.' };
  const dates = [...new Set([...(input.dates ?? []), ...(input.dates?.length ? [] : [input.date])].filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort();
  if (!dates.length) return { ok: false, error: 'Pick at least one day.' };
  if (dates.length > 14) return { ok: false, error: 'Choose up to 14 days.' };
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  if (dates[0] < today) return { ok: false, error: 'One of the days is in the past.' };
  const pc = normalisePostcode(input.sitePostcode);
  const point = await geocodePostcode(pc);
  if (!point) return { ok: false, error: `We couldn’t find the postcode ${pc}.` };
  const base = {
    client: input.client.trim(), site: input.site.trim(), site_postcode: pc, lat: point.lat, lng: point.lng,
    start_time: input.start, end_time: input.end, job_type: input.jobType,
    duties: input.duties.split('\n').map((x) => x.trim()).filter(Boolean),
    pay_rate: Math.round(input.pay * 100) / 100, heads: Math.round(input.heads), radius_miles: input.radius,
    ppe: input.ppe.filter((p) => (PPE_OPTIONS as readonly string[]).includes(p)), sent_by: input.forUser ?? profile.id, confirm_first: true,
  };
  // Every day picked, at every time given (the main time plus any extra ones), each its own shift on the board.
  const times = [{ start: input.start, end: input.end }, ...(input.times ?? [])].filter((t, i, a) =>
    /^\d{2}:\d{2}$/.test(t.start) && /^\d{2}:\d{2}$/.test(t.end) && a.findIndex((x) => x.start === t.start && x.end === t.end) === i).slice(0, 4);
  const rows = dates.flatMap((shift_date) => times.map((t) => ({ ...base, shift_date, start_time: t.start, end_time: t.end })));
  const { data: made, error } = await insertShifts(supabase, rows, []);
  if (error || !made?.length) return { ok: false, error: 'Couldn’t save the shift. Try again.' };
  const ids = (made as { id: string }[]).map((x) => x.id);
  if (input.signinSheet) await supabase.from('shifts').update({ signin_sheet: true }).in('id', ids);
  const { data: last } = await supabase.from('board_shifts').select('position').eq('board_id', boardId).order('position', { ascending: false }).limit(1).maybeSingle();
  const from = (last?.position ?? -1) + 1;
  await supabase.from('board_shifts').upsert(ids.map((shift_id, i) => ({ board_id: boardId, shift_id, position: from + i })), { onConflict: 'board_id,shift_id' });
  await supabase.from('boards').update({ updated_at: new Date().toISOString() }).eq('id', boardId);
  await audit(supabase, profile.id, 'shift.created', `Created ${base.client} shift${ids.length > 1 ? `s (${ids.length}: ${dates.length} day${dates.length === 1 ? '' : 's'} × ${times.length} time${times.length === 1 ? '' : 's'})` : ` (${shiftWhen(made[0] as DayRow)})`} on the "${b.title}" shift board, not texted`);
  revalidatePath('/shifts'); revalidatePath(`/boards/${boardId}`);
  redirect(`/boards/${boardId}?added=${ids.length}`);
}
