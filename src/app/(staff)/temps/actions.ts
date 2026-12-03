'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { toE164, displayMobile } from '@/lib/phone';
import { geocodePostcodes, geocodePostcode, looksLikePostcode, normalisePostcode, geocodePlace } from '@/lib/geo';
import { sendSms, sendMany, sendToTemp } from '@/lib/sms';
import { welcomeText, welcomeWa, appUrl, holdText, unholdText } from '@/lib/texts';
import { JOB_TYPES } from '@/lib/format';
import { createAdminClient } from '@/lib/supabase/admin';
import { removeTempFiles } from '@/lib/storage';
import { workHistory } from '@/lib/workHistory';
import { linksFor, boardUrl } from '@/lib/boards';
import { welcomeMessageProblems, isDefaultWelcome, renderWelcomeMessage } from '@/lib/welcomeMessage';

export type NewTemp = { first: string; last: string; mobile: string; postcode: string; types: string[] };
type Result = { ok: boolean; error?: string; message?: string };

const cleanTypes = (types: string[]) => types.filter((t) => (JOB_TYPES as readonly string[]).includes(t));

export async function addTemp(input: NewTemp, confirmedCompliant: boolean): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const first = input.first.trim(), last = input.last.trim();
  const mobile = toE164(input.mobile);
  const problems: string[] = [];
  if (!first || !last) problems.push('add a first name and surname');
  if (!mobile) problems.push('enter a UK mobile starting 07');
  if (!looksLikePostcode(input.postcode)) problems.push('enter a full postcode');
  if (!cleanTypes(input.types).length) problems.push('tick at least one job type');
  if (!confirmedCompliant) problems.push('confirm they’re already fully compliant');
  if (problems.length) return { ok: false, error: 'To add this temp, ' + problems.join(', ') + '.' };

  const postcode = normalisePostcode(input.postcode);
  const point = await geocodePostcode(postcode);
  if (!point) return { ok: false, error: `We couldn’t find the postcode ${postcode}. Check it and try again.` };

  const { data, error } = await supabase
    .from('temps')
    .insert({ first_name: first, last_name: last, mobile, postcode, lat: point.lat, lng: point.lng, job_types: cleanTypes(input.types), added_by: profile.id })
    .select()
    .single();
  if (error) return { ok: false, error: error.code === '23505' ? 'That mobile number is already on the list.' : 'Couldn’t save this temp. Try again.' };

  const sms = await sendToTemp({ db: supabase, temp: data, body: welcomeText(data.first_name, data.optin_token), kind: 'welcome', sentBy: profile.id, wa: { template: 'welcome', vars: welcomeWa(data.first_name) } });
  await audit(supabase, profile.id, 'temp.added', `Added ${first} ${last}. Welcome text ${sms.ok ? 'sent' : 'failed'} to ${displayMobile(data.mobile)}`);
  revalidatePath('/temps');
  return sms.ok
    ? { ok: true, message: `${first} ${last} added. Welcome text sent.` }
    : { ok: true, message: `${first} ${last} added, but the welcome text failed (${sms.error}). Use Resend welcome.` };
}

export type ImportRow = NewTemp;

