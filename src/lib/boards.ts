import 'server-only';
import { randomInt } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { appUrl } from './texts';
import { findClash, overCap } from './clash';
import { notifyConsultant } from './offerFlow';
import { PASSED_OVER, shiftWhen } from './format';

/**
 * Shift boards: one short link showing a set of shifts. Each temp's link carries their own short code
 * (/v/<code>), so tapping "I want this one" knows who they are. Nobody is booked from a board: they go
 * under Interested on the shift and the office rings them to confirm.
 */

// No 0/O, 1/l/I: easy to read if someone copies it out.
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const newCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/**
 * Where board links point. Set SHORT_LINK_BASE (e.g. "ssuk.uk") to a short domain pointed at this app to
 * make texts shorter; without it the app's own address is used.
 */
export function linkBase() {
  const short = (process.env.SHORT_LINK_BASE || '').trim().replace(/\/$/, '');
  return short || appUrl();
}
export const boardUrl = (codeOrSlug: string) => `${linkBase()}/v/${codeOrSlug}`;

export const SLUG_OK = /^[a-z0-9][a-z0-9-]{1,30}$/;
export function toSlug(s: string) {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31);
}

/** Each temp's personal code for this board, made for anyone who hasn't got one yet. */
export async function linksFor(db: SupabaseClient, boardId: string, tempIds: string[]) {
  const out = new Map<string, string>();
  for (let i = 0; i < tempIds.length; i += 300) {
    const { data } = await db.from('board_links').select('code,temp_id').eq('board_id', boardId).in('temp_id', tempIds.slice(i, i + 300));
    for (const r of data ?? []) out.set(r.temp_id, r.code);
  }
  const missing = tempIds.filter((id) => !out.has(id));
  for (let i = 0; i < missing.length; i += 200) {
    const rows = missing.slice(i, i + 200).map((temp_id) => ({ code: newCode(), board_id: boardId, temp_id }));
    const { error } = await db.from('board_links').insert(rows);
    if (!error) { rows.forEach((r) => out.set(r.temp_id, r.code)); continue; }
    // A clash on a code (very rare) or someone added at the same moment: do these one at a time.
    for (const r of rows) {
      for (let tries = 0; tries < 5; tries++) {
        const { error: e } = await db.from('board_links').insert({ ...r, code: tries ? newCode() : r.code });
        if (!e) { out.set(r.temp_id, tries ? '' : r.code); break; }
        const { data: got } = await db.from('board_links').select('code').eq('board_id', boardId).eq('temp_id', r.temp_id).maybeSingle();
        if (got) { out.set(r.temp_id, got.code); break; }
      }
    }
  }
  // Re-read any made on a retry so we hand back the code that was actually saved.
  const redo = [...out].filter(([, c]) => !c).map(([id]) => id);
  if (redo.length) {
    const { data } = await db.from('board_links').select('code,temp_id').eq('board_id', boardId).in('temp_id', redo);
    for (const r of data ?? []) out.set(r.temp_id, r.code);
  }
  return out;
}

export type BoardShift = {
  id: string; client: string; client_id: string | null; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string;
  pay_rate: number; heads: number; job_type: string; ppe: string[]; status: string; logo: string | null; filled: number;
};

const londonToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const londonTime = () => new Date().toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour12: false }).slice(0, 5);
/** Started or cancelled shifts drop off the board. */
export const stillOpen = (s: { shift_date: string; start_time: string; status: string }) =>
  s.status !== 'cancelled' && (s.shift_date > londonToday() || (s.shift_date === londonToday() && s.start_time.slice(0, 5) > londonTime()));

/** The shifts on a board that haven't started yet, in date and time order, with how many are booked and the client's logo. */
export async function boardShifts(db: SupabaseClient, boardId: string): Promise<BoardShift[]> {
  const { data: rows } = await db.from('board_shifts').select('position,shifts(id,client,client_id,site,site_postcode,shift_date,start_time,end_time,pay_rate,heads,job_type,ppe,status)').eq('board_id', boardId);
  const shifts = (rows ?? []).map((r) => ({ ...(r.shifts as unknown as Omit<BoardShift, 'logo' | 'filled'>), position: r.position as number }))
    .filter((s) => s.id && stillOpen(s))
    .sort((a, b) => a.shift_date.localeCompare(b.shift_date) || a.position - b.position || a.start_time.localeCompare(b.start_time) || a.client.localeCompare(b.client));
  if (!shifts.length) return [];
  const ids = shifts.map((s) => s.id);
  const { data: acc } = await db.from('offers').select('shift_id').in('shift_id', ids).eq('status', 'accepted');
  const filled = new Map<string, number>();
  for (const a of acc ?? []) filled.set(a.shift_id, (filled.get(a.shift_id) ?? 0) + 1);
  const clientIds = [...new Set(shifts.map((s) => s.client_id).filter(Boolean))] as string[];
  const logos = new Map<string, string | null>();
  if (clientIds.length) {
    const { data: cs } = await db.from('clients').select('id,logo').in('id', clientIds);
    for (const c of cs ?? []) logos.set(c.id, (c as { logo?: string | null }).logo ?? null);
  }
  return shifts.map(({ position: _p, ...s }) => ({ ...s, pay_rate: Number(s.pay_rate), ppe: s.ppe ?? [], logo: s.client_id ? logos.get(s.client_id) ?? null : null, filled: filled.get(s.id) ?? 0 }));
}

