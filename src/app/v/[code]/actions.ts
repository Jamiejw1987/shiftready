'use server';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { linksFor, registerInterest, withdrawInterest } from '@/lib/boards';
import { toE164 } from '@/lib/phone';

const CODE = /^[A-Za-z0-9]{6}$/;
const UUID = /^[0-9a-f-]{36}$/i;

async function resolve(code: string) {
  if (!CODE.test(code)) return null;
  const { data } = await createAdminClient().from('board_links').select('board_id,temp_id').eq('code', code).maybeSingle();
  return data;
}

/** "Yes, I'm interested" on the confirm pop-up. */
export async function pickShift(code: string, shiftId: string) {
  if (!UUID.test(shiftId)) return { ok: false as const, error: 'That shift couldn’t be found.' };
  const who = await resolve(code);
  if (!who) return { ok: false as const, error: 'This link isn’t working. Please use the link in your text, or call the office.' };
  const r = await registerInterest(createAdminClient(), who.board_id, who.temp_id, shiftId);
  revalidatePath(`/v/${code}`);
  return r;
}

export async function cancelPick(code: string, shiftId: string) {
  if (!UUID.test(shiftId)) return { ok: false as const, error: 'That shift couldn’t be found.' };
  const who = await resolve(code);
  if (!who) return { ok: false as const, error: 'This link isn’t working. Please call the office.' };
  const r = await withdrawInterest(createAdminClient(), who.board_id, who.temp_id, shiftId);
  revalidatePath(`/v/${code}`);
  return r;
}

/**
 * Someone opened the board's plain link (forwarded, or typed in): match their mobile to their record and
 * hand back their own link, so from then on the board knows who they are.
 */
export async function findMe(slug: string, mobile: string) {
  const e164 = toE164(mobile);
  if (!e164) return { ok: false as const, error: 'Enter the UK mobile number you gave us, e.g. 07700 900123.' };
  const db = createAdminClient();
  const { data: b } = await db.from('boards').select('id').eq('slug', slug.toLowerCase()).maybeSingle();
  if (!b) return { ok: false as const, error: 'This list isn’t available any more.' };
  const { data: t } = await db.from('temps').select('id,status').eq('mobile', e164).maybeSingle();
  if (!t || ['invited', 'review'].includes(t.status)) return { ok: false as const, notRegistered: true, error: 'We couldn’t find that number. If you’re new, please register with us first, or call the office.' };
  const code = (await linksFor(db, b.id, [t.id])).get(t.id);
  if (!code) return { ok: false as const, error: 'Something went wrong. Please try again.' };
  return { ok: true as const, code };
}