export async function importTemps(rows: ImportRow[], message?: string): Promise<Result & { added?: number; skipped?: { row: number; reason: string }[] }> {
  const { supabase, profile } = await requireStaff();
  if (rows.length > 2000) return { ok: false, error: 'That file has more than 2,000 rows. Split it into smaller files.' };
  // A custom welcome goes as a plain text: WhatsApp only allows its pre-approved wording for a first message.
  const custom = message && !isDefaultWelcome(message) ? message.replace(/\s+/g, ' ').trim() : null;
  if (custom) {
    const problems = welcomeMessageProblems(custom);
    if (problems.length) return { ok: false, error: problems.join('. ') + '.' };
  }

  const { data: existing } = await supabase.from('temps').select('mobile');
  const known = new Set((existing ?? []).map((t) => t.mobile));
  const skipped: { row: number; reason: string }[] = [];
  const valid: (NewTemp & { e164: string; pc: string; i: number })[] = [];

  rows.forEach((r, i) => {
    const e164 = toE164(r.mobile);
    if (!r.first?.trim()) return skipped.push({ row: i + 2, reason: 'No name' });
    if (!e164) return skipped.push({ row: i + 2, reason: 'Mobile not valid' });
    if (known.has(e164)) return skipped.push({ row: i + 2, reason: 'Already on list' });
    if (!looksLikePostcode(r.postcode)) return skipped.push({ row: i + 2, reason: 'Postcode missing or invalid' });
    known.add(e164);
    valid.push({ ...r, e164, pc: normalisePostcode(r.postcode), i });
  });

  const points = await geocodePostcodes(valid.map((v) => v.pc));
  const toInsert = valid
    .filter((v) => {
      if (points.has(v.pc)) return true;
      skipped.push({ row: v.i + 2, reason: `Postcode ${v.pc} not found` });
      return false;
    })
    .map((v) => ({
      first_name: v.first.trim(),
      last_name: (v.last || '').trim(),
      mobile: v.e164,
      postcode: v.pc,
      lat: points.get(v.pc)!.lat,
      lng: points.get(v.pc)!.lng,
      job_types: cleanTypes(v.types).length ? cleanTypes(v.types) : ['Warehouse'],
      added_by: profile.id,
    }));

  if (!toInsert.length) return { ok: false, error: 'No rows could be added.', skipped };
  const { data, error } = await supabase.from('temps').insert(toInsert).select();
  if (error || !data) return { ok: false, error: 'Couldn’t save the import. Nothing was added. Try again.' };

  const res = await sendMany(data, (t) =>
    custom
      ? sendSms({ db: supabase, to: t.mobile, body: renderWelcomeMessage(custom, { first: t.first_name, token: t.optin_token }), kind: 'welcome', tempId: t.id, sentBy: profile.id })
      : sendToTemp({ db: supabase, temp: t, body: welcomeText(t.first_name, t.optin_token), kind: 'welcome', sentBy: profile.id, wa: { template: 'welcome', vars: welcomeWa(t.first_name) } }),
  );
  await audit(supabase, profile.id, 'temp.bulk_added', `Bulk added ${data.length} temps from CSV${custom ? ` with a custom welcome: "${custom.slice(0, 60)}${custom.length > 60 ? '...' : ''}"` : ''}. ${res.sent} welcome texts sent${res.failed ? `, ${res.failed} failed` : ''}`);
  revalidatePath('/temps');
  return { ok: true, added: data.length, skipped, message: `${data.length} temps added. ${res.sent} welcome texts sent${res.failed ? `, ${res.failed} failed` : ''}.` };
}

/**
 * Puts a temp on hold (no shift offers, can't accept) or takes them off hold.
 * `tell`: also text them. On hold: asks them to contact the office. Off hold: says shifts will start again.
 */
export async function setTempStatus(id: string, status: 'active' | 'hold', tell = false): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: t } = await supabase.from('temps').select('id,first_name,last_name,mobile,status,rtw_expires').eq('id', id).single();
  if (!t) return { ok: false, error: 'Temp not found.' };
  if (status === 'active' && t.rtw_expires && t.rtw_expires < new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' }))
    return { ok: false, error: `${t.first_name}'s right to work has expired. Record a new check on their record first.` };
  if (status === 'active' && t.status !== 'hold') return { ok: false, error: 'Only temps on hold can be reactivated. New temps become active when they opt in.' };
  if (status === 'hold' && t.status !== 'active') return { ok: false, error: t.status === 'hold' ? `${t.first_name} is already on hold.` : 'Only active temps can be put on hold.' };
  const { error } = await supabase.from('temps').update({ status }).eq('id', id);
  if (error) return { ok: false, error: 'Couldn’t update. Try again.' };

  let told = '';
  if (tell) {
    const r = await sendToTemp({ db: supabase, temp: { id: t.id, mobile: t.mobile }, kind: 'system', sentBy: profile.id, body: status === 'hold' ? holdText(t.first_name) : unholdText(t.first_name) });
    told = r.suppressed ? 'not texted: their messages are switched off' : !r.ok ? 'the text failed to send' : 'texted';
  }
  await audit(supabase, profile.id, status === 'hold' ? 'temp.hold' : 'temp.reactivated',
    `${status === 'hold' ? 'Put' : 'Took'} ${t.first_name} ${t.last_name} ${status === 'hold' ? 'on' : 'off'} hold${tell ? ` (${told})` : ' (not told)'}`);

  // Holding stops new offers. Shifts they're already booked on stay, so flag them.
  let booked = 0;
  if (status === 'hold') {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const { data: up } = await supabase.from('offers').select('id,shifts!inner(shift_date,status)').eq('temp_id', id).eq('status', 'accepted').gte('shifts.shift_date', today).neq('shifts.status', 'cancelled');
    booked = up?.length ?? 0;
  }
  revalidatePath('/temps'); revalidatePath(`/temps/${id}`);
  const what = status === 'hold' ? `${t.first_name} is on hold` : `${t.first_name} is off hold and will get shifts again`;
  return { ok: true, message: `${what}${tell ? ` and ${told}` : ''}.${booked ? ` They're still booked on ${booked} upcoming shift${booked === 1 ? '' : 's'}: take them off on the shift page if they shouldn't go.` : ''}` };
}

