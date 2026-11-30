'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { emailList, sendSheet, shiftTimes, clock, setNotComing, type SendKind } from '@/lib/signinSheet';
import { londonToDate } from '@/lib/when';

type Result = { ok: boolean; error?: string; message?: string };

/** Sign-in sheet settings for a site (pool): the client's usual emails and the site name printed on it. */
export async function saveSigninSettings(poolId: string, p: { emails: string; name: string }): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const list = emailList(p.emails);
  const bad = p.emails.split(/[\s,;]+/).filter((e) => e.trim() && !list.includes(e.trim().toLowerCase()));
  if (bad.length) return { ok: false, error: `Check ${bad.length === 1 ? 'this address' : 'these addresses'}: ${bad.join(', ')}` };
  const { data, error } = await supabase.from('pools').update({ signin_emails: list.join(', ') || null, signin_name: p.name.trim().slice(0, 80) || null }).eq('id', poolId).select('client,site').maybeSingle();
  if (error || !data) return { ok: false, error: 'Couldn’t save. Has supabase/2026-11-29-signin-sheets.sql been run in Supabase?' };
  await audit(supabase, profile.id, 'signin.settings', `Sign-in sheet contacts for ${data.client} ${data.site}: ${list.join(', ') || 'none'}`);
  revalidatePath(`/pools/${poolId}`);
  return { ok: true, message: list.length ? `Saved. ${list.join(', ')} will be filled in when you send a sheet.` : 'Saved.' };
}

/** Office sends the sheet after checking it, to whoever they choose. */
export async function sendSigninNow(shiftId: string, kind: SendKind, emails: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('id').eq('id', shiftId).maybeSingle();
  if (!s) return { ok: false, error: 'Not found.' };
  const list = emailList(emails);
  const bad = emails.split(/[\s,;]+/).filter((e) => e.trim() && !list.includes(e.trim().toLowerCase()));
  if (bad.length) return { ok: false, error: `Check ${bad.length === 1 ? 'this address' : 'these addresses'}: ${bad.join(', ')}` };
  if (!list.length) return { ok: false, error: 'Add at least one email address to send it to.' };
  const r = await sendSheet(createAdminClient(), shiftId, kind, list);
  if (!r.ok) return { ok: false, error: r.error };
  await audit(supabase, profile.id, `signin.${kind}_manual`, `Checked and sent the ${kind === 'prealert' ? 'pre-alert' : 'completed'} sign-in sheet to ${r.to!.join(', ')}`);
  revalidatePath(`/shifts/${shiftId}`);
  return { ok: true, message: r.status === 'dry-run' ? 'Email (Postmark) isn’t set up, so nothing was actually sent.' : `Sent to ${r.to!.join(', ')}.` };
}

/** Switch a shift's sign-in sheet on or off after it was made. */
export async function setSigninSheet(shiftId: string, on: boolean): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data, error } = await supabase.from('shifts').update({ signin_sheet: on }).eq('id', shiftId).select('client,site,shift_date').maybeSingle();
  if (error || !data) return { ok: false, error: 'Couldn’t save. Has supabase/2026-11-29-signin-sheets.sql been run in Supabase?' };
  await audit(supabase, profile.id, 'signin.sheet_toggled', `Sign-in sheet ${on ? 'added to' : 'removed from'} ${data.client} ${data.site} shift on ${data.shift_date}`);
  revalidatePath(`/shifts/${shiftId}`);
  revalidatePath('/signin');
  return { ok: true, message: on ? 'Sign-in sheet added. It shows on the site tablet and the Sign-ins tab.' : 'Sign-in sheet removed from this shift.' };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Office correction of a row on the sheet: time in, time out, break. Every change is logged, and the sheet
 * marks corrected times so the client can see they were changed by the office.
 * `key` is the temp's id, or "w:<entry id>" for someone added on site.
 */
