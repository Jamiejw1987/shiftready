'use server';
import { requireStaff, audit } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { pushPublicKey, pushAdmins } from '@/lib/push';

type Result = { ok: boolean; error?: string; message?: string };
const SETUP = 'Couldn’t save. Has supabase/2026-11-29-signin-sheets.sql been run in Supabase?';

async function admin() {
  const s = await requireStaff();
  return s.profile.role === 'admin' ? s : null;
}

export async function getPushKey(): Promise<string | null> {
  if (!(await admin())) return null;
  try { return await pushPublicKey(createAdminClient()); } catch { return null; }
}

/** This device's settings, if it's turned on. */
export async function myPushDevice(endpoint: string): Promise<{ signins: boolean; missing: boolean; weekly: boolean | null } | null> {
  const a = await admin();
  if (!a) return null;
  const db = createAdminClient();
  const { data, error } = await db.from('push_subscriptions').select('signins,missing,weekly').eq('endpoint', endpoint).eq('profile_id', a.profile.id).maybeSingle();
  if (!error) return data ?? null;
  // Before supabase/2026-12-08b-weekly-reply-alerts.sql is run: weekly is null (shown as needing setup).
  const { data: old } = await db.from('push_subscriptions').select('signins,missing').eq('endpoint', endpoint).eq('profile_id', a.profile.id).maybeSingle();
  return old ? { ...old, weekly: null } : null;
}

export async function savePushDevice(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, device: string): Promise<Result> {
  const a = await admin();
  if (!a) return { ok: false, error: 'Only admins can get sign-in alerts.' };
  if (!/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return { ok: false, error: 'This browser didn’t give a push address. Try again.' };
  const { error } = await createAdminClient().from('push_subscriptions').upsert({
    profile_id: a.profile.id, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device: device.slice(0, 120),
  }, { onConflict: 'endpoint' });
  if (error) return { ok: false, error: SETUP };
  await audit(a.supabase, a.profile.id, 'push.on', `${a.profile.full_name} turned on sign-in alerts on ${device.slice(0, 60)}`);
  return { ok: true, message: 'Alerts are on for this device.' };
}

export async function setPushPrefs(endpoint: string, p: { signins: boolean; missing: boolean; weekly: boolean | null }): Promise<Result> {
  const a = await admin();
  if (!a) return { ok: false, error: 'Not allowed.' };
  const { error } = await createAdminClient().from('push_subscriptions').update({ signins: p.signins, missing: p.missing, ...(p.weekly === null ? {} : { weekly: p.weekly }) }).eq('endpoint', endpoint).eq('profile_id', a.profile.id);
  return error ? { ok: false, error: p.weekly === null ? SETUP : 'Couldn’t save. Run supabase/2026-12-08b-weekly-reply-alerts.sql in Supabase first.' } : { ok: true, message: 'Saved.' };
}

export async function removePushDevice(endpoint: string): Promise<Result> {
  const a = await admin();
  if (!a) return { ok: false, error: 'Not allowed.' };
  await createAdminClient().from('push_subscriptions').delete().eq('endpoint', endpoint).eq('profile_id', a.profile.id);
  await audit(a.supabase, a.profile.id, 'push.off', `${a.profile.full_name} turned off sign-in alerts on a device`);
  return { ok: true, message: 'Alerts are off for this device.' };
}

export async function testPush(): Promise<Result> {
  const a = await admin();
  if (!a) return { ok: false, error: 'Not allowed.' };
  const n = await pushAdmins(createAdminClient(), 'test', { title: 'ShiftReady test alert', body: 'Sign-in alerts are working on this device.', url: '/signin', tag: 'test' }, a.profile.id);
  return n ? { ok: true, message: `Sent to ${n} device${n === 1 ? '' : 's'}. It should pop up in a few seconds.` } : { ok: false, error: 'Couldn’t send. Turn alerts off and on again on this device.' };
}