export async function resendWelcome(id: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const { data: t } = await supabase.from('temps').select('*').eq('id', id).single();
  if (!t || t.status !== 'pending') return { ok: false, error: 'Only temps awaiting opt-in can be sent the welcome again.' };
  const r = await sendToTemp({ db: supabase, temp: t, body: welcomeText(t.first_name, t.optin_token), kind: 'welcome', sentBy: profile.id, wa: { template: 'welcome', vars: welcomeWa(t.first_name) } });
  await audit(supabase, profile.id, 'temp.welcome_resent', `Resent welcome text to ${t.first_name} ${t.last_name}`);
  revalidatePath('/temps');
  return r.ok ? { ok: true, message: 'Welcome text resent.' } : { ok: false, error: `Text failed: ${r.error}` };
}

/** GDPR: permanently remove a temp's record (admins only). Their texts stay as an anonymous count, with numbers and wording removed. */
export async function deleteTemp(id: string): Promise<Result> {
  const { supabase, profile } = await requireStaff({ admin: true });
  const { data: t } = await supabase.from('temps').select('first_name,last_name').eq('id', id).single();
  if (!t) return { ok: false, error: 'Temp not found.' };
  await supabase.from('messages').update({ to_number: null, from_number: null, body: '[removed: temp deleted]', fallback_body: null }).eq('temp_id', id);
  const files = await removeTempFiles(createAdminClient(), id);
  const { error } = await supabase.from('temps').delete().eq('id', id);
  if (error) return { ok: false, error: 'Couldn’t delete this temp.' };
  await audit(supabase, profile.id, 'temp.deleted', `Deleted ${t.first_name} ${t.last_name} and their personal data${files ? ` (${files} document${files === 1 ? '' : 's'})` : ''}`);
  revalidatePath('/temps');
  return { ok: true };
}

export async function sendBulkText(ids: string[], body: string, boardId?: string | null): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const text = body.trim();
  if (!text) return { ok: false, error: 'Write a message first.' };
  if (text.length > 600) return { ok: false, error: 'Keep the message under 600 characters.' };
  const usesBoard = /\{board\}/.test(text);
  if (usesBoard && !boardId) return { ok: false, error: 'Choose which shift board {board} should link to.' };
  const { data: temps } = await supabase.from('temps').select('id,first_name,mobile,status,reg_token').in('id', ids.slice(0, 5000));
  const active = (temps ?? []).filter((t) => t.status === 'active');
  if (!active.length) return { ok: false, error: 'None of the selected temps have opted in, so no texts were sent.' };
  // {board}: each temp's own short link to the board, so it knows who they are when they pick a shift.
  let codes = new Map<string, string>();
  let boardTitle = '';
  if (usesBoard && boardId) {
    const db = createAdminClient();
    const { data: b } = await db.from('boards').select('id,title,active').eq('id', boardId).maybeSingle();
    if (!b) return { ok: false, error: 'That shift board couldn’t be found.' };
    if (!b.active) return { ok: false, error: 'That shift board is closed. Open it again on the Boards page first.' };
    boardTitle = b.title;
    codes = await linksFor(db, b.id, active.map((t) => t.id));
  }
  // Bulk messages are free-form, which WhatsApp only allows as replies, so they always go as texts.
  const res = await sendMany(active.filter((t) => !usesBoard || codes.get(t.id)), (t) =>
    sendSms({ db: supabase, to: t.mobile, body: text.replace(/\{first\}/g, t.first_name).replace(/\{link\}/g, `${appUrl()}/me/${t.reg_token}`).replace(/\{board\}/g, usesBoard ? boardUrl(codes.get(t.id)!) : ''), kind: 'bulk', tempId: t.id, sentBy: profile.id }),
  );
  // Count the send on each link, so the board page can remind people who haven't opened it.
  if (usesBoard && boardId) await createAdminClient().rpc('board_links_sent', { p_board: boardId, p_temps: active.filter((t) => codes.get(t.id)).map((t) => t.id), p_reminder: false });
  await audit(supabase, profile.id, 'sms.bulk', `Sent bulk text to ${res.sent} temps${boardTitle ? ` with the "${boardTitle}" shift board` : ''}: "${text.slice(0, 60)}${text.length > 60 ? '...' : ''}"`);
  revalidatePath('/temps');
  return { ok: true, message: `Sent to ${res.sent} temp${res.sent === 1 ? '' : 's'}${res.failed ? `. ${res.failed} failed` : ''}${res.off ? `. ${res.off} not sent: messages switched off` : ''}.` };
}

