'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { emailList, sendSheet, type SendKind } from '@/lib/signinSheet';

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
