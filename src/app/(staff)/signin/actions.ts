'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { emailList, sendSheet, type SendKind } from '@/lib/signinSheet';

type Result = { ok: boolean; error?: string; message?: string };

/** Sign-in sheet settings for a site (pool): on/off, who gets it, the site name printed on it. */
export async function saveSigninSettings(poolId: string, p: { on: boolean; emails: string; name: string }): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const list = emailList(p.emails);
  const bad = p.emails.split(/[\s,;]+/).filter((e) => e.trim() && !list.includes(e.trim().toLowerCase()));
  if (bad.length) return { ok: false, error: `Check ${bad.length === 1 ? 'this address' : 'these addresses'}: ${bad.join(', ')}` };
  if (p.on && !list.length) return { ok: false, error: 'Add at least one client email to switch it on.' };
  const { data, error } = await supabase.from('pools').update({ signin_on: p.on, signin_emails: list.join(', ') || null, signin_name: p.name.trim().slice(0, 80) || null }).eq('id', poolId).select('client,site').maybeSingle();
  if (error || !data) return { ok: false, error: 'Couldn’t save. Has supabase/2026-11-29-signin-sheets.sql been run in Supabase?' };
  await audit(supabase, profile.id, 'signin.settings', `Sign-in sheet for ${data.client} ${data.site}: ${p.on ? `on, to ${list.join(', ')}` : 'off'}`);
  revalidatePath(`/pools/${poolId}`);
  return { ok: true, message: p.on ? `Saved. Sheets go to ${list.join(', ')}.` : 'Saved. Sign-in sheets are off for this site.' };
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
