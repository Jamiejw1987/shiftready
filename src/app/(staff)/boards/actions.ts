'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireStaff, audit } from '@/lib/auth';
import { SLUG_OK, toSlug, boardUrl } from '@/lib/boards';
import { sendSms, sendMany } from '@/lib/sms';
import { createAdminClient } from '@/lib/supabase/admin';

type Result = { ok: boolean; error?: string; message?: string };

async function slugProblem(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], slug: string, exceptId?: string) {
  if (!SLUG_OK.test(slug)) return 'The link name can only use lower-case letters, numbers and dashes, 2 to 31 characters, e.g. coventry or leeds-depots.';
  let q = supabase.from('boards').select('id').eq('slug', slug);
  if (exceptId) q = q.neq('id', exceptId);
  const { data } = await q.maybeSingle();
  if (data) return `Another board already uses “${slug}”. Pick a different link name.`;
  const { data: code } = await supabase.from('board_links').select('code').eq('code', slug).maybeSingle();
  if (code) return `“${slug}” can’t be used. Pick a different link name.`;
  return null;
}

export async function createBoard(input: { title: string; slug: string; intro: string }) {
  const { supabase, profile } = await requireStaff();
  const title = input.title.trim().slice(0, 80);
  const slug = toSlug(input.slug || input.title);
  if (!title) return { ok: false, error: 'Give the board a heading, e.g. Shifts in the Coventry area.' } as Result;
  const bad = await slugProblem(supabase, slug);
  if (bad) return { ok: false, error: bad } as Result;
  const { data, error } = await supabase.from('boards').insert({ title, slug, intro: input.intro.trim().slice(0, 240) || null, created_by: profile.id }).select('id').single();
  if (error || !data) return { ok: false, error: error?.message?.includes('boards') ? 'Run supabase/2026-12-03-shift-boards.sql in Supabase first.' : 'Couldn’t create the board.' } as Result;
  await audit(supabase, profile.id, 'board.created', `Created shift board "${title}" (/${slug})`);
  revalidatePath('/boards');
  redirect(`/boards/${data.id}`);
}

export async function updateBoard(id: string, input: { title: string; slug: string; intro: string; active: boolean }): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const title = input.title.trim().slice(0, 80);
  const slug = toSlug(input.slug);
  if (!title) return { ok: false, error: 'Give the board a heading.' };
  const bad = await slugProblem(supabase, slug, id);
  if (bad) return { ok: false, error: bad };
  const { error } = await supabase.from('boards').update({ title, slug, intro: input.intro.trim().slice(0, 240) || null, active: input.active, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) return { ok: false, error: 'Couldn’t save the board.' };
  await audit(supabase, profile.id, 'board.updated', `Updated shift board "${title}"${input.active ? '' : ' (closed)'}`);
  revalidatePath(`/boards/${id}`);
  revalidatePath('/boards');
  return { ok: true, message: 'Saved.' };
}

/** Sets exactly which shifts are on the board, in the order given. */
export async function setBoardShifts(id: string, shiftIds: string[]): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const ids = [...new Set(shiftIds)].slice(0, 200);
  const { data: cur } = await supabase.from('board_shifts').select('shift_id').eq('board_id', id);
  const remove = (cur ?? []).map((r) => r.shift_id).filter((s) => !ids.includes(s));
  if (remove.length) await supabase.from('board_shifts').delete().eq('board_id', id).in('shift_id', remove);
  if (ids.length) {
    const { error } = await supabase.from('board_shifts').upsert(ids.map((shift_id, position) => ({ board_id: id, shift_id, position })), { onConflict: 'board_id,shift_id' });
    if (error) return { ok: false, error: 'Couldn’t save the shifts.' };
  }
  await supabase.from('boards').update({ updated_at: new Date().toISOString() }).eq('id', id);
  await audit(supabase, profile.id, 'board.shifts', `Set ${ids.length} shift${ids.length === 1 ? '' : 's'} on a shift board`);
  revalidatePath(`/boards/${id}`);
  return { ok: true, message: `${ids.length} shift${ids.length === 1 ? '' : 's'} on the board.` };
}

