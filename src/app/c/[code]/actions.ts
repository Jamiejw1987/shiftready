'use server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { siteByCode, whoFromCookie, clock, savePhoto, othersToClock, WHO_COOKIE, type Fix, type ClockResult } from '@/lib/clock';

const cleanFix = (f: Fix): Fix => (f && Number.isFinite(f.lat) && Number.isFinite(f.lng) && Math.abs(f.lat) <= 90 && Math.abs(f.lng) <= 180 ? { lat: f.lat, lng: f.lng, acc: f.acc } : null);

/** Clock yourself in or out on your own phone. */
export async function clockMe(code: string, photo: string, fix: Fix): Promise<ClockResult> {
  const db = createAdminClient();
  const site = await siteByCode(db, code.toLowerCase());
  if (!site) return { ok: false, error: 'This QR code isn’t in use any more. Please speak to the office.' };
  const who = await whoFromCookie(db, cookies().get(WHO_COOKIE)?.value);
  if (!who) return { ok: false, error: 'We don’t know who you are on this phone yet. Open any link we’ve texted you, then scan again.' };
  const path = await savePhoto(db, site.id, photo);
  if (!path) return { ok: false, error: 'Please take a selfie first.' };
  const r = await clock(db, { site, temp: who, via: 'qr', photo: path, fix: cleanFix(fix) });
  revalidatePath(`/c/${code}`);
  return r;
}

/** Clock in or out someone booked here whose phone is dead or who has no smartphone. */
export async function clockOther(code: string, tempId: string, photo: string, fix: Fix): Promise<ClockResult> {
  const db = createAdminClient();
  const site = await siteByCode(db, code.toLowerCase());
  if (!site) return { ok: false, error: 'This QR code isn’t in use any more.' };
  const by = await whoFromCookie(db, cookies().get(WHO_COOKIE)?.value);
  if (!by) return { ok: false, error: 'Only Staff Selection UK workers can clock someone in.' };
  const allowed = await othersToClock(db, site, by.id);
  if (!allowed.some((o) => o.id === tempId)) return { ok: false, error: 'They aren’t booked here right now.' };
  const { data: t } = await db.from('temps').select('id,first_name,last_name,status').eq('id', tempId).maybeSingle();
  if (!t) return { ok: false, error: 'They couldn’t be found.' };
  const path = await savePhoto(db, site.id, photo);
  if (!path) return { ok: false, error: 'Please take a selfie of them first.' };
  const r = await clock(db, { site, temp: t, via: 'mate', photo: path, fix: cleanFix(fix), by });
  if (r.ok) r.message = `${t.first_name}: ${r.message}`;
  revalidatePath(`/c/${code}`);
  return r;
}
