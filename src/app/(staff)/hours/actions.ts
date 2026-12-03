'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { londonToDate } from '@/lib/when';
import { buildTimesheet, timesheetPdf, timesheetXlsx, timesheetName } from '@/lib/hours';
import { mondayOf } from '@/lib/poolWeek';
import { sendEmail, clientStream } from '@/lib/email';
import { emailList } from '@/lib/signinSheet';

type Result = { ok: boolean; error?: string; message?: string };

/** Here but not booked: put their clock-in (or out) on a shift at that site. */
export async function approvePending(id: string, shiftId: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: p } = await supabase.from('clock_pending').select('id,temp_id,kind,at,via,photo,dist_m,note,status,temps(first_name,last_name)').eq('id', id).maybeSingle();
  if (!p || p.status !== 'pending') return { ok: false, error: 'Already dealt with.' };
  if (!shiftId) return { ok: false, error: 'Pick which shift to put them on.' };
  const t = p.temps as unknown as { first_name: string; last_name: string };
  const { data: e } = await supabase.from('signin_entries').select('id,in_at').eq('shift_id', shiftId).eq('temp_id', p.temp_id).maybeSingle();
  const flag = `Not booked, approved by ${profile.full_name}${p.note ? ` (${p.note})` : ''}`;
  if (p.kind === 'in') {
    const row = { in_at: p.at, in_via: p.via, in_photo: p.photo, in_dist_m: p.dist_m, flag, flag_cleared_at: new Date().toISOString(), flag_cleared_by: profile.id, updated_at: new Date().toISOString() };
    const { error } = e ? await supabase.from('signin_entries').update(row).eq('id', e.id) : await supabase.from('signin_entries').insert({ shift_id: shiftId, temp_id: p.temp_id, ...row });
    if (error) return { ok: false, error: 'Couldn’t add them to that shift.' };
  } else {
    if (!e?.in_at) return { ok: false, error: 'Approve their clock-in on that shift first.' };
    await supabase.from('signin_entries').update({ out_at: p.at, out_via: p.via, out_photo: p.photo, out_dist_m: p.dist_m, updated_at: new Date().toISOString() }).eq('id', e.id);
  }
  await supabase.from('shifts').update({ signin_sheet: true }).eq('id', shiftId);
  await supabase.from('clock_pending').update({ status: 'approved', shift_id: shiftId, decided_by: profile.id, decided_at: new Date().toISOString() }).eq('id', id);
  await audit(supabase, profile.id, 'clock.approved', `Approved ${t.first_name} ${t.last_name}'s clock-${p.kind} (not booked) onto a shift`);
  revalidatePath('/hours');
  return { ok: true, message: 'Approved and added to the sign-in sheet.' };
}

export async function rejectPending(id: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  await supabase.from('clock_pending').update({ status: 'rejected', decided_by: profile.id, decided_at: new Date().toISOString() }).eq('id', id).eq('status', 'pending');
  await audit(supabase, profile.id, 'clock.rejected', 'Rejected a clock-in from someone not booked');
  revalidatePath('/hours');
  return { ok: true };
}

/** The office has looked at a flagged clock-in (off site, no location, by text, someone else's phone) and it's fine. */
export async function clearFlag(entryId: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { error } = await supabase.from('signin_entries').update({ flag_cleared_at: new Date().toISOString(), flag_cleared_by: profile.id }).eq('id', entryId);
  if (error) return { ok: false, error: 'Couldn’t update.' };
  revalidatePath('/hours');
  return { ok: true };
}

/** Someone forgot to clock out: the office fills it in (shown with * on the sheet as an office edit). */
export async function setClockOut(entryId: string, hhmm: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return { ok: false, error: 'Enter a time like 14:00.' };
  const { data: e } = await supabase.from('signin_entries').select('in_at,temp_id,name,shifts(shift_date)').eq('id', entryId).maybeSingle();
  if (!e?.in_at) return { ok: false, error: 'Not found.' };
  const day = new Date(e.in_at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  let out = londonToDate(day, hhmm);
  if (out.getTime() <= Date.parse(e.in_at)) out = new Date(out.getTime() + 864e5);   // night shift: out the next morning
  const { error } = await supabase.from('signin_entries').update({ out_at: out.toISOString(), out_via: 'office', edited_by: profile.id, edited_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', entryId);
  if (error) return { ok: false, error: 'Couldn’t save.' };
  await audit(supabase, profile.id, 'clock.out_set', `Set a missed clock-out to ${hhmm}`);
  revalidatePath('/hours');
  return { ok: true };
}

/** Emails the standard timesheet (PDF + Excel) to a client, only when the office chooses to. */
export async function emailTimesheet(siteId: string, week: string, to: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const list = emailList(to);
  if (!list.length) return { ok: false, error: 'Add an email address.' };
  const t = await buildTimesheet(supabase, siteId, mondayOf(week));
  if (!t) return { ok: false, error: 'Site not found.' };
  if (!t.workers.length) return { ok: false, error: 'Nobody clocked in that week.' };
  const [pdf, xlsx] = await Promise.all([timesheetPdf(t), timesheetXlsx(t)]);
  const name = timesheetName(t);
  const intro = `Please find attached the Staff Selection UK timesheet for ${t.site.label}, week commencing ${t.weekLabel}.`;
  const errors: string[] = [];
  for (const addr of list) {
    const r = await sendEmail({ to: addr, subject: `Staff Selection UK timesheet: ${t.site.label}, w/c ${t.weekLabel}`, stream: clientStream(), tag: 'timesheet',
      text: ['Hi,', '', intro, '', 'Kind regards,', 'Staff Selection UK'].join('\n'), html: `<p>Hi,</p><p>${intro}</p><p>Kind regards,<br>Staff Selection UK</p>`,
      attachments: [{ name: `${name}.pdf`, content: pdf, type: 'application/pdf' }, { name: `${name}.xlsx`, content: xlsx, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }] });
    if (!r.ok) errors.push(`${addr}: ${r.error}`);
  }
  await audit(supabase, profile.id, 'timesheet.sent', `Emailed the ${t.site.label} timesheet (w/c ${t.week}) to ${list.join(', ')}${errors.length ? `. Errors: ${errors.join('; ')}` : ''}`);
  return errors.length === list.length ? { ok: false, error: errors.join('; ') } : { ok: true, message: `Timesheet emailed to ${list.join(', ')}.` };
}