export async function deleteBoard(id: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: b } = await supabase.from('boards').select('title').eq('id', id).maybeSingle();
  const { error } = await supabase.from('boards').delete().eq('id', id);
  if (error) return { ok: false, error: 'Couldn’t delete the board.' };
  await audit(supabase, profile.id, 'board.deleted', `Deleted shift board "${b?.title ?? ''}". Old links to it stop working`);
  revalidatePath('/boards');
  redirect('/boards');
}

/**
 * Who a reminder would go to: texted this board, not reminded since the last send, no shift on it yet,
 * and either never opened the link ('unopened') or opened it without picking ('unpicked').
 */
async function reminderTargets(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], boardId: string, who: 'unopened' | 'unpicked') {
  const links: { temp_id: string; code: string; opened_at: string | null; reminded_at: string | null }[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from('board_links').select('temp_id,code,opened_at,reminded_at').eq('board_id', boardId).gt('sent_count', 0).order('code').range(from, from + 999);
    if (error || !data) break;
    links.push(...data);
    if (data.length < 1000) break;
  }
  const { data: on } = await supabase.from('board_shifts').select('shift_id').eq('board_id', boardId);
  const picked = new Set<string>();
  const shiftIds = (on ?? []).map((r) => r.shift_id);
  if (shiftIds.length) {
    const { data: held } = await supabase.from('offers').select('temp_id').in('shift_id', shiftIds).in('status', ['interested', 'accepted']);
    (held ?? []).forEach((h) => picked.add(h.temp_id));
  }
  return links.filter((l) => !l.reminded_at && !picked.has(l.temp_id) && (who === 'unopened' ? !l.opened_at : !!l.opened_at));
}

export async function reminderCounts(boardId: string) {
  const { supabase } = await requireStaff();
  const [a, b] = await Promise.all([reminderTargets(supabase, boardId, 'unopened'), reminderTargets(supabase, boardId, 'unpicked')]);
  return { unopened: a.length, unpicked: b.length };
}

export async function sendReminder(boardId: string, who: 'unopened' | 'unpicked', body: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const text = body.trim();
  if (!/\{board\}/.test(text)) return { ok: false, error: 'Keep {board} in the message: it becomes each person’s link.' };
  if (text.length > 600) return { ok: false, error: 'Keep the message under 600 characters.' };
  const { data: b } = await supabase.from('boards').select('id,title,active').eq('id', boardId).maybeSingle();
  if (!b) return { ok: false, error: 'Board not found.' };
  if (!b.active) return { ok: false, error: 'This board is closed. Open it again first.' };
  const targets = await reminderTargets(supabase, boardId, who);
  if (!targets.length) return { ok: false, error: 'Nobody to remind.' };
  const ids = targets.map((t) => t.temp_id);
  const temps: { id: string; first_name: string; mobile: string; status: string }[] = [];
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await supabase.from('temps').select('id,first_name,mobile,status').in('id', ids.slice(i, i + 300));
    temps.push(...(data ?? []));
  }
  const code = new Map(targets.map((t) => [t.temp_id, t.code]));
  const active = temps.filter((t) => t.status === 'active');
  const res = await sendMany(active, (t) => sendSms({ db: supabase, to: t.mobile, kind: 'bulk', tempId: t.id, sentBy: profile.id,
    body: text.replace(/\{first\}/g, t.first_name).replace(/\{board\}/g, boardUrl(code.get(t.id)!)) }));
  await createAdminClient().rpc('board_links_sent', { p_board: boardId, p_temps: active.map((t) => t.id), p_reminder: true });
  await audit(supabase, profile.id, 'board.reminder', `Sent a reminder for the "${b.title}" board to ${res.sent} temps who ${who === 'unopened' ? 'hadn’t opened it' : 'opened it but didn’t pick a shift'}`);
  revalidatePath(`/boards/${boardId}`);
  return { ok: true, message: `Reminder sent to ${res.sent}${res.failed ? `. ${res.failed} failed` : ''}${res.off ? `. ${res.off} not sent: messages switched off` : ''}.` };
}