export async function editSigninEntry(shiftId: string, key: string, p: { inTime: string; outTime: string; breakMins: string }): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: s } = await supabase.from('shifts').select('id,client,site,shift_date,start_time,end_time').eq('id', shiftId).maybeSingle();
  if (!s) return { ok: false, error: 'Not found.' };
  const inTime = p.inTime.trim(), outTime = p.outTime.trim(), brk = p.breakMins.trim();
  if (inTime && !HHMM.test(inTime)) return { ok: false, error: 'Time in must be like 18:30.' };
  if (outTime && !HHMM.test(outTime)) return { ok: false, error: 'Time out must be like 03:00.' };
  if (outTime && !inTime) return { ok: false, error: 'Add a time in before a time out.' };
  const breakMins = brk === '' ? null : Math.round(Number(brk));
  if (breakMins != null && (!Number.isFinite(breakMins) || breakMins < 0 || breakMins > 240)) return { ok: false, error: 'Break must be 0 to 240 minutes.' };

  // Times are on the shift's date; an early-hours time on a night shift is the next morning; time out after time in.
  const { start } = shiftTimes(s);
  let inAt: Date | null = null, outAt: Date | null = null;
  if (inTime) {
    inAt = londonToDate(s.shift_date, inTime);
    if (inAt.getTime() < start.getTime() - 6 * 3600e3) inAt = new Date(inAt.getTime() + 864e5);
  }
  if (outTime && inAt) {
    const inDay = inAt.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    outAt = londonToDate(inDay, outTime);
    if (outAt <= inAt) outAt = new Date(outAt.getTime() + 864e5);
    if (outAt.getTime() - inAt.getTime() > 16 * 3600e3) return { ok: false, error: 'That’s over 16 hours. Check the times.' };
  }

  const db = createAdminClient();
  const match = key.startsWith('w:') ? { id: key.slice(2), shift_id: shiftId } : { shift_id: shiftId, temp_id: key };
  if (!key.startsWith('w:')) {
    const { data: o } = await supabase.from('offers').select('id').eq('shift_id', shiftId).eq('temp_id', key).eq('status', 'accepted').maybeSingle();
    if (!o) return { ok: false, error: 'They’re not booked on this shift.' };
  }
  const { data: before } = await db.from('signin_entries').select('in_at,out_at,break_mins,name').match(match).maybeSingle();
  const now = new Date().toISOString();
  const row = { in_at: inAt?.toISOString() ?? null, out_at: outAt?.toISOString() ?? null, break_mins: breakMins, edited_by: profile.id, edited_at: now, updated_at: now };
  const { error } = before
    ? await db.from('signin_entries').update(row).match(match)
    : key.startsWith('w:') ? { error: { message: 'missing' } } : await db.from('signin_entries').insert({ shift_id: shiftId, temp_id: key, ...row });
  if (error) return { ok: false, error: 'Couldn’t save. Try again.' };
  const { data: t } = key.startsWith('w:') ? { data: null } : await supabase.from('temps').select('first_name,last_name').eq('id', key).maybeSingle();
  const who = t ? `${t.first_name} ${t.last_name}` : (before?.name ?? 'someone');
  const fmt = (iso: string | null | undefined) => (iso ? clock(iso) : 'blank');
  await audit(supabase, profile.id, 'signin.edited', `Corrected ${who} on the ${s.client} ${s.site} sign-in sheet (${s.shift_date}): in ${fmt(before?.in_at)} → ${fmt(row.in_at)}, out ${fmt(before?.out_at)} → ${fmt(row.out_at)}, break ${before?.break_mins ?? 'blank'} → ${breakMins ?? 'blank'}`);
  revalidatePath(`/shifts/${shiftId}`);
  revalidatePath('/signin');
  return { ok: true, message: `Saved. ${who}’s times are marked as corrected by the office on the sheet.` };
}

/** Office: take a booked person off the sheet as not coming (stays booked), or put them back. */
export async function setOffSheet(shiftId: string, tempId: string, off: boolean): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: o } = await supabase.from('offers').select('temps(first_name,last_name),shifts(client,site,shift_date)').eq('shift_id', shiftId).eq('temp_id', tempId).eq('status', 'accepted').maybeSingle();
  if (!o) return { ok: false, error: 'They’re not booked on this shift.' };
  const err = await setNotComing(createAdminClient(), shiftId, tempId, off, { profileId: profile.id, name: profile.full_name });
  if (err) return { ok: false, error: err };
  const t = o.temps as unknown as { first_name: string; last_name: string }, sh = o.shifts as unknown as { client: string; site: string; shift_date: string };
  await audit(supabase, profile.id, off ? 'signin.not_coming' : 'signin.put_back', `${t.first_name} ${t.last_name} ${off ? 'taken off' : 'put back on'} the ${sh.client} ${sh.site} sign-in sheet (${sh.shift_date})`);
  revalidatePath(`/signin/${shiftId}`);
  revalidatePath(`/temps/${tempId}`);
  return { ok: true, message: off ? 'Taken off the sheet. They stay booked; the client won’t see them.' : 'Back on the sheet.' };
}
