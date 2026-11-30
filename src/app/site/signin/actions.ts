'use server';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { currentSupervisor } from '@/lib/siteAuth';
import { supervisorShifts, TRAVEL, clock, setNotComing } from '@/lib/signinSheet';
import { pushAdmins } from '@/lib/push';

type Result = { ok: boolean; error?: string; message?: string };
const okSig = (s: string | null | undefined) => !!s && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s) && s.length < 300_000;
const UNDO_MINS = 10;

/**
 * Who a tablet row is: a temp booked on the shift (key = their temp id), or someone the supervisor
 * added on site by name (key = "w:<entry id>"). The supervisor can only touch shifts on their list.
 */
async function allowed(shiftId: string, key?: string) {
  const sup = await currentSupervisor();
  if (!sup) return null;
  const db = createAdminClient();
  const shift = (await supervisorShifts(db, sup)).find((s) => s.id === shiftId);
  if (!shift) return null;
  if (!key) return { sup, db, shift, name: '', match: {} as Record<string, string> };
  if (key.startsWith('w:')) {
    const id = key.slice(2);
    const { data: e } = await db.from('signin_entries').select('id,name').eq('id', id).eq('shift_id', shiftId).is('temp_id', null).maybeSingle();
    return e ? { sup, db, shift, name: e.name as string, match: { id } as Record<string, string> } : null;
  }
  const { data: o } = await db.from('offers').select('temps(first_name,last_name)').eq('shift_id', shiftId).eq('temp_id', key).eq('status', 'accepted').maybeSingle();
  if (!o) return null;
  const t = o.temps as unknown as { first_name: string; last_name: string };
  return { sup, db, shift, name: `${t.first_name} ${t.last_name}`, match: { shift_id: shiftId, temp_id: key } as Record<string, string> };
}

type Ctx = NonNullable<Awaited<ReturnType<typeof allowed>>>;
const entryQuery = (a: Ctx, cols: string) => a.db.from('signin_entries').select(cols).match(a.match).maybeSingle();
const where = (a: Ctx) => `${a.shift.client} ${a.shift.site}`;
const by = (a: Ctx) => `${a.sup.full_name}, site login ${a.sup.username}`;

/** Someone on site who isn't on the list (not booked, or not in ShiftReady at all): the supervisor writes their name on. */
export async function addOnSite(p: { shiftId: string; name: string }): Promise<Result & { key?: string }> {
  const a = await allowed(p.shiftId);
  if (!a) return { ok: false, error: 'You can only add people to today’s shifts.' };
  const name = p.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name.split(' ').length < 2 || name.length < 4) return { ok: false, error: 'Write their first name and surname.' };
  const { data, error } = await a.db.from('signin_entries').insert({ shift_id: p.shiftId, temp_id: null, name, added_by: a.sup.id }).select('id').single();
  if (error || !data) return { ok: false, error: 'Couldn’t add them. Check the signal and try again.' };
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.added_on_site', detail: `${name} added by hand on site at ${where(a)} (${by(a)})` });
  revalidatePath('/site/signin');
  return { ok: true, key: `w:${data.id}`, message: `${name} added. Now they sign in below.` };
}

export async function workerSignIn(p: { shiftId: string; key: string; travel: string; vehicle: string; sig: string | null }): Promise<Result> {
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'They’re not on this shift’s list. Refresh the page.' };
  const travel = TRAVEL.find((t) => t === p.travel) ?? null;
  if (!travel) return { ok: false, error: 'Pick how they got here.' };
  const vehicle = p.vehicle.trim().slice(0, 80);
  if (travel === 'Car' && !vehicle) return { ok: false, error: 'Add the car’s registration (make and model if they know it).' };
  if (!okSig(p.sig)) return { ok: false, error: 'They need to sign in the box.' };
  const { data: had } = await entryQuery(a, 'in_at');
  if ((had as { in_at?: string } | null)?.in_at) return { ok: false, error: `${a.name} is already signed in.` };
  const now = new Date().toISOString();
  const row = { travel, vehicle: vehicle || null, in_sig: p.sig, in_at: now, in_by: a.sup.id, updated_at: now };
  const { error } = a.match.id
    ? await a.db.from('signin_entries').update(row).eq('id', a.match.id)
    : await a.db.from('signin_entries').upsert({ shift_id: p.shiftId, temp_id: p.key, ...row }, { onConflict: 'shift_id,temp_id' });
  if (error) return { ok: false, error: 'Couldn’t save. Check the signal and try again.' };
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.in', detail: `${a.name} signed in at ${where(a)} (${by(a)})` });
  await pushAdmins(a.db, 'signins', { title: `${a.name} signed in${a.match.id ? ' (added on site)' : ''}`, body: `${where(a)} · ${clock(now)}`, url: `/signin/${p.shiftId}`, tag: `in-${p.shiftId}-${p.key}` });
  revalidatePath('/site/signin');
  return { ok: true, message: `${a.name} signed in.` };
}