export async function lookupPostcode(pc: string) {
  await requireStaff();
  return geocodePlace(pc);
}

/** Builds an Excel file of the ticked temps (contact and work details, no bank or ID data). Logged with the count. */
export async function exportTemps(ids: string[]): Promise<{ ok: boolean; error?: string; file?: string; count?: number }> {
  const { supabase, profile } = await requireStaff();
  const list = [...new Set(ids)].slice(0, 20000);
  if (!list.length) return { ok: false, error: 'Tick at least one temp to export.' };
  try {
    const rows: { id: string; first_name: string; last_name: string; mobile: string; postcode: string | null; job_types: string[] | null; status: string; added_by: string | null; created_at: string; registered_at: string | null }[] = [];
    for (let i = 0; i < list.length; i += 200) {
      const { data, error } = await supabase.from('temps')
        .select('id,first_name,last_name,mobile,postcode,job_types,status,added_by,created_at,registered_at').in('id', list.slice(i, i + 200));
      if (error) throw error;
      rows.push(...(data ?? []));
    }
    const [{ data: users }, history] = await Promise.all([
      supabase.from('profiles').select('id,full_name'),
      workHistory(supabase, list).catch(() => new Map()),
    ]);
    const userName = new Map((users ?? []).map((u) => [u.id, u.full_name as string]));
    const STATUS: Record<string, string> = { pending: 'Awaiting opt-in', active: 'Active', hold: 'On hold', out: 'Opted out' };
    const day = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-GB', { timeZone: 'Europe/London' }) : '');
    rows.sort((a, b) => a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Temps');
    ws.columns = [
      { header: 'First name', key: 'first', width: 16 }, { header: 'Last name', key: 'last', width: 18 },
      { header: 'Mobile', key: 'mobile', width: 16 }, { header: 'Postcode', key: 'postcode', width: 11 },
      { header: 'Cleared for', key: 'types', width: 28 }, { header: 'Status', key: 'status', width: 16 },
      { header: 'Registered', key: 'registered', width: 12 }, { header: 'Shifts worked', key: 'worked', width: 13 },
      { header: 'Added by', key: 'by', width: 20 }, { header: 'Added on', key: 'added', width: 12 },
    ];
    for (const t of rows) ws.addRow({
      first: t.first_name, last: t.last_name, mobile: displayMobile(t.mobile), postcode: t.postcode ?? '',
      types: (t.job_types ?? []).join(', '), status: STATUS[t.status] ?? t.status,
      registered: t.registered_at ? day(t.registered_at) : 'No', worked: history.get(t.id)?.worked ?? 0,
      by: t.added_by ? userName.get(t.added_by) ?? 'Former consultant' : '', added: day(t.created_at),
    });
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: 'A1', to: 'J1' };
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    await audit(supabase, profile.id, 'temps.exported', `Exported ${rows.length} temp${rows.length === 1 ? '' : 's'} to Excel`);
    return { ok: true, file: buf.toString('base64'), count: rows.length };
  } catch {
    return { ok: false, error: 'Couldn’t build the Excel file. Try again.' };
  }
}

/** Each temp's shifts worked, shift texts sent and whether they've ever replied, loaded after the Temps page shows. */
/** Shift board texts per temp: [texted, opened], so the office can spot people who never open them. Empty before the boards SQL is run. */
export async function loadBoardHistory(): Promise<Record<string, [number, number]>> {
  const { supabase } = await requireStaff();
  const out: Record<string, [number, number]> = {};
  for (let from = 0; from < 200000; from += 1000) {
    const { data, error } = await supabase.from('board_links').select('temp_id,opened_at').gt('sent_count', 0).order('code').range(from, from + 999);
    if (error || !data) break;
    for (const r of data) { const c = out[r.temp_id] ?? [0, 0]; c[0]++; if (r.opened_at) c[1]++; out[r.temp_id] = c; }
    if (data.length < 1000) break;
  }
  return out;
}

export async function loadTempHistory(): Promise<Record<string, [number, number, boolean]>> {
  const { supabase } = await requireStaff();
  const h = await workHistory(supabase).catch(() => new Map());
  const out: Record<string, [number, number, boolean]> = {};
  h.forEach((v, k) => { out[k] = [v.worked, v.offers, v.replied]; });
  return out;
}
