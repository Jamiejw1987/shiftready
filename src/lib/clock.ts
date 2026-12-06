import 'server-only';
import { randomBytes, randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { milesBetween, geocodePostcode } from './geo';
import { sameClient } from './siteData';
import { shiftTimes } from './signinSheet';
import { shiftWhen } from './format';

/**
 * QR clock-in. Each site (pool) can have a poster with a QR code (/c/<code>). Workers scan it with their own
 * phone: ShiftReady knows who they are from the links we text them (the "who" cookie set in middleware),
 * takes a selfie and checks their location, and stamps the time on that shift's sign-in sheet.
 * Anything unusual is still recorded, and flagged or queued for the office. Off until a site's QR code is made.
 */

/** The cookie set when a temp opens any of their own links: "<kind>:<token>". */
export const WHO_COOKIE = 'sr_who';
const WHO = /^(s|me|v|r|b):([A-Za-z0-9-]{6,40})$/;

export const EARLY_MINS = 30;          // can clock in from 30 minutes before the start
export const LATE_OUT_HOURS = 4;       // and clock out until 4 hours after the end

const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const newClockCode = () => Array.from(randomBytes(8)).map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

export type ClockSite = { id: string; client: string; site: string; site_postcode: string; label: string; radius: number; lat: number | null; lng: number | null };
export type Who = { id: string; first_name: string; last_name: string; status: string };

export async function siteByCode(db: SupabaseClient, code: string): Promise<ClockSite | null> {
  if (!/^[a-z0-9]{6,20}$/.test(code)) return null;
  const { data: p } = await db.from('pools').select('id,client,site,site_postcode,clock_label,clock_radius_m,clock_lat,clock_lng,signin_name,merged_into').eq('clock_code', code).maybeSingle();
  if (!p || p.merged_into) return null;
  return { id: p.id, client: p.client, site: p.site, site_postcode: p.site_postcode, label: p.clock_label || p.signin_name || `${p.client} ${p.site}`, radius: p.clock_radius_m ?? 300, lat: p.clock_lat, lng: p.clock_lng };
}

/** Who is holding this phone, from the last ShiftReady link they opened on it. */
export async function whoFromCookie(db: SupabaseClient, raw: string | undefined | null): Promise<Who | null> {
  const m = (raw ?? '').match(WHO);
  if (!m) return null;
  const [, kind, token] = m;
  const cols = 'id,first_name,last_name,status';
  if (kind === 's') {
    if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
    const { data } = await db.from('offers').select(`temps(${cols})`).eq('token', token).maybeSingle();
    return (data?.temps as unknown as Who) ?? null;
  }
  if (kind === 'v') {
    const { data } = await db.from('board_links').select(`temps(${cols})`).eq('code', token).maybeSingle();
    return (data?.temps as unknown as Who) ?? null;
  }
  if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
  const { data } = await db.from('temps').select(cols).eq('reg_token', token).maybeSingle();
  return (data as Who) ?? null;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const dayBefore = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
const pcKey = (s: string) => s.replace(/\s/g, '').toUpperCase();

type Shift = { id: string; client: string; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; status: string; lat: number | null; lng: number | null; signin_sheet?: boolean };

/** Today's (and last night's) shifts at this site. */
export async function siteShifts(db: SupabaseClient, site: Pick<ClockSite, 'client' | 'site_postcode'>): Promise<Shift[]> {
  const d = today();
  const { data } = await db.from('shifts').select('id,client,site,site_postcode,shift_date,start_time,end_time,status,lat,lng,signin_sheet').in('shift_date', [dayBefore(d), d]).neq('status', 'cancelled');
  return ((data ?? []) as Shift[]).filter((s) => pcKey(s.site_postcode) === pcKey(site.site_postcode) && sameClient(s.client, site.client));
}

/** The shift (if any) this person is booked on that's open for clocking right now. */
export async function bookingNow(db: SupabaseClient, tempId: string, shifts: Shift[], now = new Date()) {
  if (!shifts.length) return null;
  const { data } = await db.from('offers').select('shift_id').eq('temp_id', tempId).eq('status', 'accepted').in('shift_id', shifts.map((s) => s.id));
  const mine = shifts.filter((s) => (data ?? []).some((o) => o.shift_id === s.id));
  const scored = mine.map((s) => ({ s, ...shiftTimes(s) }))
    .filter((x) => now.getTime() >= x.start.getTime() - EARLY_MINS * 6e4 && now.getTime() <= x.end.getTime() + LATE_OUT_HOURS * 36e5);
  if (scored.length) return { shift: scored.sort((a, b) => Math.abs(a.start.getTime() - now.getTime()) - Math.abs(b.start.getTime() - now.getTime()))[0].s, early: null as Date | null };
  // Booked but too early: tell them when they can clock in.
  const later = mine.map((s) => ({ s, ...shiftTimes(s) })).filter((x) => x.start.getTime() - EARLY_MINS * 6e4 > now.getTime()).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  return later ? { shift: later.s, early: new Date(later.start.getTime() - EARLY_MINS * 6e4) } : null;
}

export type Fix = { lat: number; lng: number; acc?: number } | null;

/** Where the site is: saved on the poster, else the shift's own point, else looked up from the postcode (and saved). */
async function sitePoint(db: SupabaseClient, site: ClockSite, shift?: Shift | null) {
  if (site.lat != null && site.lng != null) return { lat: site.lat, lng: site.lng };
  if (shift?.lat != null && shift?.lng != null) return { lat: shift.lat, lng: shift.lng };
  const p = await geocodePostcode(site.site_postcode);
  if (p) await db.from('pools').update({ clock_lat: p.lat, clock_lng: p.lng }).eq('id', site.id);
  return p;
}

/** Metres from the site, or null when we couldn't tell. */
async function distance(db: SupabaseClient, site: ClockSite, fix: Fix, shift?: Shift | null) {
  if (!fix) return null;
  const p = await sitePoint(db, site, shift);
  return p ? Math.round(milesBetween(p, fix) * 1609.34) : null;
}
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);

/** Saves a selfie (a small JPEG made in the browser) to the private documents bucket. */
export async function savePhoto(db: SupabaseClient, siteId: string, dataUrl: string | null | undefined) {
  const m = (dataUrl ?? '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const bytes = Buffer.from(m[1], 'base64');
  if (bytes.length < 1000 || bytes.length > 600_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const path = `clock/${siteId}/${today()}/${randomUUID()}.jpg`;
  const { error } = await db.storage.from('documents').upload(path, bytes, { contentType: 'image/jpeg' });
  return error ? null : path;
}

export type ClockResult =
  | { ok: true; kind: 'in' | 'out'; pending?: boolean; message: string }
  | { ok: false; error: string };

const timeNow = (d = new Date()) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });

/**
 * Clocks a worker in (or out, if they're already in) at a site.
 * `via`: qr (their own phone), mate (on someone else's phone), text (texted IN/OUT).
 */
export async function clock(db: SupabaseClient, p: { site: ClockSite; temp: Who; via: 'qr' | 'mate' | 'text'; photo?: string | null; sig?: string | null; fix?: Fix; by?: Who | null; want?: 'in' | 'out' }): Promise<ClockResult> {
  const { site, temp } = p;
  if (temp.status !== 'active' && temp.status !== 'hold') return { ok: false, error: 'Your profile isn’t active. Please speak to the office.' };
  const shifts = await siteShifts(db, site);
  const booked = await bookingNow(db, temp.id, shifts);
  const now = new Date();
  const name = `${temp.first_name} ${temp.last_name}`;

  // Here but not booked: record it for the office to check.
  if (!booked || booked.early) {
    if (booked?.early) return { ok: false, error: `You’re booked on ${shiftWhen(booked.shift)}. You can clock in from ${timeNow(booked.early)}.` };
    const { data: open } = await db.from('clock_pending').select('id,kind').eq('temp_id', temp.id).eq('pool_id', site.id).eq('status', 'pending')
      .gte('at', new Date(now.getTime() - 16 * 36e5).toISOString()).order('at', { ascending: false }).limit(1).maybeSingle();
    const kind = p.want ?? (open?.kind === 'in' ? 'out' : 'in');
    const dist = await distance(db, site, p.fix ?? null);
    await db.from('clock_pending').insert({
      pool_id: site.id, temp_id: temp.id, kind, at: now.toISOString(), via: p.via, photo: p.photo ?? null, dist_m: dist,
      note: [p.via === 'mate' && p.by ? `On ${p.by.first_name} ${p.by.last_name}'s phone` : null, p.via === 'text' ? 'By text' : null, dist == null ? 'No location' : dist > site.radius ? `Off site (${km(dist)})` : null].filter(Boolean).join('. ') || null,
    });
    await db.from('audit_log').insert({ actor: null, action: 'clock.pending', detail: `${name} clocked ${kind} at ${site.label} without a booking there today. Waiting for the office` });
    return { ok: true, kind, pending: true, message: `You’re not booked on a shift here today, so we’ve saved your ${kind === 'in' ? 'clock-in' : 'clock-out'} time (${timeNow(now)}) for the office to check.` };
  }

  const shift = booked.shift;
  const { data: e } = await db.from('signin_entries').select('id,in_at,out_at,flag,flag_note').eq('shift_id', shift.id).eq('temp_id', temp.id).maybeSingle();
  const kind: 'in' | 'out' = p.want ?? (e?.in_at && !e.out_at ? 'out' : 'in');
  if (kind === 'in' && e?.in_at && !e.out_at) return { ok: false, error: `You’re already clocked in (${timeNow(new Date(e.in_at))}).` };
  if (kind === 'in' && e?.in_at && e.out_at) return { ok: false, error: `You’ve already clocked in and out for this shift. Speak to the office if that’s wrong.` };
  if (kind === 'out' && !e?.in_at) return { ok: false, error: 'You haven’t clocked in for this shift yet.' };

  const dist = await distance(db, site, p.fix ?? null, shift);
  const flags = [
    p.via === 'text' ? 'By text' : null,
    p.via === 'mate' ? 'On someone else’s phone' : null,
    p.via !== 'text' && dist == null ? 'No location' : null,
    dist != null && dist > site.radius ? `Off site (${km(dist)})` : null,
  ].filter(Boolean) as string[];
  const note = p.via === 'mate' && p.by ? `Clocked ${kind} on ${p.by.first_name} ${p.by.last_name}'s phone` : null;
  const flag = [e?.flag, ...flags.map((f) => `${f} (${kind})`)].filter(Boolean).join('; ') || null;
  const ts = now.toISOString();
  const patch = kind === 'in'
    ? { in_at: ts, in_via: p.via, in_photo: p.photo ?? null, in_dist_m: dist, ...(p.sig ? { in_sig: p.sig } : {}) }
    : { out_at: ts, out_via: p.via, out_photo: p.photo ?? null, out_dist_m: dist, ...(p.sig ? { out_sig: p.sig } : {}) };
  const extra = { ...(flags.length ? { flag, flag_cleared_at: null } : {}), ...(note ? { flag_note: [e?.flag_note, note].filter(Boolean).join('; ') } : {}), updated_at: ts };
  const { error } = e
    ? await db.from('signin_entries').update({ ...patch, ...extra }).eq('id', e.id)
    : await db.from('signin_entries').insert({ shift_id: shift.id, temp_id: temp.id, ...patch, ...extra });
  if (error) return { ok: false, error: 'Something went wrong saving that. Please try again.' };
  // Clocking in puts the shift on the digital sign-in sheet if it wasn't already.
  if (!shift.signin_sheet) await db.from('shifts').update({ signin_sheet: true }).eq('id', shift.id);
  await db.from('audit_log').insert({ actor: null, action: `clock.${kind}`, detail: `${name} clocked ${kind} at ${site.label} (${shiftWhen(shift)}) by ${p.via === 'qr' ? 'QR' : p.via === 'mate' ? `QR on ${p.by?.first_name ?? 'someone'}'s phone` : 'text'}${flags.length ? `. Flagged: ${flags.join(', ')}` : ''}` });
  return { ok: true, kind, message: kind === 'in' ? `Clocked in at ${timeNow(now)}. Have a good shift.` : `Clocked out at ${timeNow(now)}. Thanks, see you next time.` };
}

/** Booked people at this site right now who haven't clocked in yet (for "clock someone else in"). */
export async function othersToClock(db: SupabaseClient, site: ClockSite, exceptTempId: string) {
  const shifts = await siteShifts(db, site);
  const now = Date.now();
  const open = shifts.filter((s) => { const t = shiftTimes(s); return now >= t.start.getTime() - EARLY_MINS * 6e4 && now <= t.end.getTime() + LATE_OUT_HOURS * 36e5; });
  if (!open.length) return [];
  const [{ data: offers }, { data: ents }] = await Promise.all([
    db.from('offers').select('temp_id,shift_id,temps(id,first_name,last_name,status)').in('shift_id', open.map((s) => s.id)).eq('status', 'accepted'),
    db.from('signin_entries').select('temp_id,in_at,out_at').in('shift_id', open.map((s) => s.id)),
  ]);
  const state = new Map((ents ?? []).map((e) => [e.temp_id, e]));
  return ((offers ?? []) as unknown as { temp_id: string; temps: Who | null }[])
    .filter((o) => o.temps && o.temp_id !== exceptTempId && !state.get(o.temp_id)?.out_at)
    .map((o) => ({ id: o.temp_id, label: `${o.temps!.first_name} ${o.temps!.last_name.slice(0, 1)}.`, inNow: !!state.get(o.temp_id)?.in_at }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Text IN / OUT from a phone without a smartphone: find the QR-clock site where they're booked right now.
 * Returns null when they aren't booked anywhere with QR clock-in switched on (so the text is handled as usual).
 */
export async function clockByText(db: SupabaseClient, temp: Who, want: 'in' | 'out'): Promise<string | null> {
  const d = today();
  const { data } = await db.from('offers').select('shifts!inner(id,client,site,site_postcode,shift_date,start_time,end_time,status)').eq('temp_id', temp.id).eq('status', 'accepted').in('shifts.shift_date', [dayBefore(d), d]).neq('shifts.status', 'cancelled');
  const shifts = ((data ?? []) as unknown as { shifts: Shift }[]).map((o) => o.shifts);
  if (!shifts.length) return null;
  const { data: pools } = await db.from('pools').select('id,client,site,site_postcode,clock_code').not('clock_code', 'is', null);
  for (const s of shifts) {
    const pool = (pools ?? []).find((p) => pcKey(p.site_postcode) === pcKey(s.site_postcode) && sameClient(p.client, s.client));
    if (!pool?.clock_code) continue;
    const site = await siteByCode(db, pool.clock_code);
    if (!site) continue;
    const r = await clock(db, { site, temp, via: 'text', want });
    return r.ok ? `${r.message} - Staff Selection` : `${r.error} - Staff Selection`;
  }
  return null;
}

/** Signed link to view a clock-in selfie (office only). */
export async function photoUrl(db: SupabaseClient, path: string | null | undefined) {
  if (!path) return null;
  const { data } = await db.storage.from('documents').createSignedUrl(path, 600);
  return data?.signedUrl ?? null;
}