export async function workerSignOut(p: { shiftId: string; key: string; breakMins: number; sig: string | null }): Promise<Result> {
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'They’re not on this shift’s list. Refresh the page.' };
  const breakMins = Math.round(Number(p.breakMins));
  if (!Number.isFinite(breakMins) || breakMins < 0 || breakMins > 240) return { ok: false, error: 'Enter their break in minutes (0 if none).' };
  if (!okSig(p.sig)) return { ok: false, error: 'They need to sign in the box.' };
  const { data } = await entryQuery(a, 'in_at,out_at');
  const e = data as { in_at?: string; out_at?: string } | null;
  if (!e?.in_at) return { ok: false, error: `${a.name} hasn’t signed in yet.` };
  if (e.out_at) return { ok: false, error: `${a.name} is already signed out.` };
  const now = new Date().toISOString();
  const { error } = await a.db.from('signin_entries').update({ out_sig: p.sig, out_at: now, out_by: a.sup.id, break_mins: breakMins, updated_at: now }).match(a.match);
  if (error) return { ok: false, error: 'Couldn’t save. Check the signal and try again.' };
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.out', detail: `${a.name} signed out at ${where(a)}, ${breakMins} min break (${by(a)})` });
  await pushAdmins(a.db, 'signins', { title: `${a.name} signed out`, body: `${where(a)} · ${clock(now)} · ${breakMins} min break`, url: `/signin/${p.shiftId}`, tag: `out-${p.shiftId}-${p.key}` });
  revalidatePath('/site/signin');
  return { ok: true, message: `${a.name} signed out.` };
}

/** Tapped the wrong person: undo a sign in or sign out within 10 minutes. Undoing the sign in of someone added on site removes them. */
export async function undoSignin(p: { shiftId: string; key: string; which: 'in' | 'out' }): Promise<Result> {
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'Not allowed.' };
  const { data } = await entryQuery(a, 'in_at,out_at');
  const e = data as { in_at?: string | null; out_at?: string | null } | null;
  const at = p.which === 'in' ? e?.in_at : e?.out_at;
  if (!at) return { ok: false, error: 'Nothing to undo.' };
  if (p.which === 'in' && e?.out_at) return { ok: false, error: 'Undo their sign out first.' };
  if (Date.now() - Date.parse(at) > UNDO_MINS * 6e4) return { ok: false, error: `It’s been more than ${UNDO_MINS} minutes. Call the office to fix it.` };
  const clear = p.which === 'in' ? { in_at: null, in_sig: null, in_by: null } : { out_at: null, out_sig: null, out_by: null, break_mins: null };
  await a.db.from('signin_entries').update({ ...clear, updated_at: new Date().toISOString() }).match(a.match);
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.undo', detail: `Sign ${p.which} undone for ${a.name} at ${where(a)} (${a.sup.full_name})` });
  revalidatePath('/site/signin');
  return { ok: true, message: `Sign ${p.which} undone for ${a.name}.` };
}

/** Added someone by mistake (before they've signed in). */
export async function removeOnSite(p: { shiftId: string; key: string }): Promise<Result> {
  if (!p.key.startsWith('w:')) return { ok: false, error: 'Only people added on site can be removed here. Call the office.' };
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'Not allowed.' };
  const { data } = await entryQuery(a, 'in_at');
  if ((data as { in_at?: string } | null)?.in_at) return { ok: false, error: 'They’ve signed in. Undo that first.' };
  await a.db.from('signin_entries').delete().match(a.match);
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.removed_on_site', detail: `${a.name} (added on site) removed from ${where(a)} (${a.sup.full_name})` });
  revalidatePath('/site/signin');
  return { ok: true, message: `${a.name} removed.` };
}

/** Booked but not coming (e.g. overbooked): off the client's sheet, still booked. Someone added on site is just removed. */
export async function notComing(p: { shiftId: string; key: string }): Promise<Result> {
  if (p.key.startsWith('w:')) return removeOnSite(p);
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'They’re not on this shift’s list. Refresh the page.' };
  const err = await setNotComing(a.db, p.shiftId, p.key, true, { siteId: a.sup.id, name: a.sup.full_name });
  if (err) return { ok: false, error: err };
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.not_coming', detail: `${a.name} taken off the ${where(a)} sign-in sheet as not coming (${by(a)})` });
  revalidatePath('/site/signin');
  return { ok: true, message: `${a.name} taken off the sheet. Put them back from the bottom of the list if they turn up.` };
}

export async function putBack(p: { shiftId: string; key: string }): Promise<Result> {
  const a = await allowed(p.shiftId, p.key);
  if (!a) return { ok: false, error: 'They’re not on this shift’s list. Refresh the page.' };
  const err = await setNotComing(a.db, p.shiftId, p.key, false, { siteId: a.sup.id, name: a.sup.full_name });
  if (err) return { ok: false, error: err };
  await a.db.from('audit_log').insert({ actor: null, action: 'signin.put_back', detail: `${a.name} put back on the ${where(a)} sign-in sheet (${by(a)})` });
  revalidatePath('/site/signin');
  return { ok: true, message: `${a.name} is back on the sheet.` };
}
