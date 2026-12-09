import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';

/**
 * Phone push notifications for admins (the ShiftReady app saved to their home screen, or a desktop browser).
 * The push keys are made the first time they're needed and kept in app_secrets, so there's nothing to set up.
 * Each admin turns it on per device on the Alerts page and picks which alerts they want.
 */

export type PushKind = 'signins' | 'missing' | 'test' | 'report' | 'weekly' | 'demo';
export type PushMessage = { title: string; body: string; url?: string; tag?: string };

let cached: { publicKey: string; privateKey: string } | null = null;

async function keys(db: SupabaseClient) {
  if (cached) return cached;
  const read = async () => {
    const { data } = await db.from('app_secrets').select('name,value').in('name', ['vapid_public', 'vapid_private']);
    const m = new Map((data ?? []).map((r) => [r.name as string, r.value as string]));
    return m.get('vapid_public') && m.get('vapid_private') ? { publicKey: m.get('vapid_public')!, privateKey: m.get('vapid_private')! } : null;
  };
  let k = await read();
  if (!k) {
    const made = webpush.generateVAPIDKeys();
    // If two requests race, the first pair saved wins; both then read it back.
    await db.from('app_secrets').upsert([{ name: 'vapid_public', value: made.publicKey }, { name: 'vapid_private', value: made.privateKey }], { onConflict: 'name', ignoreDuplicates: true });
    k = await read();
  }
  if (!k) throw new Error('Couldn’t set up push keys');
  cached = k;
  return k;
}

export async function pushPublicKey(db: SupabaseClient) {
  return (await keys(db)).publicKey;
}

/** Sends to every active admin's devices that want this kind of alert. Never throws: alerts must not break sign in. */
export async function pushAdmins(db: SupabaseClient, kind: PushKind, msg: PushMessage, onlyProfile?: string) {
  try {
    const k = await keys(db);
    let q = db.from('push_subscriptions').select('id,endpoint,p256dh,auth,signins,missing,profiles!inner(role,active)').eq('profiles.role', 'admin').eq('profiles.active', true);
    if (kind === 'signins') q = q.eq('signins', true);
    if (kind === 'missing') q = q.eq('missing', true);
    if (kind === 'weekly') q = q.eq('weekly', true);
    if (onlyProfile) q = q.eq('profile_id', onlyProfile);
    const { data: subs } = await q;
    let sent = 0;
    const payload = JSON.stringify({ title: msg.title, body: msg.body, url: msg.url ?? '/signin', tag: msg.tag });
    await Promise.all((subs ?? []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
          vapidDetails: { subject: 'mailto:noreply@staffselectionuk.com', publicKey: k.publicKey, privateKey: k.privateKey },
          TTL: 3600, urgency: 'high',
        });
        sent++;
      } catch (e) {
        // The phone unsubscribed or the app was removed: forget it.
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.from('push_subscriptions').delete().eq('id', s.id);
      }
    }));
    return sent;
  } catch {
    return 0;
  }
}