export type InterestResult = { ok: true; status: 'interested' | 'booked' } | { ok: false; error: string };

/**
 * A temp taps "I want this one" (and confirms) on a board. Records them as Interested on that shift,
 * with the same checks as any offer: one shift a day, weekly hours limits, client blocks, full shifts.
 */
export async function registerInterest(db: SupabaseClient, boardId: string, tempId: string, shiftId: string): Promise<InterestResult> {
  const { data: onBoard } = await db.from('board_shifts').select('shift_id').eq('board_id', boardId).eq('shift_id', shiftId).maybeSingle();
  if (!onBoard) return { ok: false, error: 'That shift is no longer on this list. Refresh the page to see what’s available.' };
  const { data: t } = await db.from('temps').select('id,first_name,last_name,status').eq('id', tempId).maybeSingle();
  if (!t) return { ok: false, error: 'We couldn’t find your details. Please call the office.' };
  if (t.status !== 'active') return { ok: false, error: 'Your profile isn’t active at the moment, so you can’t pick shifts. Please call the office.' };
  const { data: s } = await db.from('shifts').select('id,client,client_id,shift_date,start_time,end_time,heads,status,sent_by').eq('id', shiftId).maybeSingle();
  if (!s || !stillOpen(s)) return { ok: false, error: 'Sorry, this shift is no longer available.' };
  if (s.client_id) {
    const { data: block } = await db.from('client_blocks').select('id').eq('client_id', s.client_id).eq('temp_id', tempId).is('lifted_at', null).maybeSingle();
    if (block) return { ok: false, error: 'Sorry, this shift isn’t available to you. Please call the office if you have any questions.' };
  }
  const { data: existing } = await db.from('offers').select('id,status,decline_reason,token').eq('shift_id', shiftId).eq('temp_id', tempId).maybeSingle();
  if (existing?.status === 'accepted') return { ok: true, status: 'booked' };
  if (existing?.status === 'interested') return { ok: true, status: 'interested' };
  if (existing?.status === 'noshow' || (existing?.status === 'declined' && (existing.decline_reason === 'Removed by office' || existing.decline_reason === PASSED_OVER)))
    return { ok: false, error: 'Sorry, this shift isn’t available to you. Please call the office if you have any questions.' };
  const { count: filled } = await db.from('offers').select('id', { count: 'exact', head: true }).eq('shift_id', shiftId).eq('status', 'accepted');
  if ((filled ?? 0) >= s.heads) return { ok: false, error: 'Sorry, this shift has just filled up. Pick another one if you can.' };
  const other = await findClash(db, tempId, s);
  if (other) return { ok: false, error: `You’ve already got a shift that day (${other.client}). You can only pick one shift a day.` };
  if ((await overCap(db, [tempId], s)).has(tempId)) return { ok: false, error: 'This shift would take you over the hours you’re allowed to work that week. Please call the office.' };

  const now = new Date().toISOString();
  const patch = { status: 'interested', ppe_confirmed: true, responded_at: now, standby_at: null, decline_reason: null, via_board: boardId };
  const { data: row, error } = existing
    ? await db.from('offers').update(patch).eq('id', existing.id).select('token').single()
    : await db.from('offers').insert({ shift_id: shiftId, temp_id: tempId, ...patch }).select('token').single();
  if (error || !row) {
    // The database's one-shift-a-day guard caught two picks at the same moment.
    if (/One shift a day/i.test(error?.message ?? '')) return { ok: false, error: 'You’ve already got a shift that day. You can only pick one shift a day.' };
    return { ok: false, error: 'Something went wrong saving that. Please try again or call the office.' };
  }
  const { data: b } = await db.from('boards').select('title').eq('id', boardId).maybeSingle();
  await db.from('audit_log').insert({ actor: null, action: 'offer.interested', detail: `${t.first_name} ${t.last_name} picked ${s.client}, ${shiftWhen(s)} on the "${b?.title ?? 'shift'}" board` });
  await notifyConsultant(db, row.token, true);
  return { ok: true, status: 'interested' };
}

/** They change their mind before the office has confirmed them. */
export async function withdrawInterest(db: SupabaseClient, boardId: string, tempId: string, shiftId: string) {
  const { data: o } = await db.from('offers').select('id,status').eq('shift_id', shiftId).eq('temp_id', tempId).maybeSingle();
  if (!o || o.status !== 'interested') return { ok: false as const, error: 'You can’t cancel this one online now. Please call the office.' };
  await db.from('offers').update({ status: 'declined', decline_reason: 'Changed their mind', responded_at: new Date().toISOString() }).eq('id', o.id);
  const [{ data: t }, { data: s }] = await Promise.all([
    db.from('temps').select('first_name,last_name').eq('id', tempId).maybeSingle(),
    db.from('shifts').select('client,shift_date,start_time,end_time').eq('id', shiftId).maybeSingle(),
  ]);
  if (t && s) await db.from('audit_log').insert({ actor: null, action: 'offer.withdrawn', detail: `${t.first_name} ${t.last_name} cancelled their pick of ${s.client}, ${shiftWhen(s)} on a board` });
  return { ok: true as const };
}
